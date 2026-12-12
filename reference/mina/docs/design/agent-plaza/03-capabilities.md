# 03 — 能力

## 1. 能力包与 Agent 定义

能力暴露的单位是**能力包**（`modules/agent-capabilities/<pack>/`），不是 Agent。
一个能力包带着：工具（各自的说明、前置、产出、副作用、估价、执行）、领域说明、
现场事实、工作区的创建与回收、产物描述。Agent 定义（`modules/agent-apps/<key>/`）
只是「选用哪些能力包 + 身份与协作标准 + 做法指南」。两者的契约
（`CapabilityPack`、`AgentTool`、`AgentManifest`）见 [08 §3](08-layering-and-decoupling.md)。

- 第一个能力包是 `production`（成片制作），第一个 Agent `aigc` 选用它。
- 加一个 Agent = 在 `agent-apps/` 加一个目录；它不写任何能力。
- 加一个能力 = 在能力包里加一个工具文件；所有选用该包的 Agent 都得到它。
- 上下架：系统设置里的启用列表与排序，管理端可改，即时生效。
- Agent 目录是一个接口（`AgentCatalog`），v1 的实现是代码里的数组。用户自建
  Agent（挑能力包 + 写提示词）或市场上架时，加第二个实现合并进来，内核与广场不变。

## 2. `production` 能力包的工具

12 个工具，外加 5 个内核通用工具。「背后」一列是能力包的端口在组合根里适配到的
现有设施（端口清单见 08 §3）。

| 工具 | 类型 | 副作用 | 检查点 | 背后 |
|---|---|---|---|---|
| `read_workspace` | instant | read | — | 工作区概览读模型（§4.5）：各产物的版本、计数、就绪度、失败项 |
| `set_target_length` | instant | draft | — | 记录成片总时长（写入本集 `durationTargetSeconds`）；结果给出当前视频模型的单镜头时长范围与所需镜头数 |
| `use_attached_image` | instant | draft | — | 把用户在对话里附带的图片设为某个资产（可新建）的主参考图；不生成、不计费 |
| `read_document` | instant | read | — | `StoryDocumentsService`：按产物种类取大纲或指定范围的正文（有界） |
| `write_script` | job | draft | `script` | 链 `writing.screenplay`，`documentTarget` = 本集剧本；`mode` 生成 / 修订 |
| `set_style` | job | draft | `style` | 链 `style.bind` → `style_profiles` |
| `extract_assets` | job | draft | `assets` | 链 `assets.extract`（从文案抽取人物 / 场景 / 道具与状态） |
| `revise_assets` | job | draft | `assets` | 链 `assets.curation`（合并、改设定、补状态） |
| `write_storyboard` | job | draft | `storyboard` | 链 `writing.storyboard`，`documentTarget` = 本集分镜；可指定镜头范围修订 |
| `generate_asset_images` | job | spend | — | 资产图计划 → 画布节点（服务端写入，§4.2）→ 工作流运行；完成后由现有的资产图同步回绑 |
| `compile_shots` | job | draft | — | 链 `production.storyboard_to_video`：分镜 → 画布上的视频节点；`scope` = `all` / `missing` / `revise`（修订指定镜头的提示词） |
| `generate_shot_videos` | job | spend | `shots` | 对镜头节点发起工作流运行；范围：全部 / 未完成 / 指定镜头 |
| `render_final_cut` | job | draft | `final` | 模块 `media-compose`（§4.3）；不消耗积分 |

通用：`update_plan`、`ask_user`、`set_brief`、`read_material`、`load_guide`。

几点说明：

- **没有「编辑文档」这种低层工具。** 改文案、改分镜都通过对应的写作链以修订模式
  进行——链带着完整的写作上下文与质检，编排者只需说清楚改什么。
- **没有单独的「重试」工具。** 重新生成就是再次调用生成工具并指定范围。
- `compile_shots` 标为 `draft`：它只把分镜变成画布节点与提示词，不产生生成费用
  （有模型调用的 token 费，计入「推理」）。
- 链返回的 `run_confirmation`（例如「有 3 个资产没有参考图，是否继续」）由适配器
  转成工具结果里的事实；是否继续由编排者按标准决定，涉及花费的仍走批准闸门。

## 3. 一条链怎么被当成能力调用

以 `write_storyboard` 为例：

```text
能力包里（只见端口）：
execute(ctx, { request, instruction, shots? })
  │ chains.invoke({ chain: 'storyboard', scope: ctx.workspace,
  │                 intent: shots ? { revise: shots } : { generate: 'all' },
  │                 request, instruction, idempotencyKey: `${sessionId}:${callId}` })
  │ 返回 { status:'started', job: <jobTarget> }
  ▼
组合根里 ChainInvoker 的实现（认识 chat 与制片）：
  │ 1. 解析目标：工作区剧集的分镜文档 → documentTarget
  │ 2. chat.createMessage(工作区剧集线程, {
  │       clientMessageId: idempotencyKey,                     ← 幂等
  │       chainKey: 'writing.storyboard', documentTarget,
  │       runIntent: 显式模式（07 §2）, parts: [request + instruction] })
  │ 3. 返回 { kind:'chat_run', refId: assistantRunId }
  ▼
…链在工作区线程里照常运行（它自己的上下文、提示词包、质检、落稿）…
  ▼
运行结束 → 观察者 → 内核查作业 → 读结果摘要：
  { document: { id, version }, shots: 8, totalSeconds: 32, unresolvedRefs: [] }
```

- 这就是制片工作台的阶段按钮发出的同一个请求。工作区线程里留下完整的链对话，
  用户在制片工作台打开这一集时能看到 Agent 让链做过什么。
- **操作与范围用显式的 `runIntent` 传递**，链内的意图分类因此跳过——工具调用
  等同于按钮（07 §2 有逐个工具的对照表）。消息正文是用户原话 `request` 加
  编排者的 `instruction`，两者分段，链以原话为准。
- 链若返回「需要澄清」或「缺少某项」，适配器把它作为工具结果里的事实带回，
  由编排者从上下文补足或转成提问闸门；作业不会停在一个没人看见的反问上。
- 编排者给链的 `instruction` 是自然语言；链需要的其余上下文（剧本、资产清单、
  风格、生成配置）由链自己按 `ChainContextNeeds` 从工作区读取。
- 链的模型绑定、提示词包（包括用户从市场买的）照常生效。

### 3.1 提示词：哪些原样生效，哪些是新增的

能力背后就是现有的制片链，所以它们的提示词**不经任何改动地生效**。链运行时
在每次运行开始时按账户取提示词包（`captureRuntimePackage`），与这次运行是人
点的还是 Agent 发的无关：

| 层 | 来源 | Agent 调用时 |
|---|---|---|
| 系统协议、输出协议 | 各链目录里的代码内置 | 原样 |
| 可编辑模块 | 账户当前启用的提示词包；未编辑的部分回落到内置默认包（`chains/prompt-pack/<locale>/<chainKey>.md`）；从市场买的包解析到其当前版本 | 原样。隐藏包的提示词本来就不出服务端，编排者只拿到链的结果，看不到任何链提示词 |
| 风格 | 项目的 `style_profiles`，创作层与编译层双注入 | 原样（工作区就是一个项目） |
| 生成配置 | 画布 → 项目 → 账户三层 `generation_profiles` | 原样；Agent 可在工作区这一层写入用户在需求里指定的比例、时长、模型 |
| 知识库、质检 | 按链绑定 | 原样 |
| 链各自的模型 | 线程选的模型或账户默认 | 原样，与编排模型无关 |

新增的提示词只有两样，都在编排层，**叠加在上面而不是替换**：

- Agent 的系统提示词（身份、协作标准、产物依赖关系）——只管「做什么、按什么
  顺序、何时问」；
- 做法指南（按片子类型）——只影响编排者写给链的 `instruction`。

两条约束防止两层打架：编排层的提示词不重复、也不改写链提示词里的做法标准
（镜头时长怎么取、视频提示词怎么写）；编排者传给链的 `instruction` 处在「用户
请求」的位置，链提示词包仍是它的工作标准。

**一处需要正视的限制。** 内置默认包是按叙事短剧调的（电影叙事 + Seedance 指南）。
它对电商广告、口播这类非叙事片子的适配程度**尚未验证**，要到 M4 用真实模型跑
广告用例才知道。预留的应对是让会话能指定提示词包而不是只能跟随账户启用的那一
个：`captureRuntimePackage` 已经有线程级覆盖的先例（市场试用线程），给工作区
线程加一个「钉住某个包」的同类入口即可，Agent 定义或用户据此为广告会话选用
专门的包。v1 是否就做，见 README Q7。

### 3.2 v1 没有用到的现有链路

- **批次导入与分集**（`studio_operations`、`writing.episode_plan` /
  `writing.episode_breakdown`）：长剧才需要，留给主会话 + 子会话那一步（§6）。
- **剧本工作台**（`modules/screenwriting`，独立内核与方法包）：不在能力之列，
  它的方法包对 Agent 不生效。Agent 写文案走的是制片链 `writing.screenplay`。
  日后可以经它已有的导出接缝，把剧本工作台的定稿作为材料交给 Agent。

## 4. 需要补的基建

以下是 Agent 能全自动跑通所缺的、目前只存在于前端或尚不存在的部分。每一项都是
通用能力，补上之后制片工作台也可以用。

### 4.1 chat：会话域表、运行观察者、系统触发的运行

- 现状：`chat.service.ts` 里三处写死 `purpose === 'free_chat'`（装配上下文、
  运行结束钩子、每账户并发）。
- 改为按 purpose 注册的 `ConversationDomains`（02 §11），free-chat 与
  agent-kernel 各注册一项。行为对 free-chat 不变。
- 新增 `ChatRunObserver`：任一运行到终态后、提交之后调用，尽力而为；内核用它
  收「工作区线程里那条链跑完了」。
- 新增 `startSystemRun(threadId, { noticeParts, chainKey })`：写一条 `system` 角色
  消息并排一个助手运行。`chat_assistant_runs.user_message_id` 仍然非空——它指向
  这条系统消息，表结构不用改。

### 4.2 资产图计划：服务端写入画布并发起运行

- 现状：`assets.extract` 产出资产图的 `PlanGraph`，由**前端**转换成画布节点
  （`plan-graph-to-canvas.ts`）并写入 Yjs，再由前端点运行。分镜 → 视频节点则已经
  是服务端写入（`persistStoryboardCanvas`）。
- 做法：把「计划 → 节点 / 边 / 媒体槽」的纯转换挪到
  `@mina/contracts/modules/canvas`，前端继续用它；服务端新增
  `persistAssetPlanCanvas`，与分镜走同一条路径（事务内锁快照行 → 应用 → 追加
  Yjs 更新 → 经房间重同步发布到所有副本）。
- 运行：`WorkflowsService.createRun` 本来就是服务端接口；新增一个按节点集合批量
  发起、带幂等键的入口。完成后的资产图回绑沿用现有的静默同步。

### 4.3 成片合成：模块 `media-compose`

> 实施时改定：成片不是任务种类。下面的时间线结构与执行方式不变；「模型规格 + 调用器」「定价规则」两条不适用——合成由 `media_compositions` 表排队、调度器逐个执行，产物落 `media_objects`，不计费。

```ts
// @mina/contracts/modules/tasks
interface ComposeTimeline {
  clips: { mediaObjectId: string; trimStartMs?: number; trimEndMs?: number }[]   // v1
  // 预留：audioTracks、subtitles、transitions —— v1 不实现，结构不挡路
  output: { container: 'mp4' }
}
```

- 模型规格 `mina/compose-v1` + 调用器 `local-ffmpeg`，挂进现有的
  `ModelRegistry` / `CallerRegistry`。因此排队、重试、取消、事件、产物落
  `media_objects`、封面生成都是现成的。
- 执行：输入片段编码参数一致时用拼接复用（不重编码，秒级完成）；不一致时重编码
  到统一参数。**片段是否一致取决于视频模型的实际输出，需要用真实产物验证**。
- 资源：ffmpeg 跑在 API 进程所在的容器里（现有的抽帧也是）。合成任务有独立的
  进程级并发槽（默认 1）、超时与临时目录上限；输入从对象存储内网端点流式拉取。
  量上来之后把这个调用器挪到独立 worker，不影响任务接口。
- 计费：定价规则里给 `video_compose` 一个按输出秒数的价格（可以是 0）。
- 画布：v1 成片是任务产物，在会话与剧集页的「成片」分页呈现并可重新合成。
  「成片节点」（一个吃多路视频输入的画布节点）作为后续项，届时节点只是这个任务
  的另一个入口。

### 4.4 模型调用：带工具的一步

见 02 §8。改动集中在 `agent/core/runtime/llm-stream.ts` 与语言模型目录的能力标记。

### 4.5 工作区概览读模型

一个有界的读（固定数量的查询，全部走已有索引），供 state 末尾与 `read_workspace`
使用：文档（种类、版本、长度、更新时间）、资产（按类型计数、缺参考图的数量）、
镜头（总数、已绑定、任务状态分布、失败项与原因）、成片（最近一次合成的状态）、
在途任务数。剧集页现有的事实读取已覆盖大半，补一个服务端聚合。

### 4.6 显式运行意图补齐

现有的 `runIntent` 已覆盖多数工具（抽取本集资产、按目标补图、按镜头修订、整表
编译）。缺一个「首次生成整表分镜」的显式模式（目前这条路径经过分镜意图分类）；
`revise_assets` 需要一个「操作固定为修订、细节由链从原话读取」的入口，使链内
读取不会把它降级成讨论或澄清。两处都是在现有路由里加一个分支。

### 4.7 项目是否列出

`projects.listed`（默认 true）。项目不记录是谁建的，只有「是否出现在列表里」
这一个属性；工作区项目建成 `listed = false`，项目与制片列表只显示
`listed = true`；「保存为制片项目」把它改为 true。

## 5. 工作区的创建与归属

- **按需创建**：只聊天、还没产生任何产物时不建工作区；第一次调用需要工作区的
  工具时由能力包的 `workspace.provision` 创建——一个 project（`listed = false`）、
  一个 episode、它的画布、阶段线程。创建是幂等的（以会话 id 为键）。
- **归属**：项目属于会话的账户，受同一套存储额度、回收站、留存规则约束。
  生成的媒体照常计入存储空间。
- **删除会话**：软删除，进入撤销窗口；过期后彻底清除线程（消息、运行、追踪
  级联）。工作区项目若未被「保存为制片项目」则一并走项目删除；已保存的保留。
- **一个会话一个工作区**。想做另一条视频就开新会话——上下文干净，费用清晰。

## 6. 扩展路径

| 以后要做的 | 需要改什么 |
|---|---|
| 新能力（配音、配乐、字幕、转场） | 加任务种类或链 + 一个工具 + 时间线结构里对应的轨道；内核不动 |
| 新 Agent | 加一个 manifest 包；复用现有能力则只写提示词 |
| 长剧（整部剧全自动） | 工作区已是普通项目：主会话调用现有的批次导入 / 分集能力，为每一集派生子会话（`parent_session_id`），子会话各自有干净的上下文，结束时向主会话回一份摘要通知。主会话的预算信封向下分配 |
| 接第三方工具 | 工具协议是 MCP 形状：写一个把 MCP 工具列表映射成 `AgentTool` 的适配器，副作用一律按 `spend` 级别过闸门 |
| 把平台能力开放给外部 Agent | 把能力注册表投影成 MCP 服务器，鉴权与计费走现有的账户体系 |
| 用户自建 Agent / 上架市场 | 第二个 `AgentCatalog` 实现 + 管理界面；提示词可见性沿用市场的 `PromptSource` |
