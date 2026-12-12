# 02 — 内核与运行时

内核回答四个问题：这一回合模型看到什么、它调了工具之后发生什么、什么时候停、
停了之后怎么再启动。它不知道「剧本」「分镜」是什么。

## 1. 模块边界

```text
modules/chat ─────────────┐  会话域端口（按 purpose 注册）：assemble / runSettled / activity
                          │  运行观察者端口：任一运行结束
modules/agent（链运行时） ─┤  链 agent.turn：只做「调模型一步 → 把工具调用交给 turn.dispatch」
                          ▼
modules/agent-kernel        会话、条目日志、工具分发、闸门、作业、唤醒、预算、上下文槽位
        ▲                   出站端口 TurnRunner / Transcript；入站端口 TurnSource / JobSignals
modules/agent-capabilities  能力包：工具及其自述、领域说明、现场事实、工作区；声明自己的端口
        ▲
modules/agent-apps          广场目录、各 Agent 的身份与协作标准、做法指南、选用的能力包
        ▲
app/agent-composition.ts    内核端口 ← chat / 链运行时；能力包端口 ← series / story-assets /
                            workflows / tasks / chat 的公开服务
```

依赖方向（由边界测试强制，与自由对话、创意市场同一种做法）：

- 平台模块（`chat`、链运行时、制片各模块）不 import 这三个新模块中的任何一个；
- `agent-kernel` 只 import contracts 与 `lib/*`——不 import 任何业务模块，包括 chat；
- `agent-capabilities/<pack>` 只 import 内核的公开契约与 contracts；
- `agent-apps/<key>` 只 import 内核的公开契约与能力包的公开索引；
- 只有组合根同时认识各方。

完整的分层、契约与端口见 [08](08-layering-and-decoupling.md)，本篇以下各节讲运行机制。

## 2. 会话状态

```text
            用户消息 / 通知
   idle ───────────────────▶ running ──模型结束这一段──┬─▶ idle            （没有在途作业、没有闸门）
    ▲                           ▲                      ├─▶ waiting_jobs    （有在途作业）
    │                           │                      └─▶ waiting_user    （有打开的闸门）
    │                 作业结束 / 闸门解决 / 用户消息
    └───────────────────────────┴──────────────────────────────────────────
   任意状态 ──用户暂停──▶ paused ──恢复──▶ 按现状回到上面的某一态
   running ──不可恢复的失败──▶ failed（可「继续」重新排一段）
```

- 状态由事实推出并冗余存一列（列表与对账要用）：有运行在跑 → `running`；否则
  有打开的闸门 → `waiting_user`；否则有在途作业 → `waiting_jobs`；否则 `idle`。
- 闸门优先于作业：两者都有时显示「等你决定」，作业照常在后台跑。
- 没有「已完成」这个终态。成片交付后会话是 `idle`，用户说一句就能接着改。

## 3. 一个回合

```text
触发（用户消息 | 通知）
  │  内核：写条目；chat：排一个 run（链 agent.turn）
  ▼
chat 认领 run ──▶ 会话域端口 assemble(run) ──▶ 内核返回 AgentTurn
  │                                             { system, messages, tools, dispatch, policy }
  ▼
链 agent.turn 循环（同一个 run 内）：
  ① streamChainStep(system, messages, tools)      ← 现有咽喉：渠道、计费、追踪、流式
       文本增量 → 助手消息流；工具调用 → 步骤时间线
  ② 没有工具调用 → 结束
  ③ turn.dispatch(calls) → 内核逐个处理（§5、§6），返回结果
       每个结果立即落条目（重试时不重做）
  ④ 所有结果都要求「到此为止」（已挂起 / 等用户）→ 结束；否则带着结果回到 ①
  ▼
run 结束 ──▶ runSettled(tx)：内核在同一事务里写助手条目、更新会话状态
```

- 一个 run 里可以有多次模型调用（即时工具的结果马上喂回去），所以读几个事实、
  更新一次待办不会产生多余的 run。只有需要等待时 run 才结束。
- 步数预算：一个 run 最多 N 次模型调用（默认 12），一个回合（连续的若干 run，
  直到会话停下）最多 M 次（默认 40）。到上限时内核注入一条通知让模型收尾并说明
  进度。这是资源预算，不是对模型决定的校验。
- `agent.turn` 是自带提示词的链（进 `SELF_PROMPTED_CHAIN_KEYS`）：不读提示词包，
  不出现在链选择器、提示词包目录和市场结构标签里。

## 4. 条目日志

`agent_session_items` 是只追加的日志，按 `seq` 排序，是装配上下文时**唯一**读的东西。

| kind | 来源 | 载荷（都很小） |
|---|---|---|
| `user` | 用户消息 | 文本；附件只记句柄与摘要（01 §8） |
| `assistant` | 一次模型调用的输出 | 文本；本次发起的工具调用 `{callId, name, args}` |
| `tool_result` | 工具处理结果 | `{callId, status, summary, data}`，`data` 有尺寸上限 |
| `notice` | 内核 | 作业结束、闸门解决、工作区变更、模式或预算变更、步数预算提醒 |
| `summary` | 压缩 | 折叠了 `seq ≤ n` 的条目的摘要 |

为什么不直接用 chat 消息当上下文：

- chat 的 part 是为呈现设计的（卡片、时间线快照），会随 UI 演进；推理用的记录
  需要稳定、紧凑、可复现；
- 工具结果给模型看的是机器形态（id、版本、计数、失败原因），给人看的是卡片，
  两者不是同一份东西；
- 留存策略不同：过程条目可以在折叠后清理，消息要长期保留（04 §3）。

chat 消息与条目的对应：用户消息 ↔ `user` 条目；一个 run 的助手消息 ↔ 该 run 的
若干 `assistant` 条目（消息里是合并后的叙述文字 + 卡片 part）；通知 ↔ 一条
`system` 角色消息（界面上是一行安静的事件，如「镜头视频 8/8 已完成」）。

## 5. 工具协议

```ts
interface AgentTool<Args, Data> {
  name: string                         // snake_case，全局唯一
  description: (locale) => string      // 给模型看：做什么、何时用、何时不用
  parameters: ZodType<Args>            // → JSON Schema
  kind: 'instant' | 'job'
  sideEffect: 'read' | 'draft' | 'spend'
  requires: string[]; produces: string[]   // 产物种类（能力包自定义的字符串）
  checkpoint?: string                  // 完成后产出的可审阅产物（produces 之一）
  estimate?: (ctx, args) => Promise<CostEstimate>          // spend 必须提供
  execute: (ctx: ToolContext, args: Args) => Promise<ToolOutcome<Data>>
}

type ToolOutcome<Data> =
  | { status: 'ok'; summary: string; data?: Data }                 // instant
  | { status: 'started'; summary: string; job: JobTarget }         // job：已交给后台
  | { status: 'error'; summary: string; retryable: boolean }       // 可预期的业务失败

interface ToolContext {
  accountId: string; userId: string; locale: MinaLocale
  sessionId: string; callId: string                // 幂等键 = sessionId:callId
  workspace: Json                                  // 本能力包的工作区引用；对内核不透明
  signal: AbortSignal
}
```

设计规则（工具是 Agent 与平台之间的契约，写不好模型就用不好）：

- **少而整。** 一个工具对应一件用户能叫得出名字的事（「写分镜」「生成镜头视频」），
  不把内部步骤拆成多个工具让模型去编排。能力之间职责不重叠。
- **结果是句柄 + 摘要。** 返回文档 id 与版本、条数、失败项与原因、下一步可用的
  标识；不返回正文。单条结果的 `data` 上限 4 KB，超出由工具自己裁剪并说明。
- **可预期的失败是结果，不是异常。** 「缺参考图」「额度不足」「上游拦截」以
  `error` + 原因返回，模型据此决定下一步；只有程序错误才抛出。
- **说明写标准，不写示例。** 何时该用、何时不该用、需要什么前置事实。

- **写入类工具的参数有三项固定字段**（07 §2、§3.5）：`request`（用户原话中与
  本次操作有关的部分，逐字）、`instruction`（编排者的补充）、`basis`（依据的是
  用户哪句话，或计划里的哪一项）。前两项原样下传给链，第三项只用于显示。
- **标识必须来自目录。** 参数里的 id 不在当前工作区目录中时，返回带着可选项的
  说明性错误，由模型更正。

内核自带五个通用工具，所有 Agent 都有：`update_plan`（待办清单）、`ask_user`
（提问闸门）、`set_brief`（写需求摘要）、`read_material`（按范围读附件）、
`load_guide`（按需读取做法指南，07 §5）。

## 6. 分发：策略、闸门、作业

`turn.dispatch(calls)` 对每个调用依次做：

```text
① 校验入参（不合 schema → error 结果，模型自己改）
② 幂等：sessionId:callId 已有结果 → 直接返回原结果
③ 策略：按 01 §3 的表判断是否需要批准
     需要 → 估价 → 写闸门（保存 name + args）→ 结果 {status:'awaiting_approval', gateId}
④ 预算：spend 类估价后超出信封 → 同样开批准闸门（卡片可追加预算）
⑤ 执行 execute()
     instant → 结果直接返回
     job     → 写 agent_session_jobs 与目标索引 → 结果 {status:'started', jobId}
```

- 同一批里互不依赖的调用并行执行；`spend` 类的估价与预留串行，避免并发超支。
- 批准后**由内核**执行当初保存的那次调用（不再经过模型），再把「已批准，作业 J
  已开始」写成通知。批准的是确切的入参，模型没有机会在批准后改动它。
- 拒绝则把理由写成通知并排一段推理。

### 直接执行

工具可声明 `direct`：用户能在工作区面板里直接运行它，参数由面板给出
（`POST /api/agents/sessions/:id/actions`，估价走 `/actions/estimate`）。这次调用不经过
模型、不开审批闸门——点击即决定；其余与模型的调用相同：前置产物检查、作业上限、台账
（同一 `clientRequestId` 只算一次）、预算（超出部分按差额上调，与批准超预算一致）。结果以
`direct_action` 通知写入会话；若是后台作业，结束时照常通知并唤醒。成片包里 `compile_shots`
与 `generate_shot_videos` 是直接工具。

工具还可声明 `personOnly`：它承载的是只属于用户的决定（成片包的 `set_real_person_mode`：
把参考图交给服务商备案），不出现在给模型的工具表里，模型点名调用按「没有这个工具」处理；
只能作为直接执行运行。

### 开始前的设置

能力包的工作区可以从用户开始时的选择起步：`POST /api/agents/sessions` 带
`setup: { [pack]: unknown }`，内核不解读，创建会话时立即调用该包的
`workspace.provision(session, setup)`（没有 setup 的包仍在首次需要时才建）。提前开出的
会话（为附件先开线程）在首条消息时以 `PATCH ... { setup }` 补上；工作区已存在的忽略，
之后由包自己的面板修改。目录卡片带 `packs`，前端据此知道要先问哪些设置。成片包的 setup
是生成设置（出图模型、视频模型、真人模式），写进新画布自己的生成层——与 Agent 记录画幅
的是同一层，所以用户的选择不会被它覆盖。

### 作业

一个作业对应一次后台化的工具调用，它的「目标」是现有体系里的一个或多个实体：

| 目标 | 背后 | 何时算结束 |
|---|---|---|
| `chat_run` | 工作区线程里的一次链运行 | 该 run 到终态 |
| `workflow_runs` | 画布上一批节点的运行 | 全部到终态 |
| `task` | 单个任务（如成片合成） | 任务到终态 |

`agent_job_targets (kind, ref_id) → job_id` 让「某个 run / 任务结束了」能一步查到
它属于哪个作业。事件来源是现有的：chat 的运行结束观察者、任务状态发布端口、
工作流运行事件。**事件负责及时，对账负责不丢**：调度器新增 `advanceAgentSessions`
阶段，认领 `waiting_jobs` 且到了检查时间的会话，直接查目标实体的状态。

作业之间的先后由能力包的标准引导：成片包要求按因果顺序一步一步来（文案 → 风格 → 资产 →
参考图 → 分镜 → 编译 → 视频 → 成片）。硬依赖由工具声明的 `requires` 保证；软依赖由
`reads` 声明（做出来能用、但依据不是最新：抽取资产读风格，写分镜读资产，编译读资产与风格）。
**精确的因果检查**（真实会话里模型同一步并行了风格与抽取后加上），两个方向都查：
一个作业要用到的（`requires ∪ reads`）正被在途作业产出、或产出它的调用正等用户批准时，
暂缓；一个作业要改写的（`produces`）正被在途作业读取时（编译进行中又改写分镜），也暂缓。
同一工具的另一次运行不受限（各自的目标，忙着的节点互不打扰）；无关作业照常，所以这不是排队。

审阅闸门：「逐步确认」审阅每份草稿；「关键节点确认」审阅工具声明了 `keyCheckpoint` 的
草稿（成片包：文案、风格、资产参考图、分镜）和花钱的调用；「全自动」都不停。资产参考图
出完后停一下，是为了让用户补自己的图、改资产后再写分镜。

**供应商的暂时故障**：任务模式下一轮推理因供应商在回答前失败（请求失败、网络、超时、
不可用、限流、输出中断）而失败时，任务不判失败：记一条通知，约一分钟后由恢复流程再跑
这一轮；同一次故障里再失败才判失败（`stopReason=provider_retry` 记着，任一轮成功即清除）。

作业结束时内核做三件事：读一次结果摘要（成功几项、失败几项及原因、产物句柄与
版本）写入作业行；若该能力有 `checkpoint` 且当前是 `step` 模式，开审阅闸门；
然后判断是否唤醒。

### 唤醒

唤醒 = 写一条 `notice` 条目 + 一条 `system` 消息 + 排一个 run。规则：

- 一个作业结束后，若会话没有其他在途作业 → 立即唤醒；
- 还有别的在途作业 → 记下结果，等 3 秒合并窗口；窗口内又有作业结束就继续合并。
  窗口过后若仍有在途作业且本次没有失败 → **不唤醒**（结果留到下次一起给），
  有失败 → 唤醒，让模型趁早处理；
- 会话正在 `running` → 不排新的 run，通知排在当前这段之后（chat 的线程内串行
  排空保证顺序）；
- 会话 `paused` → 只记录，不唤醒。

一次 8 个镜头的生成因此只产生 1–2 次唤醒推理，而不是 8 次。

## 7. 上下文工程

每次模型调用的输入，按**越靠前越稳定**排列，使前缀缓存命中：

```text
system      Agent 的系统提示词（身份、工作标准、与用户协作的标准）        ← 每个 Agent 版本固定
tools       工具定义（名称、说明、schema）                              ← 同上
messages    [summary]         最近一次压缩摘要（若有）
            条目 seq > n …    用户 / 助手 / 工具结果 / 通知，原样          ← 只追加
            state（最后一条）  当前事实：自主度、预算余量、待办清单、需求摘要、
                              工作区概览（各产物的版本与计数）、在途作业、打开的闸门、
                              目录（镜头 / 资产 / 文档的标识）、焦点（用户正在看什么）、
                              新鲜度（哪个产物基于哪一版上游）
```

目录、焦点、新鲜度是指代解析与连带影响判断的依据（07 §3.1）。焦点由前端随
消息上报（当前分页、选中项），只作为事实陈述进入 state，不构成动作授权。

- **易变的东西只放在末尾。** 自主度、预算、待办、工作区概览每一步都可能变，
  放进 system 会让整段缓存失效；放在最后一条消息里，前面的全部可缓存。
- **事实现查，不靠记忆。** state 里的工作区概览每次由内核从数据库生成（一组有界
  查询，04 §5），模型看到的永远是当前版本；它要细节时用 `read_workspace` /
  `read_document` 取一段。
- **编排者不读正文。** 剧本、分镜、提示词的正文在文档里，写它们的是各条链
  （各自带着为那件事裁好的上下文）。编排者手里是「分镜 v3，8 镜，共 32 秒」。
- **旧的工具结果先清，再压缩。** 超过预算的 60% 时，较早的 `tool_result` 的 `data`
  在装配时替换成一行存根（事实可以再查）；仍超出才做滚动压缩：把 `seq ≤ n` 折叠
  成一条 `summary`（保留：用户明确的要求与否决、已做的决定及理由、试过并放弃的
  方案、尚未完成的待办），保留最近 K 个回合原文。压缩失败不影响本次推理，退回
  滑动窗口。
- **token 估算在写入时算好**（每条目一列），装配只读元数据，不在线分词。
- **需求摘要与待办是会话行上的结构化记忆**，不在条目里滚动，压缩不会丢。

系统提示词按项目的提示词规范写：是提炼出的**标准**（满足什么条件时做什么），
不放示例句、不放反例；分语言的 markdown 源文件，与提示词包同一套编译方式。

## 8. 模型调用

`streamChainText` 旁新增 `streamChainStep`：同一条咽喉（渠道选择、故障切换、
计费、追踪、存活超时、输出语言），多接受 `tools`，多返回 `toolCalls`。不让 SDK
自动执行工具（不传 `execute`），循环由我们掌握。

> 实施状态：运行时已经支持原生工具调用和动作信封两种形态。原生形态只在 `ai_model_capabilities.tool_calling=true` 覆盖所有候选渠道时启用；未知或未通过时使用动作信封。
>
> 自动学习（2026-11-19）：平台渠道与账户连接（`u:` 路由）都一样。某个「路由 × 模型」第一次进入 Agent 且结果未知时，`LlmPoolModels.learnToolCalling` 在后台发一次小探测（`lib/ai/tool-calling.ts` 的 `probeToolCalling`：流式、一个工具、最多 1024 输出 token、30 秒），本次 run 仍用信封，之后的 run 用原生调用。模型调用了工具 → `true`；正常结束却没调用、或服务商明确拒绝 `tools` → `false`（中转丢掉 `tools` 与模型忽略工具无法区分，一律按不支持）；超时、故障、输出被截断 → 不记录，同一副本 10 分钟内不重探。`false` 7 天后重探。原生模式下服务商明确拒绝 `tools`（400/404/422 且报错指向 tools/function）时，`streamChainText` 抛 `NativeToolCallingRejectedError` 并把该模型的所有候选路由记为 `false`，turn 链用信封重做这一步，用户不会看到失败。原生模式下文字永远不执行，即使看起来像 `<actions>` 块（可能是示例或引用的材料）；只有系统选定的信封模式才从文字里读调用。`scripts/probe-agent-tool-calling.ts` 仍可手动探测。

两种线上形态，由语言模型目录里新增的能力标记 `toolCalling` 决定：

| 形态 | 条件 | 做法 |
|---|---|---|
| 原生工具调用 | 该模型在该渠道探测通过 | AI SDK `tools`；并行调用按模型能力开启 |
| 动作信封 | 探测不通过或未探测 | 系统提示词末尾附工具清单与输出协议，模型在回复末尾写 `<actions>[…]</actions>`。先做确定性归一化再解析（见 10 §2.1）；读不出的那一条单独告诉模型，读得出的照常执行 |

- 对内核和工具而言两种形态没有区别（都是 `{text, toolCalls}`）。
- 探测是每个「模型 × 路由」一次的小请求，自动发生，结果写进 `ai_model_capabilities`。**探测要发真实请求**（README Q5），
  费用由该路由的付费方承担（账户连接即用户自己的密钥），量级是一次最多 1024 输出 token 的调用。
- 编排模型：会话可选，候选 = 账户可用且 `toolCalling` 通过的模型；平台默认值在
  系统设置里。被调用的各条链仍用它们各自的模型绑定，与编排模型无关。

## 9. 可靠性

| 问题 | 处理 |
|---|---|
| run 重试 / 进程在循环中途崩溃 | 每次模型调用的输出与每个工具结果**当时**就落条目。重试的 run 从条目日志装配，天然从断点继续；没有结果的工具调用按 `callId` 重新分发，幂等键保证不重复产生副作用 |
| 工具执行到一半崩溃 | 作业行与目标索引在调用下游之前先写；下游全部接受幂等键（消息的 `clientMessageId`、任务与工作流运行的幂等键）。恢复时重放同一个调用得到同一个结果 |
| 事件丢失（副本重启、Redis 抖动） | 调度器对账直接查目标状态 |
| 重复唤醒（两个副本同时处理同一事件） | 唤醒是对会话行的条件更新（`wake_seq` 自增），只有一个成功 |
| 作业永不结束 | 每个作业有截止时间（来自能力声明）；到期按失败处理并唤醒，底层任务有它自己的超时 |
| 停止 | 取消当前 run（现有的跨副本取消）；是否连带取消作业由用户选，取消走各目标自己的取消接口 |
| 写冲突 | 会话行的状态与计数用乐观版本列；条目 `seq` 在会话行上分配 |
| 提示词或工具集随版本变化 | 会话记录 `agent_version`。新版本对进行中的会话在**下一回合**生效；若工具被移除，条目里的旧调用仍可读（它们只是历史文本） |

## 10. 观测

- 每次模型调用照常进 `agent_llm_calls`（带 run id、步骤 id、purpose `agent_turn`），
  对话里的「运行详情」直接可用。
- 运行步骤时间线新增 `tool` 一类：工具名、入参摘要、结果状态、耗时。界面上是
  「工作过程」折叠区里的一行。
- 会话级指标：回合数、模型调用数与 token、工具调用数（按能力）、闸门数与等待
  时长、作业数与失败率、从首条消息到成片的墙钟时间、花费。用于判断哪一步最
  常让人修改、哪一步最常失败。

## 11. 端口一览

内核、能力包、Agent 三方的契约（`CapabilityPack`、`AgentTool`、`AgentManifest`）
与内核的出入站端口（`TurnRunner`、`Transcript`、`TurnSource`、`JobSignals`）定义在
[08 §3](08-layering-and-decoupling.md)。chat 一侧为此泛化的端口：

```ts
// modules/chat —— 泛化自 free-chat 的三个端口；chat 不知道注册者是谁
interface ConversationDomain {
  context?: ConversationContextSource          // assemble(run, thread)
  runSettled?: ChatRunSettledHook              // 成功时共享完成事务
  activity?: (a: ChatThreadActivity) => void
  runsPerAccount?: () => number                // 每账户并发
}
type ConversationDomains = Partial<Record<ChatThreadPurpose, ConversationDomain>>
interface ChatRunObserver { runSettled(run, status): void }   // 任一运行结束，提交后、尽力而为
```

组合根把它们接起来：`TurnRunner.schedule` → chat 排一个运行；chat 的会话域
`context` / `runSettled` → 内核的 `TurnSource.open` / `settle`；`ChatRunObserver`
与任务、工作流事件 → 内核的 `JobSignals.targetSettled`；`Transcript.post` → chat
的系统消息与引用 part。
