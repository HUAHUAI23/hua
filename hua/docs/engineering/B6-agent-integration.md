# B6 · Agent 集成层

## 1. 定位与能力要求

**定位**：把 Hua 的全部能力变成 Agent **用得好**的工具，并让 Agent 与人顺畅协作。B6 不实现领域逻辑：每个工具都是对某个服务方法的薄封装。B6 负责的是模型这一侧的全部体验，包括工具设计、模型看到的上下文、花钱的控制、后台任务完成后的唤醒、Agent 角色的定义，以及衡量效果的评测体系。

**能力要求**：LLM 应用工程（工具 schema 设计、提示词、上下文与 token 预算、KV cache）、harness 的 Agent Loop / Session / tools / jobs / interaction / preset / skill 机制、评测方法。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| 全部模型工具（画布、生成、流程、媒体、资产、文档、链、成片） | 工具背后的服务（B2、B3、B4、B7） |
| `defineHuaTool`：工具元数据（sideEffect、requires / produces、估价） | |
| `@hua/facts`：现场事实注入 | |
| `@hua/policy`：花钱审批、自主度档位、预算 | 审批卡片的界面（B5） |
| 任务完成后的唤醒（包括 Agent 不在内存中时恢复 Session） | 任务本身（B3） |
| Hua 的 Session 事件清单 | |
| Agent 定义：preset（通用、导演、编剧、资产管理员）与 skill（做法指南） | 链内部的提示词（B7） |
| 子 Agent 与 workflow 的使用策略（例如多镜头并行） | |
| 评测体系：场景用例、录制回放、指标 | |
| 每个工具的 `presentationMeta` 格式（与 B5 约定卡片） | 卡片的渲染（B5） |

## 3. 交付的包

| 包 | 内容 | 里程碑 |
|---|---|---|
| `@hua/agent-kit` | `defineHuaTool`、工具元数据注册表、Hua Session 事件声明、共享的结果格式化 | M1 |
| `@hua/tool-canvas` | `canvas_read`、`canvas_add_nodes`、`canvas_update_node`、`canvas_remove_nodes`、`canvas_connect`、`canvas_group` | M1 / M2 |
| `@hua/tool-generate` | `generate_image`、`generate_video`、`task_status`、`task_cancel` | M1 / M2 |
| `@hua/tool-flows` | `flow_run`、`flow_status` | M2 |
| `@hua/tool-media` | `media_view`（看图、看视频抽帧）、`media_import` | M1 / M2 |
| `@hua/tool-assets`、`tool-documents` | 资产与文档的读写 | M2 |
| `@hua/tool-chains`、`tool-compose` | 调用链路、合成成片 | M3 |
| `@hua/facts` | 现场事实注入 | M1 |
| `@hua/policy` | 审批与预算 | M2 |
| `@hua/agent-wake` | 任务完成后的唤醒 | M1（Agent 在内存中）/ M2（恢复 Session） |
| `hua/packages/agent/presets/*` | Agent 定义（preset 的 cordis.yml + 系统提示词） | M1 / M3 |
| `hua/packages/agent/skills/*` | 做法指南（skill） | M3 |
| `hua/evals/` | 评测用例、运行器、报告 | M1 起 |

## 4. 架构

```text
                         preset（选哪些工具 + 角色提示词）+ skill（按需加载的做法指南）
                                                  │
 用户消息 ──▶ Agent Loop（harness）── agent/pre-step ──▶ @hua/facts：比较 canvas seq / fingerprint，追加当前 Step 的变化消息（写入 Session）
                  │
                  │ 模型返回工具调用
                  ▼
            tools/pre-execute（waterfall）──▶ @hua/policy：read / draft 放行；spend → 估价 → 按自主度与预算决定
                  │                                         放行 / 请求审批（interaction seam）/ 拒绝
                  ▼
            工具 execute ──▶ ctx.<service>（B2/B3/B4/B7）
                  │
                  ├─ instant：直接返回简洁结果 + presentationMeta
                  └─ job：genTasks.create + attachJob → 立即返回 job id，本回合结束
                                   │
         hua/task/settled ──▶ @hua/agent-wake ──┬─ Agent 在内存中：ctx.jobs 完成通知（tool-jobs）
                                                       └─ 不在内存中：ctx.agents 恢复 Session → followup（完成通知）
```

## 5. 关键设计

### 5.1 工具设计规范

- **一个工具对应一个用户能理解的动作**；工具名格式为 `<domain>_<verb>`。
- **批量优先**：`canvas_add_nodes` 一次可以添加多个节点和连线，减少回合数。
- **返回简洁**：返回 id、状态和一句话摘要；详细内容让模型通过 `*_read` 按需获取。完整数据放进 `presentationMeta` 给 UI 使用，不进入模型上下文。
- **错误可以改正**：参数错误、前置条件不满足时，返回稳定的错误码 + 一句话原因 + 改正建议（例如「节点 n_12 不存在；可以用 canvas_read 查看现有节点」）。
- **描述写清楚四件事**：什么时候用、前置条件、会产生什么、是否花钱。
- **人与 Agent 同路径**：工具调用的必须是 UI 也在用的同一个服务方法；每个工具都有一个测试，证明它与对应的 UI 操作结果一致。

### 5.2 工具元数据

```ts
defineHuaTool({
  ...harnessToolDefinition,          // name、description、parameters、output、execute（harness defineTool 的参数）
  hua: {
    sideEffect: 'read' | 'draft' | 'spend',
    kind: 'instant' | 'job',
    requires?: string[],             // 需要已经存在的产物种类，例如 'canvas'、'storyboard'
    produces?: string[],
    estimate?: (args, ctx) => Promise<CostEstimate>,   // spend 类工具必须提供
  },
})
```

元数据注册在 `@hua/agent-kit` 的注册表中，由 policy 读取；`requires` 与 `produces` 同时用于生成 preset 提示词中「能力依赖关系」一节（mina 的做法：声明只有一个来源，提示词与实际检查不会不一致）。

### 5.3 现场事实注入

- 时机：`agent/pre-step`（waterfall，必须调用 `next()`）。
- 内容：当前会话绑定的画布（以及 M2 起的资产、文档、运行中的任务）自上次注入以来的变化，**排除 Agent 自己造成的变化**；例如「用户修改了 n_12 的提示词」「镜头 3 的视频生成失败：内容审核未通过」。
- 首次进入会话时注入概况（节点数量与类型、运行中的任务、最近的错误），控制在 300 token 以内；之后每次只注入变化，单次不超过 200 token，超出时折叠为「还有 N 处变化，用 canvas_read 查看」。
- **写入日志**：通过 `agent/pre-step` waterfall 将事实作为当前 Step 的 `user/message` 加入 request，并以 Hua Session 事件记录已纳入消息的 `seq` 与 fingerprint，保证 Session 恢复后不会重复注入，也不会遗漏。不得通过 `agent.inject()` 投递 facts，因为它只进入下一 Step；`agent/pre-step` 是 facts 的唯一注入来源。
- 内容放在消息尾部，不改动系统提示词，以免破坏 KV cache。

### 5.4 花钱的控制

| 自主度 | 行为 |
|---|---|
| 每次都问（默认） | 每个 spend 调用都请求审批 |
| 预算内自动 | 单次低于阈值，并且会话累计未超预算时自动执行；否则请求审批 |
| 全自动 | 只受会话预算上限约束 |

- 审批通过 harness 的 interaction / approval seam 发起，卡片由 B5 渲染；审批结果写入 Session 事件（可以回放，可以审计）。
- 会话已花费的金额由 B3 的 `usage` 统计；BYOK 来源按参考价计算。
- 被拒绝时，工具返回「用户拒绝了这次生成」，模型可以据此调整方案。

### 5.5 后台任务与唤醒

- spend 类工具都是 job 类型：提交后立即返回，本回合结束（不占着模型等待几分钟）。
- Agent 在内存中：通过 harness `tool-jobs` 的完成通知唤醒；
- Agent 不在内存中（会话已被释放，或者应用重启过）：`@hua/agent-wake` 订阅 `hua/task/settled`，通过 `ctx.agents` 恢复该 Session，再投递一条完成通知。M1 初期确认 harness 恢复 Session 与投递通知的具体 API（`ctx.agents` 的 resume，以及实验性的 `session-auto-resume`）。
- 多个任务同时完成时合并为一条通知，避免连续唤醒。

### 5.6 Agent 定义

| preset | 工具 | 定位 | 里程碑 |
|---|---|---|---|
| 通用（默认） | 全部 Hua 工具 + harness 通用工具（文件、网页、todo、subagent） | 自由创作助手 | M1 |
| 导演（AIGC 成片） | 链、资产、文档、画布、生成、成片 | 从一句话或一段文案到成片 | M3 |
| 编剧 | 文档、剧本工作台、链（写作类） | 剧本写作 | M3 |
| 资产管理员 | 资产、媒体、生成（图片） | 角色、场景、道具的整理与出图 | M3 |

- 做法指南（mina `agent-apps/aigc/guides.ts`）改为 harness skill，按需加载。
- 多镜头并行生成：通过 harness 的 subagent 或 workflow 扇出，每个子 Agent 负责一个镜头，父 Agent 只汇总结果。

### 5.7 Hua Session 事件

所有新增的模型可见内容都必须有对应的 Session 事件（通过 `SessionEventMap` 声明合并实现，遵守 harness 的投影规范）。初始清单：

| 事件 | 用途 |
|---|---|
| `hua/facts-injected` | 已注入的 fingerprint（画布、资产、文档） |
| `hua/facts-watermark` | 只有 Agent / plan 自有变化时推进的 seq 与 fingerprint |
| `hua/approval` | 审批请求与结果 |
| `hua/canvas-binding` | 会话与画布的绑定关系 |

### 5.8 评测体系

- 用例：一句自然语言需求 + 初始状态（画布或资产）+ 期望结果的判定函数（例如「画布上有 3 个生图节点，并且都已成功」）。
- 运行：使用录制好的 LLM 响应与生成结果回放（CI 中免费、稳定）；灰度阶段起每周使用真实模型运行（开发阶段只用 mock，见 15 §1.3）一次，评估实际效果。
- 指标：成功率、平均回合数、工具错误率、token 消耗、费用、需要用户介入的次数。
- 每次修改工具描述、preset 提示词或事实注入格式时，都要运行评测，并在 PR 中附上结果对比。

## 6. 对外接口

| 提供 | 消费方 |
|---|---|
| `defineHuaTool` 与工具元数据规范 | B7（链工具也按此定义） |
| 每个工具的 `presentationMeta` 格式 | B5 |
| 审批请求格式 | B5 |
| Session 事件清单 | 负责人（评审）、B5（渲染） |

| 依赖 | 来自 |
|---|---|
| `canvas`（read / apply / describeChanges / fingerprint / undo）、`flows` | B4 |
| `genTasks`（含 settled 事件）、`generation.estimate`、`usage` | B3 |
| `mediaStore`、`mediaDerive`（抽帧） | B2 |
| `storyAssets`、`documents`、`chains`、`composePlanner` | B7 |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `apps/api/src/modules/agent-capabilities/production`（tools、facts、pack） | 2,537 | 工具的描述文案、参数设计、事实渲染、审阅流程：**直接移植**，改为调用 Hua 的服务 |
| `apps/api/src/modules/agent-apps/aigc`（manifest、guides） | 203 | 导演 Agent 的身份与做法指南 → preset 与 skill |
| `apps/api/src/modules/agent-kernel` | 5,866 | **不移植**运行时（由 harness 替代）；可以参考 policy、gates、预算（`objective-model-budget`）、结果整形（`result-shaping`）的规则 |
| `docs/design/agent-plaza/*`（尤其是 07 意图理解、10 自由与稳健、21、23 目标驱动自主、27、28） | — | 工具与事实设计的依据 |

## 8. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0 | 样板能力 `sample-notes`（端到端）；熟悉 harness 的 tools、jobs、interaction、preset |
| M1 | agent-kit；画布工具（读、增、改）；`generate_image`、`media_view`；事实注入（画布）；唤醒（Agent 在内存中）；通用 preset；评测框架 + 「画一只猫」用例 |
| M2 | 其余画布工具、视频与流程工具、资产与文档工具；审批与预算；恢复 Session 的唤醒；事实注入扩展到资产、文档、任务；「三镜头」用例 |
| M3 | 链与成片工具；导演、编剧、资产管理员 preset；skill；子 Agent 并行；评测扩展 |

## 9. 验收标准

- 「画一只猫」评测用例成功率 ≥ 95%（录制回放），真实模型 ≥ 80%（灰度阶段验收）；
- 人修改画布后，Agent 在下一回合能正确说出修改内容；Session 恢复后不重复注入；
- 未经审批，不会产生任何 spend 调用（有测试）；
- 应用重启后，任务完成能够唤醒原来的会话，Agent 继续工作；
- 每个工具的 README 都有 Model Experience 一节，每个工具都有 Session 快照测试。

## 10. 风险

| 风险 | 应对 |
|---|---|
| 工具太多，模型选错工具 | 按 preset 收窄工具范围；评测驱动工具描述的优化 |
| 事实注入的 token 成本 | 只注入变化；设置上限；评测中监控 token 消耗 |
| harness 恢复 Session 的 API 不稳定 | M1 初期确认；必要时由我们实现一个最小的恢复机制 |
