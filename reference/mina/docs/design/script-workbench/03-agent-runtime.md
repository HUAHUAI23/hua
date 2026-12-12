# 03 — Agent 内核

> 剧本工作台自己的 AI 编排内核。核心立场：**这套流程是确定性状态机，
> 不是自主 agent**——步骤、模块、Checkpoint 全部预先声明，模型只在受限
> 位置上生成，不决定流程走向。

## 1. 分层与依赖纪律

```text
API LAYER      REST + WS：剧本 / 阶段启动 / 阶段门 / 步骤运行 / Checkpoint 应答 / 事件流
      ↓
ENGINE         StageMachine · StepRunner · ModuleRouter · RepairLoop · CheckpointGate
      ↓
CAPABILITY     ModuleRegistry · ContextAssembler · Validators · ModelGateway
      ↓
STORE          ScriptDocuments(版本链+提案) · RunState · EventLog · Trace
```

分层判断标准：**哪一层被换掉的概率最高，就隔离得最干净。**

| 纪律 | 守法 |
|---|---|
| `modules/screenwriting/**` 禁止 import `modules/agent/*` `modules/chat/*` `modules/series/*` | 单测里的 import 图断言 |
| `engine/**` 禁止出现任何厂商 SDK import，只认 `ModelGateway` 接口 | 同上 |
| `engine/**` 禁止出现面向模型的自然语言字面量 | 所有提示词文字来自 `method-pack/` 或 `engine/prompting/` |
| `validators/deterministic/**` 禁止调用模型 | 纯函数、可单测、毫秒级 |
| `domain/**` 只放 schema 与类型，不放逻辑，不依赖其他层 | — |

**允许共享的基础设施**：`accounts`（认证）、`billing`（`chargeUsage` 与定价）、
`media`（附件读取）、`@mina/i18n`、`@mina/ui`、以及 `@mina/contracts` 里的
纯算法（文本 diff）。这些不是 Agent，是地基。

## 2. 状态机

```ts
type StageRunStatus =
  | 'idle'                // 阶段未启动
  | 'awaiting_gate'       // 等阶段门答案（S3 总集数）
  | 'running'             // 某一步在跑
  | 'repairing'           // 校验不过，定点重生成中
  | 'awaiting_checkpoint' // 提案待决
  | 'blocked'             // 修复超限，带 A/B 方案挂起
  | 'needs_rebase'        // 上游定稿后又发生变化，需人工选择重跑起点
  | 'stage_done'          // 交付物已 finalize
```

| 当前 | 事件 | 下一状态 | 副作用 |
|---|---|---|---|
| `idle` | `start` | `awaiting_gate` / `running` | 建会话、按 deliverable 骨架建交付文档、锁 playbook 指纹与 locale |
| `awaiting_gate` | `gate{totalEpisodes,batchSize}` | `running` | 写 `scripts` 上的答案，解锁后续步骤 |
| `running` | 校验通过 · `required` | `awaiting_checkpoint` | 落提案、写 step_report、推事件 |
| `running` | 校验通过 · `auto_if_clean` 且零违规 | `running` | 直接应用提案，step+1，自动触发下一步 |
| `running` | 出现 `block` 违规 | `repairing` | 定点重生成，attempt+1 |
| `repairing` | attempt > 2 | `blocked` | 带 A/B 方案挂起，**不静默降级通过** |
| `awaiting_checkpoint` | `advance{confirm}` | `running` / `stage_done` | 应用提案；末步则 finalize 交付文档 |
| `awaiting_checkpoint` | `advance{revise, notes}` | `running` | 拒绝旧提案，notes 进 volatile，重跑当前步 |
| `awaiting_checkpoint` | `advance{rollback, toStep, toVersion}` | `running` | restore 文档，游标回退，其后 step_run 标 `superseded` |
| `blocked` | `advance{revise, notes}` | `running` | attempt 归零 |
| `stage_done` | `reopen{toStep,toVersion,notes?}` | `running` | 以旧版作为新版 restore，保留历史，游标回退 |
| 上游重新定稿 | 系统事件 | `needs_rebase` | 下游已有文档保留，但禁止继续跑步骤 |
| `needs_rebase` | `reopen{toStep,toVersion,notes?}` | `running` | 用新上游版本显式重跑，不静默覆盖下游稿 |

**中断必须是数据库里的一行状态**，不是内存里的 `await`：人可能三天后才回来
点确认。进程重启后由 `GET /api/scripts/:id/overview` 重建全部 UI 状态。

`checkpoint` 是方法配置，不是 Agent 的硬编码。`required` 会在提案生成后进入
`awaiting_checkpoint`；`auto_if_clean` 在零违规时原子提交提案并推进，Web 客户端
继续触发下一步。任何 warn 或 block 都不会静默越过人工检查。

### 2.1 阶段门与游标

**S3 启动硬拦截**：`stages[3].gate` 存在 ⇒ `start` 后 status = `awaiting_gate`，
此时任何 `runStep` 请求返回 `SCRIPT_STAGE_GATE_UNANSWERED`。前端把输入区换成
门表单（只填总集数；每批固定 5 集不可编辑）。这是把方法论的"必须先问多少集"从提示词约束
变成状态约束。

```text
S3：cursor = { from: 1,  to: 5  } → 6 步走完 → 末步 confirm
    → 若 to < totalEpisodes：cursor = { from: 6, to: 10 }，step 回到 batching.startStep（=1）
    → 否则 stage_done
S4：cursor = { from: n, to: n } → 6 步走完 → n+1，直到 n > totalEpisodes
```

`batching.startStep` 声明"下一批从第几步重来"。S3 内建包必须为 1，
严格实现“每 5 集完整走 6 步”。首批第 1 步创建全局 `episode_plan`；
后续批次第 1 步对该 5 集所属切片重做大纲切分与商业里程碑评审，
必要时以 `transform` 提案显式修订全局分集表。因此 40 集 = 8 轮 × 6 个
Checkpoint，不会少跑任何一轮的第 1 步。

## 3. 一步的执行时序

```text
POST /api/scripts/:id/stages/:stage/steps        （或 advance(confirm) 内部自动触发）
 1  StageMachine 校验：阶段已启动 / 门已答 / 状态可运行 / 游标有效
 2  ModuleRegistry.resolve(playbook, stage, step) → 固定模块表 + 动态白名单
 3  ModuleRouter：仅当本步带用户新发言时运行（纯推进时零开销）
 4  ModuleRegistry.load(ids) → L2 正文（LRU + 内容哈希）
 5  ContextAssembler → StepContextPacket { stable, volatile }
 6  创建 script_step_runs 行（status='running'）——**先落库再调模型**
 7  ModelGateway.complete({ tier, system, user, schema })
 8  三层校验：确定性 → 协议/schema → 判官
 9  RepairLoop：只回灌违规项与其指向的片段，≤2 次
10  将结构化 patches 展开为 1..N 个 step_run_output，每个定位一份文档和一个 section
11  ScriptDocuments.propose(...) → 版本链上的 1..N 个提案 + diff
12  写 step_report / violation / proposal 会话记录 + 事件；记 trace 与计费
13  CheckpointGate：required → awaiting_checkpoint；confirm 在单个事务中应用本步所有输出
```

## 4. 上下文装配：一跳输入 + 投影

```ts
interface StepContextPacket {
  // 静态段：跨步骤高度重复 → 打 provider 前缀缓存
  stable: {
    systemProtocol: string                          // 引擎
    stageInstruction: string                        // 方法包
    modules: Array<{ key: ModuleKey; body: string }> // 按 key 升序
    outputProtocol: string                          // 引擎
  }
  volatile: {
    upstream: string                 // 上一跳交付物（按 step.reads 裁剪）
    currentSections?: Array<{        // 本步 writes 的现有内容（支持五集批次与连续改稿）
      documentId: string
      episodeNumber?: number
      sectionId: string
      content: string
    }>
    readSections?: Array<{           // step.reads 声明的本阶段已确认小节；只读，不暗示可写
      documentId: string
      episodeNumber?: number
      sectionId: string
      content: string
    }>
    bible?: BibleProjection          // S4 必带；S2/S3 带人物卡片段
    seam?: { previousTailLines: string; openHook: Hook }   // S4
    userNotes?: string               // Checkpoint 打回的修改意见
    violations?: Violation[]         // 修复回环定点回灌
  }
}
```

| 阶段 | 上游输入（一跳） | 投影 / 附加 | 规模 |
|---|---|---|---|
| S1 | 用户创意 / 原文 | — | 小 |
| S2 | 梗概全案全量 | — | 小 |
| S3 | 大纲全案全量 + 本批相关序列切片 | 分集表 | 中，按批切 |
| S4 | **仅当集**细纲 | Bible 投影 + 上一集缝合尾 | 小且恒定 |

`upstream` 只承载上一跳整包；同阶段依赖由 `step.reads` 映射进
`readSections`，并与 `outputs/currentSections` 的可写边界明确分开。

**会话记录不进上下文。** 这是"一跳输入"从规则变成机制的关键一步：如果靠
模型自觉只看上一份，40 集的剧本跑到第 20 集时每次调用都在为早已无关的梗概
讨论付费。用户的修改意见通过 `volatile.userNotes` 显式传入，不需要历史。

验收：**第 20 集的上下文规模与第 2 集在同一量级**（08 篇 DoD）。

## 5. 动态激活 = 受限路由

总指令原文里"根据流式谈话智能判断并激活对应模块"必须与固定编排用**完全
不同的机制**实现。把它也交给模型是多数 agent 项目失控的起点。

```ts
const { object } = await gateway.structured({
  tier: 'fast',
  schema: z.object({
    activate: z.array(z.enum(candidateKeys)),   // candidateKeys = step.mayActivate
    reason: z.string().max(120),
  }),
  system: routerProtocol(locale),
  user: `候选模块（仅元数据）：\n${manifestLines}\n用户发言：${userTurn}\n不满足触发条件时返回空数组。`,
})
```

- 候选集只有 `step.mayActivate`（白名单），不是全部 41 个；
- 只喂 L1 元数据（`purpose` + `activateWhen`），命中后才读 L2 正文；
- 路由结果写进 `script_step_runs.module_keys`，状态框显示它。

## 6. ModelGateway

引擎与厂商之间唯一的门。

```ts
export interface ScriptModelGateway {
  /** 结构化出参：generator / classifier / auditor 都走这条。 */
  structured<T>(input: {
    tier: ModelTier
    schema: ZodType<T>
    system: StepContextPacket['stable']   // 拼装顺序由 gateway 固定，调用方无从打乱
    user: string
    trace: TraceRef
  }): Promise<{ value: T; usage: Usage }>

  /** 长文本产出（S4 正文草稿）走流式，供 UI 逐字呈现。 */
  stream(input: { ... }): AsyncIterable<string> & { usage: Promise<Usage> }
}
```

- **档位**：`fast` / `main` / `judge` 三档由配置映射到具体模型；
  未配置时全部回落主模型——不配置也能跑是硬要求。
- **结构化出参走 `json_schema`，不是 `json_object`**：provider 必须以
  `supportsStructuredOutputs: true` 构造。缺这一位时 AI SDK 退化成
  `response_format: json_object`，OpenAI 兼容端点会以
  "messages must contain the word 'json'" 拒绝**每一次**调用——
  2026-09-03 之前本工作台的每一步都是这样失败的，且失败被
  `SCRIPT_AI_STEP_FAILED`（"模型未配置或不可用"）盖住，看起来像配置问题。
  strict 模式还要求每个属性都出现在 `required` 里，所以**面向模型的 schema
  不允许 `.optional()`**：`ScriptStepGenerationSchema` 用 `null` 表达"没有集号"，
  服务端读的是 `ScriptStepOutcomeSchema`（同一形状，该字段可省略），
  两者之间在 step-runner 里一次性归一。
- **超时与限流**：指数退避重试 3 次，**不计入 `attempt`**（那是质量维度的计数）。
- **trace**：每次调用一行 `script_llm_calls`（含失败的），带 system 全文、
  序列化 messages、finishReason、token 用量、耗时、`stepRunId` 与 `attempt`。
- **计费**：调用同一个 `BillingService.chargeUsage`，idempotency key 由
  `(stepRunId, attempt, purpose)` 生成。独立的是 Agent，不是账单。

## 7. 校验与修复：把审计器变成测试

| 层 | 手段 | 覆盖 | 失败处理 |
|---|---|---|---|
| L1 确定性 | TS 纯函数 / 算术 / 正则 / 词表 | M15 归零、M21 分配、M23 M34 配比、M40 钩子、M10 M33 红线 | 直接 block，附精确坐标 |
| L2 结构 | 协议 parser + zod + 业务不变式 | 所有 generator / classifier 出参 | 带解析错误重试 1 次，仍失败 block |
| L3 判官 | LLM-as-judge + 评分卡 + 固定少样本 | M09 底层逻辑、M18 三维目标、M05 三要素、M37 表里对冲 | 低于阈值 warn/block（后期上线） |

```ts
export interface Violation {
  code: string                    // 'M15.POINTERS_NOT_ZEROED'
  severity: 'block' | 'warn'
  where: string                   // JSON Pointer 或 section 内字符区间
  message: string                 // 拦截判语，沿用模块文档口吻
  fixes: [FixOption, FixOption]   // 方案 A / B
}
```

**修复回环的关键约束：只回灌违规项和它指向的那一小片产物，不要整步重跑。**
整步重跑会让已通过校验的部分无谓漂移，是这类流水线最常见的质量倒退来源。

```text
attempt 0 → block → volatile 只放 { 违规片段, violations }
attempt 1 → 仍 block → 同上（不累加历史违规）
attempt 2 → 仍 block → status = 'blocked'，把两个方案交给人
```

### 7.1 确定性校验器示例

```ts
// validators/deterministic/m15-pointers-zeroed.ts —— 根本不需要模型
export const m15PointersZeroed: DeterministicAuditor<OutlineProjection> = (outline) => {
  const crisis = outline.sequences.find((s) => s.no === 7)
  if (!crisis) return [missingSequence(7)]
  if (crisis.R <= 10 && crisis.E <= 10) return []
  return [{
    code: 'M15.POINTERS_NOT_ZEROED',
    severity: 'block',
    where: '/sequences/7/pointers',
    message: `序列7 双指针为 R=${crisis.R}, E=${crisis.E}，未彻底归零，势能不足。`,
    fixes: [
      { label: '方案A', patch: '剥夺主角最后的退路（盟友背叛 / 底牌失效）' },
      { label: '方案B', patch: '让期望目标本身被证伪（要救的人早已死亡）' },
    ],
  }]
}
```

## 8. 文档层：版本链与提案

剧本工作台自己的文档存储，形态照抄制片工作台已被验证的那一套：

```text
script_documents            当前稿（每 (script, docType, episodeSlot) 一份）
script_document_versions    append-only，每次替换内容追加一版
script_document_proposals   AI 产出的待决提案：base_version + 提案正文 + 逐块决策
```

引擎写入路径：

```text
StepRunner 产出 1..N 个段落补丁
  → 每个补丁用 (docType, episodeNumber?, sectionId) 定位文档
  → sectionRange = parseScriptDocument(current).sections[sectionId]
  → spliceSection(current.content, sectionRange, 正文)
  → 创建 script_step_run_outputs 关联补丁、文档与提案
  → proposal 会话消息写入 artifacts[]（documentId/proposalId/docType/sectionIds/episodeNumber?）
  → 若文档尚无内容（阶段刚建骨架）→ 直接提交为新版本
     否则 → 建提案，计算 diff hunks，等 Checkpoint
```

S3 一步可同时产出 5 份补丁，S4 第 4–6 步可对同一集正文顺序
`transform`。`advance(confirm)` 以 `step_run_id` 为边界原子应用全部提案；
任何一份发生 base-version 冲突时整步不推进，避免出现“第 6 集已确认、
第 7 集还在上一步”的半批次状态。

会话消息只保存文档与提案引用，不复制长正文。前端用 artifact 卡片打开
`DocumentWorkspace`；`artifacts` 为可选字段，因此升级前的历史 proposal 消息
仍可解析，当前待决步骤还能通过 `script_step_run_outputs` 补出入口。

人工编辑走 `PUT`（带 `expectedVersion`，冲突 409），与引擎写入共用同一条
版本链。**引擎运行期间前端锁定编辑（UI 层约束，不做服务端锁）。**

`restore(sourceVersion, expectedCurrentVersion)` 把旧版本作为新版本追加，
不删历史；回退游标时一并调用。

## 9. 成本：S4 起步 240 次调用

40 集 × 6 步 = 240 次，加修复回环与 S3 的 48 次，一部剧的量级在 300+。
四件事缺一不可：

1. **缓存边界卡在 stable / volatile 之间**，静态在前、动态在后。
2. **拼装顺序绝对稳定**：模块按 key 升序，总指令永远第一段。
   顺序抖一次，整段前缀缓存全废。
3. **跨集同步骤命中**：第 7 集第 4 步与第 8 集第 4 步的 stable 段**逐字节
   相同**（同阶段、同步骤、同模块集合）。这是 S4 缓存命中的主要来源，
   比"同一集内跨步骤"重要得多——所以模块正文里不得出现集号，集号只活在
   volatile 段。
4. **分级模型**：路由与分类走 fast 档。

`script_step_runs` 记录 `prompt_tokens / cached_tokens / completion_tokens`，
剧本页的「用量」面板给出累计成本与缓存命中率。

### 2026-12-09 跨步共享前缀

灰度数据显示：同一步的连续调用能命中缓存，但换到下一步时几乎为 0。原因是系统消息在平台规则和阶段说明之后，紧接着就是本步的方法和说明，各步从这里开始不同，后面几万字的前序成果每步都要重新读。

现在一次创作调用按下面的顺序拼装，内容不变，只调整位置：

| 位置 | 内容 | 什么时候变 |
| --- | --- | --- |
| 系统消息 | 平台规则、输出规则、阶段说明、工作语言 | 同一阶段内不变 |
| 用户消息·共享材料（JSON） | 作品、作者原始材料、前序成果（顺序固定）、本批已写的前几集 | 只在末尾追加 |
| 用户消息·本步 | `# Methods` 方法、`# Current step` 说明与约束、按需加载的方法 | 每步不同 |
| 用户消息·本次（JSON） | `execution`、产出目标、现稿、作者修改、进度、问题、备注、附件 | 每次不同 |

验证（2026-12-08、12-09）：
- 离线模拟：用灰度 3,064 次创作调用模拟，可复用的开头从 13.7% 提高到 68%。
- 实测：在作者自己的剧本上连续跑第 2 阶段第 2–6 步，上游报告的缓存从每步 640 token 增加到 3.3k、7.2k、11k、13.4k。
- 盲评：4 个步骤、新旧顺序各 3 份，作者盲评平均分都是 4.0。

同一步多集并行时，第一集先发，等它开始输出、结束或过 30 秒，其余各集再发，以便共享已缓存的前缀。同一剧本、同一阶段的调用带同一个 `prompt_cache_key`，只经路由池发送，上游不接受时自动去掉。缓存数量从各上游自己的用量字段读取（OpenAI 系 `prompt_tokens_details.cached_tokens`、DeepSeek `prompt_cache_hit_tokens`、Claude 中转 `cache_read_input_tokens`、Kimi `cached_tokens`、Gemini `cached_content_token_count`）。诊断信息记下取值来自哪个字段，以及上游用量里有哪些字段。

## 10. 持久化、幂等与事件流

### 10.1 幂等键

`script_step_runs` 唯一键 `(stage_run_id, stage, step, cursor_from, cursor_to, attempt)`。
重复提交返回已有记录而不是新建一条。

### 10.2 崩溃恢复

`script_step_runs` 行在调模型**之前**创建。进程重启后，
`BackgroundTaskScheduler` 的 tick 调用 `screenwritingService.reconcileStepRuns()`：
超过阈值仍处于 `running` 的行判为中断，转 `failed` 并把阶段状态退回
可重跑（`running` → 允许重新发起该步），错误写进会话记录。
**复用调度器是基础设施复用，不是 Agent 复用。**

### 10.3 事件流

```text
script_run_events（append-only，会话内单调 sequence）
  step.started / step.delta / step.validated / step.proposed
  step.repairing / step.blocked / stage.gate_required / stage.done
        ▼
WS  GET /api/scripts/:id/events?sinceSequence=
  连接时按 sinceSequence 补齐历史事件，再转推实时事件
```

事件**先落库再推流**，客户端断线重连靠 `sinceSequence` 补齐，不依赖内存队列。
WS 的鉴权与来源校验沿用仓库既有做法（cookie 会话 + `MINA_ALLOWED_ORIGIN`）。

所有 `step.*` 事件都携带 `payload.stepRunId`，前端据此把一次请求的连续
`attempt 0..N` 自动修复组合成同一条流式工作过程。步骤结束后，调试复制再按需请求
`GET /api/scripts/:id/steps/:stepRunId/trace`；响应只包含账户与剧本双重约束下已落库的
system prompt、请求消息、模型响应、用量、耗时与错误，不提供或推测隐藏思维链。

### 10.4 可追溯

每条 `script_step_runs` 记录：

```text
module_keys[] / module_fingerprints{} / stage_instruction_hash / playbook_id
model_tier / model_id / prompt_tokens / cached_tokens / completion_tokens / latency_ms
violations[] / outcome / document_id / document_version / proposal_id
```

这几列是后面回答"为什么这一版突然变差了"的唯一依据。方法包可以随便改，
但**已产出的每一版文档都能追回它是被哪个版本的哪几条模块写出来的**。

## 11. 错误分类

| 类型 | 处理 |
|---|---|
| 协议 / schema 解析失败 | 带解析错误重试 1 次，仍失败 → block |
| 模型超时 / 限流 / 网络 | 指数退避重试 3 次，**不计入 attempt** |
| 确定性校验 block | 进 RepairLoop，计入 attempt |
| 判官 block | 进 RepairLoop，只回灌评分卡里失分的维度 |
| RepairLoop 超限 | `blocked` + A/B 方案挂起，不静默降级通过 |
| 提案应用冲突（文档被手工改过） | 409 + 合并冲突解决界面，游标不动 |
| 阶段门未答 | `SCRIPT_STAGE_GATE_UNANSWERED`，前端渲染门表单 |
| 进程中断 | 调度器 reconcile 转 `failed`，允许重跑该步 |
| 计费失败 | 与 trace 分离：trace 写入失败只记日志；计费失败使该步 `failed`，不产出提案 |
