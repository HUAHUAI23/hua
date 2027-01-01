# 模块规格：PLY 文字创作（原剧本工作台）

- 负责人：E1-codex-6.2-sol（[SPEC-PLY #288](https://github.com/HUAHUAI23/hua/issues/288) 规格），B7 负责引擎，B5 负责界面，B6 负责工具
- 评审人：E7-slot、B0（方向审批）
- 状态：评审中
- 里程碑：M3 专业能力
- 相关：[总体计划 §2–4](../00-master-plan.md)、[架构 §3–6、§8](../01-architecture.md)、[模块清单 PLY](../02-module-breakdown.md)、[M3 预览](../07-backlog.md)、[B7 §5.3](../engineering/B7-domain-chains.md)、[DOC](DOC.md)

## 0. 产品方向（2026-12-30，与下文冲突时以本节为准）

- 文字创作由 Host 单独管理，所有作品共用一个方法库、一项默认选择和一个文档域。Host 保留 `WRITING_SCOPE`，不登记工作区，不占用用户文件夹，不迁移旧数据。画布、角色和资产继续按工作区管理。
- 每个作品独占 `writing-<scriptId>` 会话。打开作品或准备写作时由 Host 核验作品状态，在 `HUA_HOME/writing/<scriptId>` 中打开或恢复会话。保留底座与 hua 工具，外部文件访问沿用底座权限。普通对话也可创建、查询作品，创建卡片按作品 ID 打开。
- 普通对话用 `playbook_create` 从本工作区的文本或剧本文档创建作品时，须指定当前版本。Host 在同一事务中将该版全文复制为文字创作域内的原文第 1 版并创建作品，按会话与工具调用 ID 去重。两份文档独立编辑。文字创作域内的原文仍直接引用。拒绝其他工作区、分镜和过期版本。
- 普通对话可凭作品工具返回的原文或稿件 ID 调用文档工具，读取正文、查询历史、检查依据、保存或恢复版本。普通对话的文档列表和新建文档仍按工作区定位。
- 归档或删除作品时停止并归档对应会话，恢复作品时解除归档。底座保留会话日志，删除记录阻止再次打开。启动时按作品记录核对归档状态，写作会话不进入最近会话和会话搜索。

产品负责人决定：「剧本工作台」改名为「文字创作」，是通用的文本创作工具。思路和方法包与 mina 的剧本工作台一致。包名、工具名、数据表和错误码保持不变。

- **通用：** 界面称「作品」，不预设写的是剧本。阶段的数量、名称和是否分集都由方法决定。不分集的方法不显示集数与分集选择。
- **方法包：** 由阶段、步骤和模块组成，三者都可编辑。阶段说明目标和成果，步骤决定顺序、参考、成果与确认方式，模块是可被多个步骤使用的写作指导，分固定使用与按需使用。
- **默认方法：** 移植 mina 当前默认包，梗概、大纲、分集细纲、分集正文共 23 步，含 M01–M41 全部模块。用户默认能看到全部内容，也可以直接修改，或从空白开始。
- **方法库交互：** 按 mina 的卡片列表与整页编辑器，与画布提示词包共用组件（#845）。内置内容可见、可直接修改：保存时自动存为「我的版本」并生效，原文保留，可恢复默认，更新 hua 不覆盖用户版本。
- **独立步骤：** 每步独立成稿，末步是阶段成果。发送本步目标、所选参考、初始材料和作者要求，不隐式带入历史对话。依据 mina 的 `docs/design/script-step-isolation/README.md`。
- **平台规则：** 每步另附系统规则、输出规则、工作语言和本步范围，中英文方法各一份，由 `@hua/chains/types` 的 `writingRules` 提供，运行与预览共用。规则按字段名引用实际发送的数据：作品标题与总集数、注明阶段和集号的参考、当前稿、作者改过的段落和以往要求。规则属于应用，不写入方法快照，已有作品下次写作即使用新规则。格式版本 1 的方法仍跟随提示词包。
- **再次写作：** 位置已有采纳稿时发送当前稿并要求原地修改。作者改动取自手改检查点，只列仍在当前稿中的段落。以往要求取自形成当前稿的已采纳运行，不含已放弃的候选。从历史稿继续时沿所选来源取，选择重做时不发送旧稿。当前稿由写入目标锁定版本，不计入上游依据。
- **与 mina 的差别：** mina 为此单独实现了一套 Agent。hua 只有一个助手，每部作品的写作在自己的会话中进行，每项动作都是助手工具。
- **边界：** 只负责文字。分集资产、分镜和成片从画布与助手进入，不放在这里；定稿通过「交给助手制作」带进会话。制片工作台不在第一个正式版本中。

任务：#840 改名与通用化，#841 方法包结构，#846 默认方法，#842 方法库，#847 与 #848 方法编辑，#800 工作区，#839 作品管理，#843 选区改写与修改记录。

## 1. 职责与边界

作者选一份原文和一种写作方法，逐步生成、比较、修改并采纳各集稿件。编剧 Agent 可以代为操作。每次打开工作台都能回答三个问题：当前写到哪一步，这一稿用了哪些版本，哪些后续稿件受改动影响。

| 模块 | 拥有的数据和动作 |
|---|---|
| PLY | 方法快照、作品与分集、阶段和步骤顺序、承接窗口、待审状态、采纳检查点、跨阶段依据追溯 |
| DOC | 原文、剧本、分镜的正文和版本历史，编辑、恢复、并发保存和直接依据检查。工作台只持有版本引用 |
| CHN | 单次链的估价、模型请求、解析与修复、取消、候选和应用回执。Host 经 `ctx.llm` 执行生成，无 Agent Loop 嵌套 |
| 导演与下游服务 | 取已采纳的剧本版本做风格、资产、分镜、审阅、镜头编译。交接不自动插入画布、出图、出视频或合成。助手按[制作工作区](../../packages/agent/agent-kit/README.md)保存分镜与拆分定稿 |

移植依据为 mina 的 [screenwriting 类型入口](../../../reference/mina/packages/contracts/src/modules/screenwriting/index.ts) 中的方法、分集、运行和检查点类型，以及[工作台入口](../../../reference/mina/apps/web/src/routes/script.$scriptId.tsx)。沿用按能力编排、按集承接与人工检查点。作品、方法和文档共用工作区的 project 作用域，无账号前置条件。方法市场、云端分发和多人协作不在本期范围。

## 2. 包与角色

| 包（相对 hua/packages） | 角色 | ctx 键 |
|---|---|---|
| `content/playbooks`（`@hua/playbooks`） | L2 定义、fake、Host provider、PlaybooksController。provider 消费 DOC、CHN 的定义及数据库服务 | `ctx.playbooks` |
| `agent/tool-playbooks`（`@hua/tool-playbooks`） | L3 编剧工具、结果摘要与卡片元数据 | `ctx.tools` 调用 `ctx.playbooks` |
| `client/ui-playbooks`（`@hua/ui-playbooks`） | L3 工作台主面板、方法编辑与检查点操作 | `ctx.layout`、`ctx.remote` |

工具和 UI 只依赖服务定义。Controller 适配查询、命令和事件订阅。Host 固定文字创作域，从会话或窗口上下文取得发起人和审批记录，对每次访问的作品、方法、文档与运行校验归属。客户端不能指定作者或声称已审批。

## 3. 服务接口

以下为拟议的 Host 接口。ID 使用各自的品牌类型。沿用 DOC 的 `DocumentScope`、`BasisRef = { documentId, version }`，版本从 1 起。列表按更新时间和 ID 降序分页。作品的 `revision` 是编排状态的并发版本。

```ts
type Position = { stageId: StageId, stepId: StepId, episode: number | null }
type Edit = { scriptId: ScriptId, expectedRevision: number }
type Step = Edit & Position
interface Playbooks {
  methods(scope: DocumentScope, page?: Page): PageOf<MethodSummary>
  method(id: MethodId): MethodSnapshot
  publish(scope: DocumentScope, definition: MethodDefinition): MethodSnapshot
  create(scope: DocumentScope, input: { title: string, methodId: MethodId,
    source: BasisRef }): ScriptView
  createFromText(scope: DocumentScope, input: CreateFromTextInput, author: 'person' | 'agent'): ScriptView
  update(edit: Edit, change: ScriptChange): ScriptView
  remove(edit: Edit): void
  list(scope: DocumentScope, page?: Page): PageOf<ScriptSummary>
  read(id: ScriptId, focus?: Position): ScriptView
  estimate(step: Step): Quote
  run(step: Step, quoteId: QuoteId, requestId: RequestId): RunView
  cancel(runId: RunId): RunView
  reconcile(runId: RunId): RunView
  watchWriting(id: ScriptId, signal: AbortSignal): AsyncIterable<WritingFrame>
  decide(edit: Edit, runId: RunId, action: 'adopt' | 'reject'): ScriptView
  amend(step: Step, draft: BasisRef): ScriptView
  handoff(id: ScriptId, episode: number | null): ScriptHandoff
}
```

| 方法 | 前置条件与返回 | 重复与费用 |
|---|---|---|
| `methods / method`、`list / read` | 可访问的作用域或 ID。摘要含标题、ID 和进度。详情含方法快照或作品修订、阶段、分集、所选步骤的检查点历史、当前运行、依据差异和可执行操作 | 只读、免费 |
| `publish` | 校验方法结构及引用后发布不可变快照。编辑内置或已有方法产生新 ID，旧作品继续使用原快照 | 相同内置定义复用快照，个人方法新建，免费 |
| `create` | 同域方法、当前原文版本（text 或 script）、非空标题。返回修订 1 的作品，集目录为空 | 相同内置定义复用快照，个人方法新建，免费，响应丢失先查列表 |
| `estimate` | 步骤就绪。解析实际输入和目标版本，返回报价 ID、请求摘要、费用上限和待发送的材料 | 相同输入同估算，不调用模型 |
| `run` | 复核报价、审批、版本和位置，登记后启动单步，返回 PLY 运行 ID、状态和可用的 CHN 运行与 job ID | 同作品同请求 ID 同参先返回原记录，异参冲突。只有新运行可能计费 |
| `cancel` | 转交 CHN 停止请求，返回当前状态。终态保留 | 幂等，无新增调用，已有用量仍计入 |
| `reconcile` | 从 CHN 持久记录核对本作品运行与应用结果，返回已确认的状态或仍未确定的原因 | 幂等、免费，不派发任务 |
| `history` | 已授权作品的修订和创作历史，按位置返回文档 ID、检查点 ID、版本与操作，各组新版在前。正文按需从 DOC 读取 | 只读、免费 |
| `decide` | 仅处理本作品当前待审候选。采纳后返回含新检查点的视图，拒绝保留先前采纳记录 | 同运行同决定返回已处理状态，反向决定冲突。免费 |
| `amend` | 将该位置已绑定稿件的当前 DOC 版本确认为修订稿，核对依据仍有效，追加检查点 | 同一有效检查点不重复追加，免费 |
| `handoff` | 取方法声明的最终交付步骤在指定集或全剧的有效采纳版本。缺稿或过期时列出阻塞位置 | 只读、免费，后续链另行审批 |

### 3.1 方法与推进

方法保存名称、语言、格式版本、有序阶段和交付位置。阶段含稳定 ID、标题、步骤序列和可选的 `episodic`。步骤含稳定 ID、标题、写作指令、输入选择 `context` 和产物范围（全剧或逐集）。M3 每次写作产出一份 `script`，提交人工检查点。标题和预设名称只用于展示。作者可增删、调序；发布时拒绝空序列、重复 ID、悬空引用、指向后续步骤的依赖和不存在的交付位置。

- `create`、`createFromText` 均不接收集目录。首个分集阶段前的步骤全部采用且有效后，`read` 在前一阶段的末步返回 `suggestedEpisodeCount`。首阶段就分集时，初始焦点使用首步与空集号，仅用于定位。`update` 的 `setEpisodeCount` 同时建立集目录、永久集键和可写位置。作品修订变化或有未结束的运行时不能提交，减少总集数须确认移除末尾各集。
- 全剧步骤的集号为 `null`。分集阶段用 `batchSize`（1–20）划出连续区间，末批截到总集数。首批从第 1 步开始，后续从 `resumeStep` 开始。此前的全剧准备步骤只执行一次，其后逐集写作。按集号、步骤顺序定位下一处尚未采纳的稿件。批次是进度单位，每次启动只授权一个位置。
- `follows` 指向较早的分集阶段。该阶段第 N 集交付后，本阶段第 N 集即可开始。输入可选原文、前序全剧稿、同集前序稿和同阶段前 `continuity` 集的已采纳交付稿（0–5 集，首集为空）。按实际存在的集号取连续窗口，缺少必需采纳稿时显示等待项，禁止跳过空缺或用未审稿补齐。
- 步骤按序开放，前一步采纳后才可继续。阶段默认等待前一阶段完成，配置 `follows` 时按同集就绪条件开放。阶段完成要求所有应执行位置都有有效检查点。每个位置首次采纳时绑定独立 DOC 文档，重写沿用该文档。允许显式重写已完成位置。重写期间保留原稿，拒绝候选不会推动进度。

### 3.2 生成、采纳与追溯

1. Host 从 DOC 读取指定版本，将方法指令、实际读取的版本列表、目标（新建标题或文档 ID 与 `expectedVersion`）、语言及作用域映射到 CHN 的 `screenplay` 请求。创建时的原文版本留作起点，每次估价显示并锁定所选原文的当前版本。已有稿存在未确认编辑时先处理编辑。调用 `chains.estimate`，审批只覆盖该快照和费用上限。
2. 同作品至多一个活动运行。核对 `expectedRevision` 后持久化请求 ID、输入摘要和目标，使用稳定的幂等键调用 `chains.run`。由 `get / outcome` 对账。流式文本只作预览，只有成功且可应用的完整候选进入待审。PLY 不复制提示词包，也不另起模型重试。
3. 采纳时再次核对输入、目标和活动运行。通过 `chains.apply` 一次性应用候选，由 CHN 调 DOC 的 `create / save` 写入正文和实际读取的上游 `basisRefs`。PLY 根据回执记录版本和父检查点，释放活动运行。拒绝不写 DOC。手改或恢复历史稿经 DOC 的 `save / restoreVersion` 追加版本，再用 `amend` 采纳，旧版本和旧依据保留。
4. 读取时比较采纳版本与 DOC 当前版本。对每个检查点按记录的输入位置和版本追至阶段边界，再逐层检查上游。DOC 的 `staleness` 只判断当前版的直接依据，历史稿用 `read(id, { version })` 的元数据。按文档与版本去重，发现循环或缺失即阻止交接。工作稿不替代采用稿。上游采用新版后标出受影响路径，保留完成数。重跑按当前位置重新读取原文、所选资料和最新采用版本，确认前保留原稿。用 `referenceKey` 绑定预览，有未采用的上游工作稿时先采用或明确沿用采用稿。选择保持不变时，`amend` 核对 `keepChanges` 后追加同版检查点，记录已确认的变化摘要。再次变化时恢复提示。删集后，引用该集的旧稿过期，变化项标记 `deletedEpisode: true` 且位置为 `null`。按新集目录重新估价、写作和采纳后即可交接。

例如第 2 集剧本 v3 使用第 2 集大纲 v1 和第 1 集剧本 v2。作者把大纲改为 v2 后，第 2 集显示“大纲 v1 → v2”。若第 3 集承接了第 2 集，也显示过期；第 1 集仍能交接。重做第 2 集并采纳 v4 后，第 3 集仍需基于 v4 重做。

### 3.3 作品人物

人物卡、字段出处、待确认差异、步骤选择和整理状态随 `scripts.characters_json` 备份。编辑走 `update`，按作品修订串行提交。合并保留原名作别名，合并双方的文字和步骤选择。分集选择使用永久集键。每步从当前设定复制所选人物，和创作备注一起参与估价、请求摘要与会话事件 `hua/chain-request`。交接返回有效稿件版本和当前人物文字副本，不写画布。

采用或确认手改后，本机免费读取中英文人物表，要求有明确的姓名栏或「阿海：目标：等船」这样的条目。没有人物表时，Host 准备作品对话模型，按写作规则核对会话预算、预留和记账，不受直接生成设置限制。模型只返回候选，引文须来自该版本并点明本人。已填或作者清空的字段有出入时保留原值，记录原句、版本和建议。

连写期间同一作品只保留最新采用稿的待整理任务。派发前和结算时核对任务 ID 和检查点，过期结果不写入。重启后未派发的任务可继续，已标记派发的任务按原键查链回执。没有回执或调用结果未知时禁止再次派发。链在取得 job ID 前中断可重试。

整理失败不影响采用。通过 `ScriptView.characterSync` 或 `playbook_read` 的 `characters.sync` 查看状态和原因。仅 `failed` 可按检查点和当前作品修订重试，沿用该检查点已删除的姓名和别名。登记前核对助手所在的写作会话与目标作品，后台沿用发起人及工具调用 ID。

## 4. 数据

按[数据归属 §5.1 剧本工作台](../09-data-placement.md)存入 `$HUA_HOME/hua.db`。模块 `playbooks` 从迁移 1 起建 STRICT 表。公共字段为小写 UUIDv7 文本主键 `id` 和毫秒整数 `created_at, updated_at`。下表 ID、枚举、JSON、摘要和名称均为 TEXT，序号、版本、修订均为 INTEGER。JSON 校验格式版本、结构及引用。除标注可空项外均必填。

| 表 | 业务字段与约束 | 云空间备份 |
|---|---|---|
| `script_methods` | `scope_kind, scope_id, name, definition_json, fingerprint`，按作用域、更新时间和 ID 索引。内置方法按定义摘要复用快照，语言或内容不同的同名方法分别保存 | 是 |
| `scripts` | `scope_kind, scope_id, title, method_id, source_document_id, source_version, episodes_json, revision, archived, excerpt, episode_keys?, create_request?, create_hash?`。方法外键，集目录保存集号与标题。按作用域、更新时间和 ID 索引 | 是 |
| `script_checkpoints` | `script_id, stage_id, step_id, episode_no, seq, parent_id?, document_id, version, inputs_json, author`。作品和同位置父记录外键。分集使用不复用的永久集键，全剧落库为 0。位置四元组加正序号唯一，最大序号为当前采纳稿。按文档 ID、版本索引 | 是 |
| `script_runs` | `script_id, request_id, request_hash, position_json, inputs_json, target_json, author_request?, state, chain_run_id?, checkpoint_id?, error_code?`。`position_json` 保留运行时的集号和永久集键，删集后按永久集键查询和续写。作品外键，作品与请求 ID 唯一，链运行 ID 非空时唯一。按作品建活动状态部分唯一索引 | 否 |
| `script_auto_writes` | `script_id, request_id, request_hash, stage_id, from_episode, to_episode, state, position_json, completed_steps, total_steps, progress_keys_json, written_keys_json, origin_json, current_run_id?, pause_reason?, missing_json?, error_code?, chain_error_code?`。按作品建 `running / paused` 部分唯一索引，按永久集键保存连写步骤和已采用集并在重启对账后停在未完成步骤 | 否 |

检查点的 `inputs_json` 保存直接依据、来源位置及采纳序号，原文只记版本引用。备份表均加 `deleted_at`（可空毫秒）、`rev`（整数）、`origin_device_id`（文本），用 `huaDb.transaction` 内的 `writeSyncable` 同步写 `cloud_outbox`。业务修订与备份修订独立。活动运行的变化仅写本机表，作品修订随采纳事务递增。检查点、作品修订与运行回执同事务提交。备份恢复从方法、作品、检查点和 DOC 版本重建进度，不依赖本机运行 ID。`author_request` 只存本机，恢复的作品和升级前的运行没有以往要求。

DOC 独占稿件正文及全部版本，CHN 持有候选和用量，Session 保存工具调用、结果和模型可见材料。无新增媒体、独立稿件文件、钥匙串条目或云端业务表。Session 和外部模型调用都不纳入数据库事务。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/playbooks/changed` | 发布方法、创建作品、采纳或修订事务提交后 | `scope, methodId, scriptId?, revision?, position?` | 方法库、作品列表、工作台、事实摘要 |
| `hua/playbooks/run` | 运行登记、状态转换落库后 | `scriptId, runId, position, state, chainRunId?, errorCode?` | 当前阶段、进度卡片 |
| `hua/playbooks/checkpoint` | 新检查点提交后，每个成功决定一次 | `scriptId, revision, position, seq, documentId, version` | 依据提示、导演交接入口 |

Host 监听 CHN 终态通知后按运行 ID 回查，重复通知不得重复推进。Controller 按作用域转发失效通知，不推正文。UI 先订阅再查询，重连、回到前台和 DOC 保存后重新读取。运行事件以回查为准，旧响应不能覆盖新选择。DOC 无需为 PLY 新增事件。事实只在有变化时经 `huaFacts` 记录并注入，领域通知不能直接拼入模型请求。

## 6. 给模型的工具

| 工具 | kind | sideEffect | 参数 | 返回 | 卡片 |
|---|---|---|---|---|---|
| `playbook_read` | instant | read | 方法或作品列表、ID、可选位置及分页 | 摘要、修订、可执行位置、阻塞依据、人物及差异 | 打开方法或定位到集 |
| `playbook_publish` | instant | draft | 方法定义 | 新方法 ID、阶段摘要 | 方法预览 |
| `playbook_create` | instant | draft | 标题、方法、原文版本、集目录 | 作品 ID、修订 | 打开工作台 |
| `playbook_run` | job | spend | 作品、预期修订、位置、请求 ID | 运行与 job ID、状态 | 估价、审批、进度、取消 |
| `playbook_cancel` | instant | draft | 运行 ID | 当前状态 | 停止结果 |
| `playbook_reconcile` | instant | draft | 运行 ID | 核对结果和剩余疑点 | 查看回执 |
| `playbook_decide` | instant | draft | 作品、预期修订、运行 ID、采纳或拒绝 | 决定、修订、采纳版本（如有） | 差异与检查点 |
| `playbook_amend` | instant | draft | 位置、作品、预期修订、稿件版本 | 检查点与修订 | 查看改稿 |
| `playbook_character_add/edit/merge/delete/select/retry` | instant | draft | 作品修订、人物字段或 ID、步骤或失败的检查点 | 新修订 | 人物设定 |
| `playbook_handoff` | instant | read | 作品、集号或全剧 | 确切的 DOC 版本和人物副本或失效路径 | 打开交付稿 |

B6 工具和面板调用同一服务。工具估价调用 `estimate`，经 `tools/pre-execute` 与 `huaPolicy` 绑定授权。面板展示同一报价并由用户确认。采纳、拒绝、确认改稿都需要作者明确指示，付费许可不代表采纳。Agent 经 DOC 工具读写正文，经 CHN 查询候选；工作台候选的应用统一从 PLY 发起，避免绕过检查点。

模型默认只看当前步骤、集号、版本、短诊断和下一步动作，单次摘要目标 200 tokens 以内。按需分页读取长材料，固定描述不附动态作品列表。卡片从持久化的 `tool/result` 与 `presentationMeta` 还原当时状态。CHN 在调用前将实际指令、输入原文、承接稿与修复消息记录进绑定的 Session，记录失败即停止。回放不查询最新稿替换历史输入。

## 7. 给人的 UI

新建作品支持粘贴，文字创作域有可选文本或剧本时才显示「从文字创作中选取」。已采用稿件的「依据」页可打开相应稿件。对话链接按文档 ID 匹配作品原文、资料或仍存在的步骤及集数。指定作品时只在该作品中定位。编辑与版本处理见 [DOC §5](DOC.md#5-事件工具与界面)。

作品顶栏的「故事资料」在同一窗口编辑当前原文、附加资料和创作备注，查看前序步骤的已采用稿件与作品的方法快照。原文读取 DOC 最新版并按读取版本保存，`ScriptView.previousDrafts` 按方法顺序列出前序步骤和前集各阶段交付步骤的最后一个检查点，按其文档和版本只读展示。整集状态不影响列表，尚未采用的交付步骤不列出。附加资料按文档 ID 区分，按步骤和集勾选。改名和移除校验打开资料时的作品修订，替换正文还校验文档版本。创作备注自动保存，遇到并发修改保留双方文本供作者选择。写作中或等待确认时只读，未保存时关闭需确认。

由[创作 UI](../engineering/B5-creation-ui.md) 的主面板切换入口打开作品列表、方法库或上次离开的作品。进入文字创作无须工作区或画布。打开作品时只保留该作品的会话引用，切换前撤下旧输入框。插话、停止、接着写、连写预算和结果投递按作品会话处理，冷启动核对运行和所属会话后去重投递。

```text
← 雨夜    [全剧构思] [分集大纲] [剧本]  1/3    第 2 集 ▾    资料与设定
✓ 初稿 ── ● 润色 等你确认
┌─ 会话 ─────────────────────┬─ 稿件 ───────────────────────┐
│ 助手与作者的对话            │ 润色  候选稿  正文 版本 依据  │
│                             │ 场 1 车站                     │
│ 「润色」写好了，等你确认    │ ……                            │
│ [想怎么改？]    重写  采用  │                    放大  收起 │
└─────────────────────────────┴───────────────────────────────┘
第 2 / 2 步 · 满意就继续                        [确认，完成「剧本」]
```

- 空列表引导填写故事或选择原文与方法。方法编辑器可复制、增删或拖动阶段，设置步骤输入、交付位置、批次与承接范围，保存前定位无效引用。新快照用于新作品。
- 阶段导航区分当前、可进入、未解锁和需重做，步骤条显示当前阶段的进度。阶段数量和名称来自方法，不分集的方法不显示分集选择。窄窗中会话移到稿件下方，放大稿件后仍可聊天。
- 底部只有一个主操作：开始写作、确认并继续或进入下一阶段。点击即开始，不显示费用。下一集缺前置稿时，确认后先转到要补的位置。待审时可比较、带着要求重写、采用，或放弃候选稿并保留原稿。稿件可直接编辑，保存后须采用才用于后续步骤。失败原因和处理按钮显示在主操作上方，稿件放大、收起或窄窗时都可见。
- 底栏始终显示「创作历史」，首次采用前说明记录出现的时机。目录按阶段、分集、步骤分组，可搜名称、集号和版本，每页显示 40 条，选中后才读取对应版本的正文，支持复制和下载。单版本步骤合为一个可选条目，多版本步骤按版本列出。继续和重做在预览与确认前都检查当前稿件和所选文档的本机草稿，未保存时只允许阅读、复制和下载。回退以所选记录的位置预览受影响的步骤，确认后按服务返回的焦点导航，不自动写作。
- 选中正文后，主聊天框上方显示引用开头、字数、移除按钮和「润色、扩写、精简、换个说法」，空间不足时快捷操作换行。原文仍可复制和编辑。点击聊天框、切换窗口、流式正文追加时保留引用，重选可更换，Esc 或移除后恢复整个步骤。
- 同一输入框提交选段问题或修改要求，助手按意图回答或返回替换正文。主输入框识别的命令不引用选段，其余消息即使以斜杠开头也带上选段。选段与画布节点共用主输入框的引用注册接口，离开时撤销。主输入框保留本次发送方式，快捷操作与「再来一版」使用固定要求，保留草稿。只有选段的修改建议可在原文位置逐处接受或放弃。提问不会重置同一版建议中已做的选择。写作中、已锁定或选区无法映射原文时，引用条说明原因，只允许提问。
- 切换页面或重启后回到原作品、步骤和分集，未保存的修改仍在。
- 分集资产、分镜和成片清单从画布标题栏的「制作」进入。每集的资产和分镜视频是两个画布阶段，各对应一个托管分区，重复进入使用同一分区，可返回文字创作。界面按显示集号从 `ScriptView.episodeKeys` 取永久集键。助手与计划原样使用 `playbook_handoff` 返回的 `episodeId`（作品 ID 和永久集键），删集造成的显示集号变化不改变分区归属。
- 定稿后「交给助手制作」选择已有或新建工作区，默认上次交接该作品的工作区。核对全部所选稿件后在该工作区新会话预填制作要求，由作者发送。稿件过期时不交接并说明原因。作品的「制作画布」列出各工作区的画布，标出当前定稿和旧稿。

## 8. 失败与恢复

运行状态从 `queued → running → awaiting_checkpoint` 进入 `applying → adopted` 或 `rejected`。上述前三态及 `applying` 占用活动名额。确定失败、取消或中断分别记为 `failed / cancelled / interrupted`。结果不明记为 `unknown` 并继续占用名额，核对后才能解除。版次过期是读取时推导的状态，不抹去成功历史。

`PlaybookError` 继承 `HarnessError`，下表代码统一加 `HUA_PLY_`。保留底层安全错误码与定位 ID，界面和工具不暴露路径、提示词、密钥或堆栈。

| 错误码 | 处理与恢复 |
|---|---|
| `NOT_FOUND / INVALID_METHOD / INVALID_POSITION` | 越域与不存在统一返回未找到。定位无效阶段、步骤或集号，修订后重试 |
| `MISSING_INPUT / STALE_INPUT` | 缺稿、上游更新或备份尚未恢复时，显示预期与当前版本。保留候选供查看和拒绝，重新估价后才能重做 |
| `BUSY / REVISION_CONFLICT / REQUEST_CONFLICT` | 并发操作只允许一方提交。返回活动运行或最新修订，重读后决定。DOC 版本冲突保留编辑稿，不强制覆盖 |
| `BUDGET_EXCEEDED / BUDGET_UNAVAILABLE` | 工作台派发前按绑定会话核对同币种已用金额、在途预留与本次上限。剩余额度不足或无法核对时不启动写作，提示调整或检查预算后重试 |
| `APPROVAL_REQUIRED / CHAIN_FAILED` | 写作免生成审批。已设预算但模型缺价，或单次报价与当前请求不符时，不得派发。生成失败显示 CHN 原因和已用额度，人工重试使用新请求 ID |
| `STORAGE_FAILED / OUTCOME_UNKNOWN` | 本地事务失败整体回滚。若外部请求或 DOC 写入可能成功，冻结该运行并提供核对入口，不重复派发或新建稿件 |

关闭窗口不取消 Host job。取消与成功竞争以 CHN 首个持久终态为准，已成功候选可采纳或拒绝。应用前先原子占用 `applying`，此时拒绝取消或改稿。重启和“核对结果”共用 `reconcile`。按链运行 ID 查询结果，缺 ID 时以作用域和幂等键查持久记录。已完成的候选恢复待审，已应用的按唯一回执补记检查点。仅能确认未派发或 CHN 明确中断时记中断。无法证实执行或写入结果时保持未知，提供链记录、费用与 DOC 历史供核对。禁止通过再次调用付费方法探测状态。

## 9. 性能预算

验收目标为本地预热数据库、100 集、每集 5 步、每步 5 个历史检查点，连续测 100 次。首屏作品列表（20 条）和单集阶段摘要的 Host 读取 p95 分别不超过 50 ms、100 ms，采纳回执后的本地事务 p95 不超过 50 ms。列表不读正文，依据按位置批量查询并缓存本次遍历结果。模型耗时和 DOC 全文对比单独计时。

## 10. 测试计划

| 层次 | 验收场景 |
|---|---|
| 单元 | 迁移 mina 引擎用例，覆盖改名与重排、删掉被引用阶段、首批准备、末批不足、承接 0 和 5、同集等待、跨阶段过期传播与无关集不失效 |
| 契约 | fake 和真实 provider 共跑 §3。覆盖作用域隔离、旧修订、同键并发、异参冲突、重复决定、无审批零调用、拒绝后不推进 |
| 集成 | 临时库重放迁移，验证活动唯一性、事务回滚、墓碑及 outbox 范围。DOC 人工改稿与 CHN 同时应用只接受预期版本。恢复历史后追加采纳，旧检查点可查 |
| 重启与取消 | 分别在派发前后、候选落库、DOC 提交后、检查点提交后终止 Host。检查付费次数、稿件数量、回执去重、未知结果冻结、断线重订和仅恢复备份后的交接 |
| 快照 | 无密钥回放工具审批、候选、过期与错误卡片。改动数据库当前稿后仍能重建原模型输入。验证摘要预算、无敏感信息 |
| 端到端与性能 | mock 模型从一句话建三集，UI 采纳首集、Agent 续写，按 §3 示例改第 2 集并重做，交接确切版本给分镜链。覆盖窄窗、键盘、取消、重开和 §9 数据规模 |

## 11. 拆分与估时

先合接口 PR，再接真实服务。每项包含对应测试和文档，估时单位为人日。

| 子任务 | 交付与验收 | 估时 | 依赖 |
|---|---|---|---|
| PLY-1a | 定义、错误、事件、fake 与共用契约用例 | 1 | DOC 定义、CHN 单链定义 |
| PLY-1b | 迁移 1、备份登记、作用域索引和唯一性测试 | 0.5 | PLY-1a、DB |
| PLY-2a | 方法发布、快照校验、作品创建与查询 | 1 | PLY-1b、DOC provider |
| PLY-2b | 移植阶段、步骤、批次、承接及引擎用例 | 1 | PLY-2a |
| PLY-2c | 检查点读写、依据追溯、改稿与交接 | 1 | PLY-2b |
| PLY-3a | 输入冻结、报价与审批、运行去重 | 1 | PLY-2c、CHN screenplay、B6 审批 |
| PLY-3b | 候选确认、DOC 应用回执与冲突处理 | 1 | PLY-3a、CHN apply |
| PLY-3c | 取消、重启对账及崩溃注入测试 | 1 | PLY-3b |
| PLY-4a | Controller、订阅、重连与隔离验证 | 0.5 | PLY-1a、Remote |
| PLY-4b | 读写工具、付费 job、卡片元数据和回放 | 1 | PLY-3c、B6 工具基础 |
| PLY-5a | 主面板、作品列表、方法库与创建流程 | 0.5 | PLY-4a、UI-LAYOUT |
| PLY-5b | 方法编辑、调序、引用校验与发布 | 1 | PLY-5a、PLY-2a |
| PLY-5c | 分集导航、版本对比、编辑与过期路径 | 1 | PLY-5a、PLY-2c、DOC 编辑器 |
| PLY-5d | 审批、进度、采纳、取消和交接入口 | 1 | PLY-5c、PLY-3c、CHN 候选查询 |
| PLY-6 | 三集端到端、备份恢复和性能验收 | 1 | PLY-4b、PLY-5b、PLY-5d、CHN storyboard |

## 12. 未决问题

本规格提请 B0 审批 M3 的单步授权、逐稿确认和交接范围。CHN 的接口名按同期草案列出，尚未作为主线可用接口。PLY-1a 与 CHN 共同固定工作台候选的应用权限和回执，并补齐按作用域和幂等键只读查询运行的约定。PLY-3a 前用契约用例验证同一请求不会重复派发。方法市场和自动连续付费写作留待后续规划。
