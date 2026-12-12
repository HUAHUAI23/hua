# 08 — 分层与解耦

本篇是对 01–07 的一次自查：依赖方向是对的，但有五处没有解耦干净。这里给出
修订后的分层，它是其余各篇在模块划分上的**权威版本**（各篇已同步修改）。

## 1. 自查：第一稿哪里没解耦干净

| # | 第一稿的问题 | 后果 | 修订 |
|---|---|---|---|
| A | **能力写在 AIGC Agent 的包里**（`agent-apps/aigc/tools/`） | 第二个 Agent 想用「出图」「写分镜」，要么 import 另一个 Agent，要么复制一份。能力暴露和 Agent 定义是两件事，被揉成了一件 | 能力独立成层：**能力包**。Agent 只是「选了哪些能力包 + 自己的提示词」 |
| B | **内核里漏进了制片概念**：会话表里的 `workspace {projectId, episodeId, workflowId}`、枚举 `ArtifactKind`（script / storyboard / …）、接口 `WorkspaceFacts` | 嘴上说内核不认识剧本和分镜，类型上却认识。做一个与视频无关的 Agent 就得改内核 | 内核里这些一律**不透明**：工作区是能力包自己的一段 JSON，产物种类是字符串，现场事实是能力包渲染好的一段文字 |
| C | **内核直接以 `ChatService` 的类型为依赖**（`Pick<ChatService, …>`） | 内核的核心逻辑（分发、策略、唤醒、装配）本不需要 chat，却无法脱离它测试；以后要加无对话界面的触发方式（定时、API、MCP）得动内核 | 内核只依赖自己声明的三个端口，chat 是其中两个端口的适配器 |
| D | **反向泄漏**：chat 的消息 part 新增四种 `agent_*`；`projects.origin = 'agent'` | 被复用的基础模块开始认识「Agent」这个词 | chat 增加一种通用的引用 part；项目增加的是「是否列出」这个属性，不记录是谁建的 |
| E | **会话页直接 import 制片工作台的组件** | 通用的会话外壳和制片的面板绑死 | 外壳只认「面板注册表」，面板由能力包的前端部分注册 |

还有一处**已知但这次不动**的耦合，见 §6。

## 2. 修订后的分层

```text
L4  Agent               modules/agent-apps/<key>/
    「谁、怎么协作」      身份与协作标准、做法指南、选用哪些能力包、默认自主度与模型

L3  能力包               modules/agent-capabilities/<pack>/
    「平台能做什么」      工具（自带说明、前置、产出、副作用）、领域说明、现场事实、
                        工作区的创建与回收、产物描述、作业探针；只依赖自己声明的端口

L2  内核                 modules/agent-kernel/
    「一个 Agent 怎么跑」  会话、条目日志、分发、策略与闸门、作业与唤醒、预算、
                        上下文槽位；对领域内容一无所知

L1  运行端口的适配        app/agent-composition.ts（及其拆出的适配文件）
                        内核端口 ← chat / 链运行时；能力包端口 ← 制片各模块的公开服务

L0  平台                 chat、agent（链运行时）、series、story-assets、workflows、
                        tasks、media、billing …        不知道上面任何一层的存在
```

依赖规则（写进 `check:boundaries`）：

| 模块 | 可以 import | 不可以 import |
|---|---|---|
| L0 各模块 | 彼此（按现有规则） | L2、L3、L4 |
| `agent-kernel` | contracts、`lib/*` | L0 任何业务模块、L3、L4 |
| `agent-capabilities/<pack>` | `agent-kernel` 的公开类型（工具契约）、contracts | L0 任何业务模块、其他能力包、L4 |
| `agent-apps/<key>` | `agent-kernel` 的公开类型、能力包的公开索引 | L0 任何业务模块、其他 Agent |
| `app/agent-composition` | 全部 | — |

唯一同时认识两边的是组合根。删除 L2–L4 与组合文件，平台照常运行，留下的只有
几处通用扩展（§5）。

## 3. 每一层拥有什么

### L3 能力包：能力暴露的单位

```ts
// modules/agent-kernel/public/capability.ts —— 内核声明的契约，能力包实现它
interface CapabilityPack {
  key: string                                   // 'production'
  tools: AgentTool[]
  /** 给模型看的领域说明：本包有哪些产物、彼此的依赖、哪些花钱。 */
  domainNote(locale: MinaLocale): string
  /** 工作区：本包在一个会话里用到的那片数据。对内核不透明。 */
  workspace?: {
    provision(ctx: SessionRef): Promise<Json>           // 幂等
    dispose(ref: Json, ctx: SessionRef): Promise<void>
  }
  /** 现场事实：渲染成文字放进 state；指纹用于变更通知。 */
  facts?: {
    render(ref: Json, focus: Focus | undefined, locale: MinaLocale): Promise<{ text: string; fingerprint: string }>
    describeChange(ref: Json, previousFingerprint: string, locale: MinaLocale): Promise<string | undefined>
  }
  /** 产物描述：种类是本包自己定义的字符串；`panel` 是前端面板注册表里的 key。 */
  artifacts: { kind: string; titleMessageKey: string; panel: string }[]
  /** 作业目标的状态探针（对账用），按目标种类。 */
  probes: Record<string, (refId: string) => Promise<JobStatus>>
}

interface AgentTool<Args = unknown, Data = unknown> {
  name: string
  description(locale: MinaLocale): string
  parameters: ZodType<Args>
  kind: 'instant' | 'job'
  sideEffect: 'read' | 'draft' | 'spend'
  requires: string[]              // 需要已存在的产物种类
  produces: string[]              // 完成后产出或更新的产物种类
  checkpoint?: string             // 可审阅的那一种（produces 之一）
  estimate?(ctx: ToolContext, args: Args): Promise<CostEstimate>
  execute(ctx: ToolContext, args: Args): Promise<ToolOutcome<Data>>
}
```

- **能力自己描述自己。** 说明、前置（`requires`）、产出（`produces`）、副作用、
  估价、执行，在同一个文件里。任何 Agent 选用这个能力，拿到的是同一份说明。
- **依赖关系只有一个来源。** `domainNote` 里「谁依赖谁」那一节由各工具的
  `requires` / `produces` 生成，执行前的前置检查用的也是同一份声明。提示词里说的
  和程序实际把守的不会漂移。作者手写的只有无法从声明推出的部分（哪些可以并行、
  上游变更意味着什么）。
- **能力包不认识制片模块。** `production` 包声明它需要的端口（下表），实现在
  组合根里。

`production` 包的端口——这就是「能力暴露」落在代码上的确切形状：

| 端口 | 能力包看到的 | 组合根里的实现 |
|---|---|---|
| `ChainInvoker` | `invoke({ chain, scope, intent, request, instruction, idempotencyKey }) → jobTarget`；`outcome(jobTarget) → 类型化的链结果` | 在工作区线程里 `createMessage`；从运行结束后的消息 part 映射出结果 |
| `DocumentReader` | 按种类取大纲 / 范围正文 / 版本 | `StoryDocumentsService` |
| `AssetCatalog` | 资产、状态、参考图就绪度 | `StoryAssetsService` |
| `CanvasActuator` | 把一份计划写成节点；对一组节点发起运行 | Yjs 持久化路径 + `WorkflowsService.createRun` |
| `ShotBoard` | 镜头、绑定、任务状态、失败原因 | 画布快照 + 运行时事实 |
| `ComposeTasks` | 提交 / 查询成片合成 | `TasksService` |
| `CostEstimator` | 估价 | 任务估价 + 编译预检 |
| `WorkspaceStore` | 建 / 删一个项目 + 剧集 + 画布 + 线程 | `projects` / `series` / `chat` |

能力包里**没有**「线程」「消息」「part」这些词。链是怎么被调起来的（今天是往
线程里发一条消息），是 `ChainInvoker` 适配器的实现细节——哪天链有了不经过对话
的直接调用入口，只换适配器。

### L2 内核：只有机制

内核拥有的全部概念：会话、条目、工具调用、结果、作业、闸门、自主度、预算、
通知、摘要、上下文槽位。它对外的端口：

```ts
// 出站：内核需要外界替它做的事
interface TurnRunner {            // 排一段推理 / 取消。实现：chat durable run
  schedule(session: SessionRef, trigger: TurnTrigger): Promise<void>
  cancel(session: SessionRef): Promise<void>
}
interface Transcript {            // 让用户看见一条东西。实现：chat 消息与引用 part
  post(session: SessionRef, entry: TranscriptEntry): Promise<{ entryId: string }>
}
interface AgentCatalog { get(key: string): ResolvedAgent | undefined; list(): ResolvedAgent[] }

// 入站：外界驱动内核
interface TurnSource {            // 推理段开始时来取上下文与分发器
  open(session: SessionRef, runRef: string): Promise<AgentTurn>
  settle(session: SessionRef, runRef: string, result: TurnResult, tx?: Tx): Promise<void>
}
interface JobSignals { targetSettled(kind: string, refId: string): Promise<void> }
```

- 作业目标的种类（`chat_run`、`workflow_runs`、`task`）对内核只是字符串；谁
  产生事件、怎么探测状态，由能力包声明、组合根接线。
- state 消息由内核拼装：自己的部分（自主度、预算、待办、需求摘要、在途作业、
  打开的闸门）+ 各能力包 `facts.render` 给的文字，原样放入，不解析。
- 内核的单元测试用三个假端口即可，不需要 chat，也不需要数据库以外的任何东西。

### L4 Agent：很薄

```ts
interface AgentManifest {
  key: string; version: number
  titleMessageKey: string; descriptionMessageKey: string; highlights: string[]
  starters: { labelMessageKey: string; textMessageKey: string }[]
  packs: string[]                      // 选用的能力包
  tools?: { include?: string[]; exclude?: string[] }   // 可选：只取其中一部分
  identity(locale: MinaLocale): string // 身份与协作标准
  guides: { key: string; summaryMessageKey: string }[] // 按需加载
  defaults: { autonomy: Autonomy; model?: string }
}
```

系统提示词由内核按固定顺序组装：`identity` + 各能力包的 `domainNote` + 指南目录。
AIGC Agent 因此只有：一份身份与协作标准、几份做法指南、一行 `packs: ['production']`。

## 4. 「理解」这件事分属三层

07 讲的意图理解与能力理解，按上面的分层各归其主：

| 归属 | 拥有什么 | 换掉它影响谁 |
|---|---|---|
| 内核（机制） | state 槽位与排列顺序；写入类参数的 `request` / `instruction` / `basis` 三项；提问与闸门；参数校验与「标识不在目录中」的纠错回路；前置检查的执行时机 | 所有 Agent 同时受益或受影响 |
| 能力包（自述） | 每个工具的说明、前置、产出、结果里的事实；领域说明（依赖关系）；现场事实里的目录、新鲜度；显式运行意图的映射 | 用到这个包的所有 Agent |
| Agent（标准） | 说与做怎么区分、何时提问何时假设、叙述风格；按片子类型的做法指南 | 只影响这一个 Agent |

判断一句提示词该放哪：**对任何使用该能力的 Agent 都成立的事实** → 能力包；
**这个 Agent 特有的行事方式** → Agent；**与领域无关的协作机制** → 内核通用工具
的说明。一句话出现在两处，就是放错了。

## 5. 对平台模块的改动：只加通用的东西

| 模块 | 改动 | 是否出现「agent」一词 |
|---|---|---|
| `chat` | 按 purpose 注册的会话域表（泛化现有 free-chat 分支）；运行结束观察者；系统触发的运行；一种通用的引用 part `{ type:'ref', namespace, kind, id, version? }`；运行步骤种类 `tool` | 否。purpose 取值与 `namespace` 的值是数据，不是代码分支 |
| 链运行时 | 「带工具的一步」；自带提示词的循环驱动链（§6） | 仅链 key |
| `media-compose`（新模块） | 成片合成，独立于 `tasks` | 否 |
| contracts / `workflows` | 计划 → 画布节点的纯转换移入 contracts；服务端写入入口；按节点集合发起运行的批量入口 | 否 |
| `projects` | `projects.listed`（默认 true）；列表只显示 `listed = true` | 否。项目不记录是谁建的 |
| 语言模型目录 / 路由能力账本 | 能力标记 `toolCalling`（持久化为 `ai_model_capabilities.tool_calling`） | 否 |

前端同理：`features/agent-session` 是通用外壳（对话、闸门卡、进度卡、待办条、
页头、面板容器），它只认一张面板注册表 `Record<panelKey, Component>`。制片的
五个分页在 `features/agent-capabilities/production/` 里注册，是它们依赖
`series-studio`，外壳不依赖。对话里的引用 part 也按 `namespace` 查渲染器。

## 6. 已知但这次不动的耦合

**模型调用的咽喉在链运行时里。** `streamChainText` 住在 `modules/agent/core/runtime`，
入参带着链运行时的类型。所以一段推理的实际执行路径是：chat run → 链运行时里的
`agent.turn` 链 → 回调内核的 `TurnSource`。内核因此间接依赖链运行时的存在。

更干净的做法是把咽喉下沉到 `lib/ai`，链运行时与内核各自直接使用。但那是对一段
线上稳定、带着计费与追踪的代码做重构，风险与本功能无关，不应捆在一起。本设计
把它隔在 `TurnRunner` / `TurnSource` 两个端口之后：将来下沉时，内核与能力包一行
不改，只换组合根里的适配。

## 7. 变更影响：用来检验解耦是否成立

| 要做的事 | 需要改的地方 |
|---|---|
| 加一个用现有能力的 Agent（如「电商广告 Agent」） | L4 一个目录 |
| 给现有 Agent 加一种片子类型的经验 | L4 一个指南文件 |
| 加一个能力（配音、字幕） | L3 一个工具文件；若需要新的平台操作，加一个端口方法与适配 |
| 加一个全新领域的能力包（如数据分析） | L3 一个包 + 它的适配 + 前端面板；内核不动 |
| 重构某条制片链的内部 | 无；链结果的形状变了才改 `ChainInvoker` 适配 |
| 链改成不经对话直接调用 | 只换 `ChainInvoker` 适配 |
| 调整自主度规则、唤醒规则、压缩策略 | L2 的纯函数 |
| 换模型调用层（升级 AI SDK、下沉咽喉） | 链运行时 / 组合根；L2–L4 不动 |
| 增加无界面的触发方式（定时、API、MCP 入口） | 新的 `TurnRunner` / `Transcript` 适配 |
| 把能力开放给外部（MCP 服务器） | 能力包注册表的一个投影；工具契约本就是 MCP 形状 |
| 下线整个 Agent 功能 | 删 L2–L4 与组合文件；平台无感 |
