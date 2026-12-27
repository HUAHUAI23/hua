# 模块规格：CHN 链、编译器与提示词包

- 负责人：E4 与 B0，规格起草 E3-codex
- 评审人：E4-codex、B0
- 状态：评审中
- 里程碑：M3「一句话成片」
- 相关：[模块拆分 CHN](../02-module-breakdown.md)、[M3 预览](../07-backlog.md)、[B7 §5.4–5.5](../engineering/B7-domain-chains.md)、[ADR-0009](../adr/0009-llm-through-ctx-llm.md)

## 1. 职责与边界

CHN 在 Host 上执行**单次、单条链**。人和 Agent 都可以从一句话生成剧本，确认版本后提炼风格、抽取资产、写分镜，再把选定镜头编译成画布计划。每一步都能先看结果、改上游、单独重做。导演 preset 和 PLY 选择下一步，链不能自行调工具或启动下一条链。

| 链键 | mina 入口键 | 必需输入与可选上下文 | 成功产物与确认后的去向 |
|---|---|---|---|
| `screenplay` | `writing.screenplay` | 创作意图，可附原文、上一稿和承接片段 | 剧本文本，经 DOC 创建或追加 `script` 版本 |
| `style` | `style.bind` | 风格描述或剧本，可附现有档案 | 摘要、画面与运动要求、各自避用元素、参考说明，保存为作用域内的风格档案 |
| `assets_extract` | `assets.extract` | 指定剧本版本、AST 清单，可附风格 | 按角色、场景、道具列出新增或更新及原文依据。选中后交 AST 写入，返回实际分配的引用键 |
| `storyboard` | `writing.storyboard` | 剧本版本、更新后的清单，可附风格和已有分镜 | 带稳定镜号、正文、时长、可选接续关系的 `storyboard` 文档版本 |
| `shots_compile` | `production.storyboard_to_video` | 已确认分镜版本、镜号集合、资产、模型配置，可附风格、剧本和上传引用 | 每镜生成视频描述与可选首帧描述，纯函数编译为 `PlanGraph` 和逐镜报告，确认后交 CNV 插入 |
| `review` | `production.review` | 分镜版本、待审镜号与计划或看片结果，可附参考要求 | 逐镜列出依据、偏差、修改建议和无法判断项。只出报告 |
| `watch` | `production.watch` | 已授权的媒体 ID、观察区间，可附对照文本 | 按输入顺序返回带时间位置的观察、匹配、差异和未知项。只出报告 |

[AST](AST.md) 管理资产和引用，[DOC](DOC.md) 管理文档版本，[CNV](CNV.md) 管理画布、撤销和计划投影。GEN 提供模型能力，MED 提供媒体，FLW 和 TSK 负责真正的出图、出视频与接续执行。插入计划不会启动生成。成片规划与合成、参考片复刻、导演策略、工作台阶段管理和 M4 云端执行均单独交付。

## 2. 包与角色

| 包 | 角色 | ctx 键或调用方 |
|---|---|---|
| `@hua/chains` | L2 定义、fake、Host provider 和 Remote Controller，管理目录、运行、审批后的调用与结果应用 | `ctx.chains` |
| `@hua/compiler` | 纯函数库，消费只读输入，输出图和诊断 | 由链 provider 调用，无 ctx |
| `@hua/prompt-packs` | 内置包构建、个人包管理与三层组装 | `ctx.promptPacks` |
| `@hua/style-profiles` | 作用域风格档案的读取与版本检查 | `ctx.styleProfiles` |
| `@hua/tool-chains`、`@hua/ui-cards`、`@hua/ui-playbooks` | B6 工具、B5 卡片及 PLY 阶段操作，只消费定义 | Host 工具或 `ctx.remote` |

移植以 `reference/mina/apps/api/src/modules/agent/` 为根。按 `chains/index.ts` 和 `core/chain-module.ts` 的目录与执行器分工，每条链保留独立目录中的 `chain.ts` 和 `prompt.ts`。注册表同时驱动列表和分派，重复键、缺少协议或执行器在加载时报错。保留可替换的 `ChainExecutor`，M3 只注册本地实现。用 `ctx.jobs` 和基于 `ctx.llm` 的 `streamChainText` 接管运行、流、用量、取消与错误分类，不引入 mina 后端、聊天存储或 AI SDK。

## 3. 服务接口

以下为拟议的 Host 接口。先交付定义、fake 和共享契约测试。跨包 ID 使用品牌类型，Remote 只收可序列化的业务参数。

```ts
type ChainKey = 'screenplay' | 'style' | 'assets_extract' | 'storyboard'
  | 'shots_compile' | 'review' | 'watch'

interface Chains {
  list(): readonly ChainDescriptor[]
  estimate(input: ChainRequest): CostEstimate
  run(input: ChainRequest, owner?: Agent): ChainRun
  get(runId: ChainRunId): ChainRun
  outcome(runId: ChainRunId): ChainOutcome | undefined
  cancel(runId: ChainRunId): ChainRun
  apply(runId: ChainRunId, selection: Selection, origin: TaskInitiator): ApplyReceipt
}
```

`ChainRequest` 按 `chain` 区分 §1 的 `intent`，另含 `scope`、`locale`、`idempotencyKey`。文档输入为 `{ documentId, version, range? }`，范围沿用 DOC 的 UTF-16 半开区间。目标为新建标题或已有 ID 与 `expectedVersion`。`shots_compile` 可带 `episodeId`（PLY 的 `scriptId` 与集号），应用时 CNV 在同一次写入中找到或创建该集的分镜视频分区，只收纳本次新建的节点，并在回执返回 `sectionNodeId`。Host 从会话绑定或已认证的 UI 上下文确定画布、项目归属和发起人，对每次调用校验作用域及资源访问权。项目和独立画布按种类与 ID 隔离，插入时还须绑定目标画布。调用方不能自报审批、作者或任意文件路径。

| 方法 | 条件与结果 | 重复调用与费用 |
|---|---|---|
| `list` | 按注册顺序返回键、输入需求、结果类别、可用性及原因 | 只读、免费 |
| `estimate` | 校验输入与模型能力，按用户保存价格 → 内置模型目录非零价格的顺序解析单价，结合 `ctx.llm.resolveModelInfo` 上限、镜头或媒体分段数、上下文和修复上限给出币种、金额与用量指标。缺少价格或上限时返回带模型标识的 `HUA_CHAIN_ESTIMATE_UNAVAILABLE`（内置零价格视为未知，仅用户显式保存 `0` 才按免费计价），禁止按零元放行 | 同一快照同一估算，免费 |
| `run` | 通过审批且输入仍与估算一致，先登记再派发 job。返回运行 ID、job ID、链键、状态和进度 | 同作用域同键同请求返回原运行，异参冲突。仅新运行的模型调用可能计费 |
| `get`、`outcome` | 前者取当前快照，后者在终态返回带状态的产物、诊断、用量及已应用回执，运行中为 `undefined`。找不到时报错 | 只读、免费 |
| `cancel` | 请求停止未完成的 job，返回当前快照。终态保持不变 | 幂等、免费，已发生的用量仍计入 |
| `apply` | 只接受成功候选。文档、风格和完整有效图整体确认，资产每次选一项。返回版本、引用键或节点映射及跳过项 | 按运行与候选项去重，重放返回原回执。无模型费用，报告不可应用 |

### 3.1 提示词与运行

1. 按 `chains/prompt-pack/index.ts` 移植 `zh-Hans`、`en` 的 Markdown 源与构建流程。按链、语言、模块键生成有序清单及内容摘要，构建检查七条链的覆盖、重键和产物一致性。运行时依次组装内置系统协议、启用的有序模块、内置输出协议。内置包只读，复制后可在个人包增删、排序、改名、编辑和启停中间层模块。空清单不回退到内置内容。预览与运行通过同一链注册表取两端协议，三段按空行连接等于实际发送的系统提示词。
2. `promptPacks.catalog()` 返回包与当前选择版本。新建、复制和导入不切换生效包。切换校验选择与目标包版本，不能删除生效包。设置页保存和重置模块时同时校验读取时的包 ID、选择版本和模块修订号，切包冲突保留草稿。多段看片在拆分前捕获一次生效包和正文，所有区间共用同一份提示词。个人包的名称、说明和按链及语言排列的模块共用包版本，冲突时原值不变并返回当前内容与草稿。导入导出只含名称、说明和七条链的双语模块。接口见[提示词包](../../packages/content/prompt-packs/README.md)。`styleProfiles.read(scope)` 返回档案与修订号或空，`save(scope, profile, expectedRev)` 仅在版本匹配时写入，首次创建要求不存在。以上均免费，读取幂等，过期写入报冲突。
3. 只装配链声明的输入。报价取包时用 `capture` 一次读取生效包及模块，冻结实际文档片段、AST manifest、档案、模型能力、语言、包 ID、名称、版本、协议和启用的有序模块。编辑、切包和删除不改变已捕获的工作项。每次调用前通过所属 Session 的日志记录实际模型输入，包括组装后的协议、模块、上下文、可回放的媒体附件引用及修复消息。UI 经绑定会话走同一路径。仅存 ID、摘要或读取最新文档无法重建请求。记录失败则停止调用。
4. 流式草稿仅供预览。完成后校验输出协议、镜号、引用和结构。仅格式或可修正的语义错误进入共享修复循环，附原输出和定位明确的错误，其余输入保持冻结。修复次数、超时、分段并发和输入预算由 Host Config 校验。超过获批预算前停止，重新估算并确认。所有尝试累计用量，校验完成才发布候选。

### 3.2 确定性编译与应用

以 mina 的 `compiler/compiler-types.ts` 和 `packages/contracts/src/modules/agent/plan-graph.schemas.ts` 为移植依据。B0 负责共享 `@ref` 语法及 `PlanGraph` 类型，B4 负责 `canvas.insertPlan`。这两项是 M3 集成依赖，不能假定当前 CNV 已支持。

- Host 先用 AST 的 `manifest`、`resolveRef`、MED 和 `generation.spec` 构造快照。编译器只读快照，不查库、不取时间或随机数、不调模型。同一输入、语言与编译器版本产生逐字节相同的规范化图和报告。
- 解析镜号、时长、首帧和接续，拒绝重复镜号、缺失前驱和环。显式图片按键绑定，角色、场景和道具按 AST 的显式变体、文本状态、分集绑定、默认变体顺序选图。声音和上传引用只解析到授权清单内的媒体。接续引用指向前镜视频尾帧。
- 按首次出现顺序去重并分配图、音、视频槽，按模型能力验证模式和时长。接续占用 `firstFrame`；Host 快照按模型参数提供可用模式、时长及音频配图或视频的组合限制，基于去重后的实际槽位检查。允许的回退写入 `adjustments` 并展示前后值。缺失引用、无法容纳的必要素材或不支持的模式写入 `blockedRefs` 或 `issues`，禁止静默截断。最后才把引用渲染成「图1」或「image1」，写作和修复模型只见稳定引用。
- 每镜输出 `identity = (documentId, shotId)`、输入指纹、节点、边、分组和报告。指纹覆盖正文、引用绑定、风格、模型参数和编译版本。图含阻塞项时可逐镜查看，整图禁止插入。重编保留镜头身份，交 [B4 §5.5](../engineering/B4-canvas-engine.md) 收敛插入，保留布局、成功输出和手改提示词，报告过期输出、跳过项和孤儿节点。
- 应用前复核作用域、上游版本和绑定。DOC 用 `create/save` 写实际读取的 `basisRefs`，已有稿检查 `expectedVersion`。AST 经 `upsert` 写已确认项，禁止推测新引用键。风格按修订号保存。过期候选仍可查看，刷新后显式重做。B6 的资产与文档工具以及编辑器可继续修改已应用的结果。

例如分镜第 3 版的 `s02` 两次使用 `@char_lin`，只占一个图片槽。改主图后原候选过期。重编仍定位同一镜头，指纹改变，画布保留已有视频并提示过期。

## 4. 数据

按[数据归属](../09-data-placement.md)在 `hua.db` 中登记下列模块的第 1 版迁移。均使用 STRICT 表、UUIDv7 文本主键 `id`、整数毫秒 `created_at/updated_at`。除特别标明外，业务字段为非空 TEXT，JSON 校验结构，状态用枚举约束。

| 表与迁移模块 | 字段与约束 | 保存范围 |
|---|---|---|
| `chain_runs` / `chains` | `scope_kind, scope_id, chain_key, idempotency_key, request_hash, session_id, input_json, state, usage_json`，`seq INTEGER`。可空 `job_id, outcome_json, error_code`。作用域与幂等键联合唯一，索引状态与更新时间 | 本机运行快照，含发起人、输入版本、包摘要和非图候选 |
| `plans` / `chains` | `run_id` 唯一外键指向运行，`canvas_id, compiler_version, status`。按画布和创建时间索引 | 本机编译结果 |
| `plan_items` / `chains` | `plan_id` 外键、`ordinal INTEGER, identity_key, fingerprint, status, graph_json, report_json`。同计划内顺序和身份分别唯一 | 按顺序重建图，包含阻塞项 |
| `chain_applications` / `chains` | `run_id` 外键、`item_key, state, target_json` 与可空 `receipt_json`。运行与项键联合唯一，整体用保留键 | 本机应用意图与回执 |
| `prompt_packages` / `prompt_packs` v2 | `name, description`，每次编辑递增包版本 | 个人包，备份 |
| `prompt_modules` / `prompt_packs` v2 | `package_id, chain_key, locale, module_key, name, ordinal INTEGER, content, enabled INTEGER, edit_rev INTEGER`。包内未删除的链、语言、模块键组合唯一 | 个人模块，备份 |
| `prompt_selection` / `prompt_packs` v2 | 单行，`package_id` 为空表示内置包，`rev` 随切换递增 | 本机 |
| `style_profiles` / `style_profiles` | `scope_kind, scope_id, profile_json`，每个作用域最多一份有效档案 | 用户风格，备份 |

运行、计划和回执只在本机保存，终态及计划项同事务提交。备份表另有 `deleted_at, rev, origin_device_id`，经 `writeSyncable` 同事务写 `cloud_outbox`，删除写墓碑。内置包随应用发布。首次初始化选择行时，将有效旧覆盖与其余内置模块合成一个生效的个人包，同事务提交。重启保留选择。旧设置页首次保存会复制内置包，重置恢复对应模块的内置值。媒体原件归 MED，运行引用只保存媒体 ID，执行期间由 MED 保活。Session 日志独立存放，不与 SQLite 做跨库事务。业务表和卡片均不得保存密钥、临时签名链接或媒体字节。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/chains/progress` | 登记、进入阶段、完成一项或开始修复 | `runId, seq, stage, completed, total, attempt` | 任务时间线、工作台 |
| `hua/chains/settled` | 成功、失败、取消或中断落库后 | `runId, seq, state, resultKind?, errorCode?` | job、工具卡片、PLY |
| `hua/chains/applied` | 目标写入成功且回执已保存 | `runId, seq, itemKey, targetIds, warnings` | 画布、文档、资产与工作台 |

Host 提交后才发事件，Controller 按作用域转发。序号在运行内单调递增，重复忽略，断线或跳号重读 `get/outcome`。领域事件只通知刷新。模型可见结果通过持久化工具结果或 Session 注入交付，历史卡片仅依赖 `tool/result` 与 `presentationMeta`。

## 6. 给模型的工具

| 工具 | kind | sideEffect | 参数 | 返回 | 卡片 |
|---|---|---|---|---|---|
| `write_script` | job | draft | 标题、创作要求，可附原文 | 剧本正文、文档 ID 与版本 | 打开剧本 |
| `revise_script` | job | draft | 原稿版本、修改要求 | 新版剧本与版本号 | 查看改稿或冲突 |
| `set_style` | job | draft | 描述或剧本，更新时附原档案版本 | 风格档案、ID 与修订号 | 查看风格 |
| `extract_assets` | job | draft | 剧本，可附风格和筛选条件 | 资产候选与原文依据 | 逐项采纳 |
| `write_storyboard` | job | draft | 剧本、标题，可附风格和要求 | 分镜正文、文档 ID、版本与镜号 | 打开分镜 |
| `revise_storyboard` | job | draft | 剧本、原分镜版本、修改要求 | 新版分镜、版本号与镜号 | 查看改稿或冲突 |
| `compile_shots` | instant | draft | 分镜、镜号、视频模型与参数 | 计划 ID、逐镜报告、节点映射与跳过项 | 定位节点或阻塞项 |
| `watch_video` | job | read | 授权媒体 ID、毫秒区间，可附对照文本 | 观察、差异与未知项 | 查看时间位置 |
| `review_shots` | job | read | 分镜、镜号、计划或看片运行 ID | 逐镜偏差、依据与建议 | 查看审阅报告 |

提示词包及模块操作见[助手工具清单](AGT-TOOLS.md)。助手写入前显示差异并取得单次确认，重新检查绑定和版本。协议不接受编辑。

[创作工具](../../packages/agent/tool-chains/README.md)从会话和调用 ID 派生幂等键。模型任务使用会话模型，按实际用量记账，缺价时记录 token 并省略金额。停止调用会取消尚未完成的任务。`compile_shots` 在本地编译，整图无阻塞时直接插入画布，不启动视频生成。

工具直接返回运行 ID、状态、结果和诊断。剧本、分镜和风格校验版本后保存，写入成功时附回执。版本冲突或计划有阻塞时返回 `not_applied`，保留手改和候选。资产由用户在卡片中逐项采纳，助手通过 `asset_list` 核对实际引用键。

工具卡片通过 `chains.watch` 和 `chains.apply` 读取与采纳候选。Host 按运行 ID 核对发起会话和原画布所属项目或独立画布。切图后仍写入原作用域，其他会话选中同图不能取得该卡片的权限。面板入口继续核对主会话绑定。

## 7. 给人的 UI

PLY 阶段面板和对话卡片调用同一运行。空状态按所选链提示补剧本、选媒体或配模型。运行中显示阶段、已完成项和取消按钮，预览不可应用。完成后先查看差异、引用、费用和阻塞原因。报告只提供定位。提示词设置按语言和链列出可编辑模块，可停用或恢复默认值。

```text
分镜第 3 版 · 编译镜头       已完成 3/3
s01  可插入    首帧 → 视频
s02  缺少主图  @char_lin      [打开资产]
s03  可插入    时长 7 秒 → 8 秒
[查看报告]  [重新估价]  [插入画布（不可用）]
```

## 8. 失败与恢复

运行从 `queued` 进入 `running`，结束于 `succeeded / failed / cancelled / interrupted`。成功指已交付可审阅的结果，包括可解释的阻塞报告。应用状态独立于运行状态。终态只提交一次，取消与完成竞争以先提交者为准。

| 错误码（统一前缀 `HUA_CHAIN_`） | 处理与用户操作 |
|---|---|
| `INVALID_INPUT`、`FORBIDDEN`、`KEY_CONFLICT` | 拒绝派发，提示校正输入、检查归属或为新请求换键。不得泄露其他作用域内容 |
| `PACK_INVALID`、`MODEL_UNAVAILABLE`、`MEDIA_UNAVAILABLE`、`ESTIMATE_UNAVAILABLE` | 定位缺失的模块、能力、媒体或价格/上限。`ESTIMATE_UNAVAILABLE` 与 `MODEL_UNAVAILABLE` 携带 `details.model`（`provider/model`）供设置界面引导填写价格。看片缺少必要模态时停止，不能从脚本臆测画面 |
| `APPROVAL_REQUIRED`、`BUDGET_EXCEEDED` | 展示已用与剩余预算，重新确认后以新请求运行 |
| `OUTPUT_INVALID`、`PLAN_BLOCKED` | 修复耗尽则运行失败，保留定位和次数。有效图含阻塞项则仅拒绝应用，列出镜号和引用 |
| `STALE_INPUT`、`WRITE_CONFLICT` | 展示候选所用版本和当前版本，保留人工修改。资产按所选项核对目标，已确认项不重复写入 |
| `INTERRUPTED`、`OUTCOME_UNKNOWN` | 区分确定中断和远端用量或目标写入未确认，提供核对入口，禁止自动重放 |

取消向流和待执行分段传递中止信号，丢弃迟到的草稿，释放运行媒体引用。关闭窗口不取消 Host job。Host 重启后恢复已提交结果，将失去执行者的非终态运行标为中断，未知用量单列。不得自动重发可能计费的请求。

应用前以唯一键登记 `pending`，并发请求不得重复写目标。成功后保存 `applied` 回执。若目标明确拒绝且未写入，记录失败原因。若在目标提交后、保存回执前崩溃，按已记录的目标 ID、版本或计划身份核对。只有能唯一证明已写入时才补回执，否则标为未知并请用户核对，尤其不能重放 DOC 新建。重试应用不重跑模型。

## 9. 性能预算

M3 验收在同一台开发机上预热后测 30 次并记录机型与 p95。100 镜、500 个资产、每镜 10 个引用，已加载快照的纯编译目标 ≤200 ms。1 万次历史运行下按 ID 取状态目标 ≤50 ms。模型推理、媒体解码和网络单独计时。看片按配置分段限并发，取消后不再派发新段。

## 10. 测试计划

| 层次 | 验收场景 |
|---|---|
| 单元 | 迁移 mina 编译器测试，覆盖率目标 ≥90%。覆盖引用优先级、槽位去重与超限、两种语言、时长回退、首帧与接续环。相同输入重复编译比较图及报告。提示词包验证双语覆盖、模块顺序、覆盖与重置 |
| 契约 | fake 与真实服务共跑七条链的输入输出、作用域越权、同键并发、异参冲突、审批拒绝、取消和终态查询。验证迁移重放、唯一约束、墓碑与 outbox |
| 录制回放与快照 | 每链固定输入和模型录制，离线重放正常、修复成功和耗尽路径。断言 Session 可重建实际请求、工具摘要与历史卡片。看片验证乱序完成、缺模态和未知项 |
| 集成 | DOC 上游变版与并发保存、AST 改主图与逐项确认、GEN 能力变化、CNV 重投保留人工编辑。阻塞图零写入，合法图重复应用不增节点、不启动任务 |
| 重启 | 在派发后、流中、计划提交后和目标写入后分别中断。验证无自动扣费重试、回执去重、未知状态可见、事件漏收可恢复 |
| 端到端 | mock 模型跑一句话到三镜计划，人在审阅点改剧本后下游提示过期，重编后插入。由 FLW、TSK 和 CMP 接续出片，再看片、审阅。比较 UI 和工具的版本、图与回执 |

## 11. 拆分与估时

下表共 26 项，合计 22 人日，含各项聚焦测试。外部依赖按服务能力列出。共享类型和服务定义先合入，消费者可先对 fake 开发。

| 子任务 | 交付与验收 | 人日 | 依赖 |
|---|---|---:|---|
| CHN-1a | 七链目录、请求与结果定义、fake、契约测试 | 1 | AST、DOC、CNV 定义 |
| CHN-1b | 运行、计划和回执迁移，幂等占位与查询 | 1 | CHN-1a、DB、B0 计划类型 |
| CHN-1c | job 桥、进度订阅、取消与重启对账 | 1 | CHN-1b |
| CHN-2a | 提示词包双语构建、模块索引与校验 | 0.5 | CHN-1a、mina 提示词包入口 |
| CHN-2b | 用户模块迁移、覆盖与重置、三层组装 | 1 | CHN-2a、DB |
| CHN-2c | 风格档案定义、迁移与修订检查 | 0.5 | CHN-1a、DB |
| CHN-3a | 文档、资产、风格快照与 Session 请求回放 | 1 | CHN-2b、CHN-2c、AST、DOC |
| CHN-3b | 流式兼容层、估价、审批与用量累计 | 1 | CHN-1c、CHN-3a、B6 审批、LLM |
| CHN-3c | 共享解析与有限修复、失败分类、取消测试 | 0.5 | CHN-3b |
| CHN-3d | 应用回执、版本复核与崩溃恢复 | 1 | CHN-1b、CHN-3a |
| CHN-4a | 编译器移植一，镜头解析、稳定引用与绑定 | 1 | B0 引用语法、AST、MED |
| CHN-4b | 编译器移植二，槽位、模型能力、回退和语言渲染 | 1 | CHN-4a、GEN |
| CHN-4c | 编译器移植三，身份、依赖图、指纹、报告与回归用例 | 1 | CHN-4b、B0 计划类型 |
| CHN-5a | screenplay 提示词、剧本生成与 DOC 版本回放 | 0.5 | CHN-3c、CHN-3d |
| CHN-5b | style 提示词、档案提炼和冲突回放 | 0.5 | CHN-3c、CHN-3d、CHN-2c |
| CHN-5c | assets_extract 提示词、差异预览、AST 确认回放 | 1 | CHN-3c、CHN-3d、AST |
| CHN-5d | storyboard 提示词、镜号与依据校验、DOC 回放 | 1 | CHN-3c、CHN-3d、DOC |
| CHN-5e | shots_compile 逐镜生成、编译和报告回放 | 1 | CHN-5d、CHN-4c |
| CHN-5f | 计划插入、过期检查、人工修改保护 | 1 | CHN-5e、B4 的 insertPlan |
| CHN-5g | watch 媒体分段、能力预检与有序回放 | 1 | CHN-3c、MED、多模态模型 |
| CHN-5h | review 依据对照、逐镜诊断与回放 | 0.5 | CHN-3c、CHN-5e、CHN-5g |
| CHN-6a | B6 工具、审批接入与模型结果快照 | 1 | CHN-3c、CHN-3d、agent-kit |
| CHN-6b | Remote 适配、订阅与权限测试 | 0.5 | CHN-1c、CHN-3d |
| CHN-6c | B5 卡片与 PLY 审阅、确认和定位 | 1 | CHN-6a、CHN-6b、PLY 阶段面板 |
| CHN-6d | 提示词模块编辑、停用、重置与冲突提示 | 0.5 | CHN-2b、CHN-6b、设置页 |
| CHN-7 | 七链联调与一句话成片演示回放 | 1 | CHN-5a 至 CHN-5h、CHN-6c、FLW、TSK、CMP |

## 12. 未决问题

- B0 与 B4 在共享接口 PR 中确定 `PlanGraph`、引用语法和插入回执的最终字段。CHN 需要逐项身份、输入指纹和跳过原因，以验证重编结果。
- M4 的高级提示词保护和云端执行范围随 D5 确定。本地内置包和个人包可离线使用，不依赖云端目录。
