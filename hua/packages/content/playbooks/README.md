# @hua/playbooks

Host 管理独立的文字创作域。普通对话和作品会话都能调用工作台工具。每部作品按 ID 打开独立会话，写作、连写和通知都使用该会话。归档和删除作品会停下活动并归档会话。

`ctx.playbooks` 提供 [PLY §3](../../../docs/modules/PLY.md#3-服务接口) 的 Host 单步写作服务。作者发布方法时生成新 ID，内置方法按内容复用快照。作品固定引用创建时的方法快照和原文起点，写作预览按所选材料的当前版本、目标、采纳方式和调用上限生成请求摘要。工作台和助手先等模型能力就绪，再同步复核材料。默认未设预算时，缺价不阻止写作。设置预算后，工作台在消费单次报价时按绑定会话核对同币种已用费用、在途预留和本次上限。超限返回 `HUA_PLY_BUDGET_EXCEEDED`，无法核对时返回 `HUA_PLY_BUDGET_UNAVAILABLE`，两者均不创建运行。助手写作沿用工具调用的预留。位置用阶段 ID、步骤 ID 和集号定位，全文稿使用 `null`。

步骤可用 `model: { provider, model }` 指定提供方与模型 ID。方法快照和导出文件只保存这两个标识，省略时跟随作品。指定模型不在本机目录中时提示并跟随作品。报价摘要绑定实际提供方、模型和选择方式，连接更新后需重新估价。单步选择不修改会话模型。

`previewStep` 和实际写作共用步骤指导，保留引用顺序，排除停用模块。预览无需先指定最终交付位置，列出运行时填入的材料，以及需要判断条件的候选正文。

`exportWork` 按作品绑定的方法和集号导出 TXT 或 Markdown。默认选交付步骤，也可包含其他阶段末步。只读有效检查点对应的文档版本。界面和工具在保存前展示缺稿、待采用候选和过期稿件，全部缺失时不生成空文件。

方法格式 2 在快照中保存共享模块库 `modules`。模块由 `key`、`name`、`body`、`activateWhen`、`isEnabled` 与正整数 `version` 组成。步骤的固定键 `modules` 和按需键 `mayActivate` 不得重复或指向库外。阶段可设整体指导 `instruction`、开场说明 `openingMessage` 与末步成果名 `deliverable`。格式 1 的快照与指纹保持原样，沿用人工确认。

SQLite 方法摘要列表只读取并校验摘要元数据。方法详情与作品查询会校验方法快照摘要、定义和引用；作品查询还会校验持久化分集的连续编号。作品列表按更新时间和 ID 降序续页。新建作品先核对同域当前原文版本，并永久保存该版本起点。只有工作台 provider 持有 CHN 的 `PlaybookChains`。派发和采纳必须使用同一个 PLY 运行 ID。普通 `ctx.chains.apply` 无权采纳工作台候选。拒绝不写文档。采纳以唯一的文档回执建立检查点，手改通过 `amend` 确认已绑定的 DOC 版本。读取时找不到稿件或存储失败分别返回 `HUA_PLY_NOT_FOUND` 或 `HUA_PLY_STORAGE_FAILED`，`details.causeCode` 保留 DOC 错误码，作品修订和检查点不变。交接只返回仍然有效的交付稿版本。

迁移 10 在本机运行表记录之前的要求与手改段落，只有从待审稿继续时才记录用于恢复的候选 ID。采纳后从所选分支最近一次保存的修改记录继续，追加本轮要求与后续确认的手改，只保留当前稿中仍存在的手改段落。估价与派发时，`Step.candidate.runId` 必须仍是同一位置的待审稿。有要求时以链正文或作者提交的 `candidate.text` 为修改底稿，无要求时从头写。原候选归档和新运行占位在同一事务中完成。失败、取消或确定中断时恢复原候选。结果不明时先核对。可从 `read` 返回的 `candidateVersions` 读取旧链，或用 `decide` 的 `{ restore: runId }` 换回同一作品修订的历史候选，不生成或写入 DOC。

同作品同请求 ID 重试先核对参数。同决定重放不重复写入。结果不明时运行继续占用名额，只用 `get`、`outcome` 或原作用域与幂等键的 `findByKey` 核对。跨进程只传递 `PlaybookError.code` 和 `details`。

粘贴原文用 `createFromText` 在同一事务中写 DOC、作品与备份队列。同域同请求 ID 重试返回原作品，内容变化报冲突。列表含创建版原文首个非空行、归档状态和集数（未确认或不分集时为 null）。`update` 修改标题、归档状态或分集，`remove` 软删除作品，保留原文、稿件和画布投影。两者检查作品修订和活动运行。删集需至少保留一集，已有采纳稿时需确认。显示集号重新连续编号，`ScriptView.episodeKeys` 按集目录顺序给出检查点和画布分区使用的永久集键，删除的键不复用。

从历史结果继续或重做时，`previewReopen` 沿已保存的检查点引用追踪当前稿，忽略只约束顺序的前置步骤。`reopen` 在写事务中重算预览，作品修订、原文或稿件版本发生变化、存在活动任务时拒绝执行。确认后将所选版本及原依据追加到 DOC，同时追加检查点、递增作品修订。重做时本步保持待写，重新生成仍需走单步写作流程。继续时若原依据已经过期，仍提示更新。后续旧稿原样保留。

已采用稿手改和上游变动不减少完成数。工作稿在采用前不替换下游依据。估价前、待审时和手改待采用时，`ScriptView.references` 按实际发送顺序列出名称、版本和可选的工作稿版本。更新依据使用其中的 `version`，上游的 `pendingVersion` 只供提示。传入预览的 `referenceKey` 表示明确沿用已采用稿。选择采用修改时先逐份 `amend`，再按最新作品修订重新估价。重跑默认附带本步当前稿，`fromScratch` 省略当前稿，均须确认候选。连写与确认后自动推进跳过已完成的位置。候选修改、重试和续写复核原选择，`referencesConfirmed` 表示是否仍匹配。重试和续写沿用从头重写选项。

`amend` 带 `keepChanges` 时检查变化摘要并追加同版检查点，只记录保留决定，不改 DOC 正文或历史依据。上游版本再变时原确认失效。

`ScriptView.previousDrafts` 列出前序步骤与前集各阶段交付步骤最后采用的文档版本，包括已手改或需要重写的稿件。交付和导出仍只使用有效检查点。

作品资料存为同域 DOC，目录记录显示名和每步选择（步骤 ID 与永久集键），旧作品默认空目录。添加资料与创建文档在同一事务提交。改名、移除与选择检查作品修订，替换正文另检查并递增 DOC 版本。移除保留原文档和检查点。工作台与助手通过底座接收 UTF-8 文本或 Markdown 附件，无法完整投影时报 `HUA_PLY_UNREADABLE_ATTACHMENT`。估价时所选资料当前版进入 `continuity` 和依据，更新或移除仅使相关稿件过期。

Host 提交变更后发送通知，消费方按载荷中的标识重新查询。

| 事件 | 载荷 | 通知内容 |
| --- | --- | --- |
| `hua/playbooks/changed` | `PlaybookChanged` | 方法发布、作品创建或修订涉及的作用域和记录。替换资料正文后携带 `scriptId` 并省略 `revision`，工作台即使已持有当前作品修订也会重读依据 |
| `hua/playbooks/run` | `PlaybookRunEvent` | 单步运行的位置、状态、链运行 ID 和错误码。首次找回链运行 ID 时即使仍为 `unknown` 也通知一次 |
| `hua/playbooks/checkpoint` | `PlaybookCheckpointEvent` | 采纳、手改或切换历史结果后的作品修订、位置、检查点序号和文档版本 |

`createFakePlaybooks` 接收同一个 DOC 服务、`createFakeChains` 的 `chains` 和 `playbooks`（传给 `playbookChains`），以及 Host 绑定的 `canAccess`、`approved` 和 `origin`。提供 `checkAutoWriteBudget` 时，内存服务与 Host 在连写每步派发前都按顺序传入作品范围、单步报价和连写发起人。每个实例独立保存记录。测试可通过 `onChanged`、`onRun`、`onCheckpoint` 接收通知，使用 `reconcile` 模拟 Host 收到链终态后的回查。内存服务不建表、不启动真实 job，也不持久化记录。

fake 在追加检查点时增加作品修订。请求重放与决定重放先核对已有记录。采纳中或结果不明的运行仍占用活动名额。工作台位置沿用 PLY-0 样本的稳定步骤 ID。全文准备只展开一次，各集从准备完成处按集内顺序推进。`continuity` 为 0 时不等待前几集。阶段默认等待上一阶段完成，指定 `follows` 后按同集交付稿就绪情况开放。语言使用 CHN 的 `zh-Hans` 或 `en`。材料只传所选原文、作品资料和上游版本，检查点另存对应位置和父检查点。

`PlaybooksController` 通过 `playbooks` Remote 命名空间适配全部查询、命令与 `watch` 订阅流（对应 `@hua/playbooks/remote` 与 `@hua/playbooks/types`）。客户端通过 `playbooks.removeScript` 调用服务的 `remove` 删除作品。每次 Remote 调用均由 Host 从当前 `Peer` 解析作者（固定为 `person`）、绑定作用域、域归属与审批状态，经 `runWithPlaybookRemoteContext` / `getPlaybookRemoteContext` 传入服务；客户端不能指定作者或伪造审批，越权与不存在统一返回 `HUA_PLY_NOT_FOUND`，非预期内部异常不会泄露路径、提示词或堆栈。

`watch` 订阅按作用域隔离缓冲并仅推送不含文档正文的失效帧，由 `PlaybookEventStream`（移植精简自 `reference/mina/apps/api/src/modules/screenwriting/script-event-stream.ts`）驱动有界分页回放、通知折叠与背压，并在权限撤销或卸载时立即关闭。`PlaybookScriptSync` 实现先订阅再查询、断线重订、超窗/重启/遗漏事件后的 `reset` 按修订补读，以及旧选择与旧修订响应防覆盖。

`tests/contract.ts` 导出 `playbooksContract(create)`，每例向工厂提供独立的离线 CHN、DOC、访问与审批条件，以及同步事件监听器。持久 provider 可按 `tests/fake.spec.ts` 的方式绑定，覆盖跨域、旧修订、重复派发与决定、响应丢失后的核对、拒绝和手改交接。`tests/event-stream.spec.ts` 与 `tests/controller.spec.ts` 分别覆盖事件流泵纯逻辑以及 `PlaybooksController` 的 Remote 适配、越权拦截、断线重订与按修订补读。

## 本机存储

Host 加载 `@hua/playbooks` 插件后通过 `ctx.huaDb` 登记 `playbooks` 迁移，并在 `documents`、`chains`、`playbookChains` 与 `jobs` 就绪后挂载唯一的 `ctx.playbooks` 实例（`recoverOnStart: true`）与 `PlaybooksController`（由 `typert-loader` 自动登记 `@hua/playbooks/typert`）。`canAccess`、`approved` 与 `origin` 分别由 Host 对照当前工具调用的发起会话与花费门控，或已认证本机所有者 `Peer` 的文字创作域与单次报价台账（含会话、模型路由和额度来源一致性校验）动态解析。方法快照、作品、检查点分别通过 `writeSyncable` 写入 `script_methods`、`scripts`、`script_checkpoints`，对应的 outbox 实体为 `script_method`、`script`、`script_checkpoint`。作品只能引用同域方法。全文位置的 `episode_no` 为 0，检查点只引用 DOC 版本，父记录必须在同作品同位置。墓碑仍保留序号。

写作报价只从作品直接引用的知识库读取目录和标记为「每次都参考」的全文。界面与助手启动单步或连写前重读资料，连写后续每步重新准备。常用资料改写、删除或无法读取时停止派发，已登记的请求重试仍返回原记录。资料内容只用于写作请求，不改作品的创作要求或故事资料。更换引用或常用资料后，旧报价不能继续派发。

`read` 返回的 `writingHistory` 按写作顺序列出待确认、已采用和已放弃的链运行、步骤与永久集键。修改候选时，`script_runs.candidate_json` 保存原运行 ID 和随要求提交的手改正文。未手改时按原链读取，正式稿使用本次写作目标中的文档版本。

`script_runs` 与 `script_auto_writes` 仅存本机。每部作品仅允许一条处于 `queued`、`running`、`awaiting_checkpoint`、`applying` 或 `unknown` 的单步运行记录，以及至多一条处于 `running` 或 `paused` 的分集连写记录。`estimateAutoWrite` 锁定指定分集阶段从首个未完成步骤至终点集的步骤序列与按币种汇总的费用上限，`startAutoWrite` 原子登记连写与首步运行并在单步采用后自动推进后续步骤，遇到待确认候选、手改未确认稿件、缺前置材料、会话预算不足或单步失败时暂停在对应步骤。首步与后续步骤均须符合原会话、永久集键、步骤顺序、模型路由、单价、逐步费用上限和会话剩余预算。报价失效时暂停，继续前重新估价。手改冲突保留候选，应用结果未决时等待核对回执。`stopAutoWrite(scriptId, autoWriteId)` 核对在途单步的取消结果，单步 `cancel` 只影响仍以该单步为当前运行的连写。暂停后按永久集键、请求内的步骤和当前有效采纳记录更新进度，删减的集不会因追加而恢复。冷启动先核对 `script_runs` 与 CHN 回执，已完成且无手改冲突的末步自动收尾，中断或未完成连写转为 `paused` 等待人工继续，不自动重新提交付费调用。运行记录在迁移 2 中持久化原始 `expectedRevision`。采纳时在同一事务中写入检查点、递增作品 `revision` 并更新运行回执，备份修订 `rev` 由数据库独立维护。Host 使用 `createPlaybookCatalog` 实现方法发布、详情与分页查询，作品创建、读取和列表，以及手改确认与交接；使用 `createPlaybookRunner` 接入单步 `estimate`、`run`、`cancel`、`reconcile` 与 `decide`，并在 `read` 中恢复本机活动运行。估价将方法指令、按全文优先再按集号升序排列的承接材料（移植自 `reference/mina/apps/api/src/modules/screenwriting/engine/step-runner.ts` 的 `stableReferenceOrder`）、写入目标与 `chains.estimate` 费用上限冻结为规范摘要；启动先核对作用域、同键幂等记录、未漂移报价与 Host 审批，在 SQLite `BEGIN IMMEDIATE` 事务中登记 `queued` 占位并发出通知复核后再调用 `PlaybookChains.run`，同键并发只派发一次，异参、旧报价、输入漂移与未授权零调用。普通连接核对其他连接刚登记的占位时，按键查不到链就保留 `queued`，以便启动方继续派发。已登记链运行 ID 的记录缺失时仍冻结为 `unknown`。`cancel`、`reconcile` 与 `decide` 在判断运行状态前均复核所属作品的访问权限，撤权后统一返回 `HUA_PLY_NOT_FOUND`。`reconcile` 核对 CHN 运行与回执，按报价中的确认方式处理成功候选。采纳执行期间显示 `applying`。返回结果不明或重启后，SQLite 保留 `applying`，作品视图、同请求重放和未能确认回执的对账均返回 `unknown` 与 `HUA_PLY_OUTCOME_UNKNOWN`。工作台提供 `reconcile`，直到核实唯一文档回执并补记检查点。采纳先原子登记 `applying`，通知返回后再次核对权限、作品修订、当前运行、目标与直接和间接依据。写前复核失败时恢复待审并返回原错误，读取恢复后可重新采纳或拒绝。复核通过后由 `PlaybookChains.apply` 写入 DOC 并在 SQLite 同步记录检查点与运行回执；拒绝只结束运行而保留既有稿件。结果不明或落库失败时保持活动名额冻结等待核对，后续决定可幂等重放。

格式 2 按步骤的 `context` 选择原文与已采纳版本。顺序门槛不增加参考。每个位置独立绑定文档，重做时原稿仅作为版本写入条件。阶段末步直接使用阶段成果名。开场说明只供界面展示。`Step.authorRequest` 只用于本轮，报价摘要涵盖本轮要求、实际候选模块、启用条件与确认方式。

### 取消和重启

迁移 4 在本机运行记录保存本轮要求的摘要和自动确认的原发起人。旧运行默认人工确认。`checkpoint: required` 等待决定，`auto_if_ready` 在运行中首次核对到无诊断的成功候选时，以原发起人身份按同样的修订、授权和依据检查采纳。进度移至下一位置，下一次付费派发仍需单独报价。

工作台按钮发起的写作仍使用绑定会话选模型、核算预算和记录用量。Host 在派发时登记 Job 等待者，完成后由链终态事件更新稿件，即使工作台断开也不会给助手发送完成消息。助手发起的写作保留 ToolJobs 的会话通知。发起方式取自 Host 核验的作者，工具调用标识可省略。

Host 在 CHN 恢复运行和应用回执后，以 `recoverOnStart: true` 创建独占冷启动的 `createPlaybookRunner` 实例。它订阅 `hua/chains/settled` 和 `hua/chains/applied`，并对有权访问的活动运行逐一执行与手动核对相同的处理。普通连接默认只订阅通知。通知只按域和链 ID 触发回查，状态以 CHN 持久记录为准。

迁移 12 在本机 `script_runs` 增加 `pending_agent_session`。只有助手发起且派发返回运行中 Job 的写作，才与链 ID 一起登记原会话。正常结算后清除。同步结束、派发失败或缺少 Job ID 的运行不登记。若应用退出时仍在写作，冷启动先核对稿件和链，再由 `@hua/agent-wake` 向原会话补发未送达的状态。工作台按钮发起的运行没有待通知会话。两条路径都不自动重试写稿。

迁移 3 给本机 `script_runs` 增加 `dispatch_started`。新占位为 0，派发前复核通过的事务将它置为 1。冷启动时仅在按域和原键确认无链、占位仍为 0 时记为中断。旧记录默认为 1，查不到链时冻结为未知。核对期间不重复派发或重试结果不明的写入。补记检查点前核对同一链的唯一回执、同域作品稿、目标版本及该版本的正文和依据。后续手改不改变回执指向的历史版本。回执缺失、冲突或文档不可读时，写入未决的运行继续冻结。

正在写的正文、思考和进度由 `LiveWritings` 保存在 Host 内存，`watchWriting(id, signal)` 按作品提供订阅。首帧是当前全文、材料和用时，之后每 100 毫秒合并发送新增部分，时长由 Host 计算。逐段内容不写入会话日志、文档或作品数据。迁移 12 给本机 `script_runs` 增加 `partial_text`，收到首段后 5 秒内保存一次全文，之后有新内容时再计时。停下时立即保存，写好后清空。`read` 的 `unfinished` 返回当前位置最近一次停下时保留的正文，之后写好或采用了稿件就不再返回。写作记录保存当时的显示集号和永久集键。查找未完成稿、历史候选和校验续写位置都使用永久集键。修正稿开始显示后，停止或失败保留当前显示的修正稿。

`update` 的 `replaceUnfinished` 在同一事务核对作品修订、位置、最近一次停下的运行和完整原文，只改本机 `partial_text`。保留待审候选、文档版本和检查点。续写估价与占位之间若原文改变，须重新估价。

作品视图的 `stoppedRun` 按当前步骤和永久集键标识最近停下的写作，即使未写出正文也可查看原因。连写因单步失败、中断或结果未确认而暂停时，`autoWrite.currentRunId` 保留当次运行，`autoWrite.reason` 和总任务通知使用这次运行的诊断，与当前查看的步骤无关。重启后从已保存的链终态读取诊断，不重新派发。

单步写作未写出正文就失败或中断时，`estimate` 的 `retryFrom` 可指定该运行。Host 核对作品、阶段、步骤和永久集键，确认它仍是该位置最近停下的运行，读取原要求重新估价。重试不能另传要求、续写位置或候选稿。运行时再次核对，按实际派发的要求保存新记录。

`estimate` 的 `continueFrom` 指向停下的运行，保留它已写出的全部正文，包括没有换行的末行。改写已有候选稿时，运行进度中的 `candidateRunId` 指明停下后会恢复的候选稿，接着写时同时传入 `candidate.runId`。模型只返回后续部分，由链拼成完整稿件，材料、授权和计费与普通写作相同。

取消只转交给同域仍在运行的文字创作链。CHN 首个持久终态决定结果，成功的候选保留待审。排队、采纳中和未知状态拒绝取消。取消响应丢失时冻结名额，核对不重发取消。

Host 为目录传入与 Controller 共用的 Cordis 上下文 `ctx`。方法发布和作品创建提交后发出 `hua/playbooks/changed`。Host 收到 CHN 的文档回执后调用目录的 `commitAdoption`，核对作品修订、运行归属、链运行 ID 和 `applying` 状态。相同回执重放返回已登记检查点且不重复通知，不同回执返回冲突。事务提交后依次发出 `hua/playbooks/changed`、`hua/playbooks/checkpoint` 和 `hua/playbooks/run`，运行状态为 `adopted`。修订冲突和事务回滚均不通知。

## 作品人物

`ScriptView.characters` 返回焦点步骤的有效选择与逐字段差异。未指定选择时参考全部人物，指定后仅使用所列人物，空列表表示全部取消，`characterSync` 列出待整理、失败或结果未知的检查点及原因。`update` 沿用作品修订校验，`handoff` 附带当前设定副本。采用后的人物整理与写作用量见 [PLY §3.3](../../../docs/modules/PLY.md#33-作品人物)。

## 分集推进

新建时集目录为空，不展开首个分集阶段及后续阶段。只有前置步骤全部有效且没有活动运行时，前一阶段的末步才返回 `suggestedEpisodeCount`。首阶段就分集时，先以首步和空集号定位，没有可运行位置。按大纲、原文、首个分集阶段的 `batchSize` 顺序建议集数。`update` 的 `setEpisodeCount` 接受 1 到 100 的整数，首次提交后进入分集阶段。后续修改只增删尾部，缩减须确认，保留其余集的稿件和永久集键。首次分集时直接用集号作为集键，删集后另存剩余集键和已发出的最大键。确认集数本身不发起模型请求。

分集阶段按 `batchSize` 从第 1 集连续分批，末批止于作品最后一集。首批先执行一次全文准备，每集从 `resumeStep` 开始。批次只标记进度，每次授权仍限一个位置。阶段最后一步是该集的交付稿。`follows` 按集号检查上游交付稿，只有显式选择的材料才进入 CHN。承接窗口跨批次连续取前 0–5 集，遇到未采纳的位置就列出缺口。

`read` 返回的 `stages[].batch` 是该阶段首个未完成位置所在的批次，含从 1 开始的序号 `index` 和首尾集号 `from`、`to`。全文阶段或已完成阶段返回 `null`。`stages[].steps` 列出所选分集各步骤的状态：`done` 已采纳，`edited` 手改后未确认，`redo` 依据变化需要重写，`ready` 可以写，`waiting` 前置稿件未完成。`resume` 是该阶段首个未完成的位置，`locked` 表示阶段内还没有可写或已写的位置。`following` 是所选位置采纳后同一阶段的下一个位置：`missing` 为最早缺少的前置稿，`writable` 表示它待写或需重写且可以立即发起，阶段末为 `null`。未指定焦点且无活动运行时，工作台从各阶段首个未完成的位置中选择已就绪的最早一集，同集按阶段顺序选择。显式查看和重写不改变批次，待审或拒绝的候选不替换已采纳稿。

## 检查点追溯

`history(id)` 从已授权的作品快照返回修订号和各位置的检查点目录。目录按方法顺序展开，使用当前显示集号，同一位置按采纳次序倒排。查询不展开依据或正文，选中版本后用文档 ID 和版本号读取正文。

Host 加载作品时从当前会话读取检查点，先筛选本作已采纳的本机回执再按检查点 ID 关联。目录只保留上次加载的解析结果。检查点各字段和运行 ID 都相同时可复用单行解析，父指针、位置与来源序号仍按本次结果校验。

作品视图的 `finalDrafts` 按集列出仍有效的交付稿文档和版本，不含正文。交接时按所选集重新核对版本。

工作台按检查点保存的来源位置和检查点 ID 回看历史版本，用 DOC 的指定版本核对直接依据。原文按读取时的版本比较。同一次检查按文档与版本去重，顺序门槛和未读取的邻集不传播过期。新草稿、替换采纳稿及上游变版会使引用该稿的位置失效。已删集的依据和变化项保留文档版本，标记 `deletedEpisode: true`、`position: null`。旧稿禁止交接，可按当前集目录重写。其他缺失记录、循环或版本依据不一致仍禁止推进和交接。手改和恢复只确认已绑定稿件的当前版本，且 DOC 依据须与当前选材一致。

列表与摘要只缓存最近一次预览的无活动运行作品和已读 DOC 版本的直接依据。活动运行每次重新读取，以反映采纳回执丢失后仅在内存中变化的状态。每次仍核对权限和 DOC 当前版本。只在同一只读连接上比较 SQLite `data_version`，任一写连接提交后重新加载。估价、派发、采纳、手改、交接与恢复均独立复核。

SQLite 中 `inputs_json` 为直接材料数组。原文保存 `documentId`、`version` 和 `position: null`，其余材料另存来源位置、`checkpointId` 和该位置的 `sourceSeq`。检查点的 `author` 为 `agent`（链采纳）或 `person`（手改确认）。`adopt` 检查点的 `runId` 只从本机采纳回执补充，备份恢复后可能缺省。历史与交接均不依赖它。手改事务核对作品修订、活动运行和 DOC 版本，提交后才发出作品与检查点通知。同一有效版本重放不写入也不通知。

### 方法包文件

`previewMethodImport` 校验 hua.script-playbook.v1 和 mina.script-playbook.v4，不写库。mina 阶段按文件顺序转换，保留步骤引用、分集批次、模块与确认方式，整部作品以最后阶段的末步交付。hua 使用自己的写作模型和成果格式，分集参考按同集及阶段连续集数处理，不执行 mina 的模型档位、报告模板和跨集范围选择。缺失引用或不支持的依赖顺序会使预览失败。`exportMethod` 仅导出方法定义，不含作品和归属信息。

### 方法库

方法库与助手通过 `builtinSnapshot(scope, language)` 展示同一份 `defaultMethod(language)` 原文。中英文各有 23 步和 41 个模块。`builtin` 只用于定位这份原文，读取和导出不创建记录。复制时发布个人方法，直接新建作品时保存独立的内置快照。作品快照不参与个人方法分页。

每个项目或独立画布有一个默认选择。`listMethods` 在每页附带默认方法摘要，未设置时新作品选用内置方法。迁移 6 沿用此前最新的一项。迁移 7 将自动继承的中英文旧四步内置方法恢复为可选项，新作品默认使用 23 步方法。用户切换过的默认选择和旧作快照保留。重命名在同一事务内替换目录项并保留默认选择。删除和替换只从目录中移除方法，已有作品继续读原定义。复制分配独立标识。以 builtin 用途发布的原文只供作品引用，可读可复制，不能改名或删除。activate 用途在同一事务中新增个人版本和切换默认。新作品不能再选已移除的方法。

## 内置短剧创作方法

`defaultMethod(language)` 返回独立的中英文方法副本。梗概、大纲、分集细纲、分集正文分别有 5、6、6、6 步，使用 M01–M41 的执行正文。每步读取原文、前面阶段的成果和本阶段前序稿。细纲与正文每步还通过指向本阶段的 `continuity.stageId` 读取前三集内已采纳的成果，缺稿时跳过该集，不向前补足。正文的 `follows_delivery.after` 允许额外读取下一集已有的细纲，细纲的 `continuity.stageId` 选择跟随阶段最近两份有效前集正文。未指定这些字段的旧方法保留原有行为。

在本包运行 `node scripts/default-method.mjs` 从只读的 `reference/mina` 重新生成。脚本用 mina 的 `source-manifest.ts` 逐项核对 `sources/zh-Hans/2026-09-05/manifest.json` 中的路径、字节数和 SHA-256，重编译并比对独立步骤正文，再提取双语模板与时间线参考。加 `--check` 仅验证。运行时不读取参考仓库。

稿件修改记录沿用 DOC 的相邻版本。`draftChanges` 按行编号并缩小到实际修改范围，`reverseDraft` 在当前稿上预览撤销或重做。两版合计超过一百万个 UTF-16 码元、计算超过一秒或超过五千处修改时禁用局部操作。冲突处理完毕后，调用方仍须按预览所用版本保存。

批量更新通过 `read` 返回的 `affectedDrafts` 选择检查点。按顺序传入 `Step.syncDrafts` 并定位首份，每次只生成一份待审稿。重启或中断后读取 `pendingSync`，当前候选未处理前不能派发下一份。迁移 16 用本机运行表的 `sync_current` 标记每部作品当前批次的运行。跨批次取回历史候选或自动恢复原候选时，待办随候选回到原批次并保留队首，采纳或明确放弃后才移到下一份。清单和模型指令按每份间接依据上次核对的版本计算差异，沿用相同依据的手改保留核对记录。

按需传 `read(id, position, true)` 取得待审更新的 `suggestions`。调用 `decide` 传 `{ acceptChanges: [1, 3] }` 只应用第 1 和第 3 处，放弃其余修改。只写入合成后的一个版本，按合成稿摘要核对回执。
