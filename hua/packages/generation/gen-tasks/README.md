# @hua/gen-tasks

`list({ acceptedCall })` 按助手会话与调用 ID 匹配原任务及所有已入队的助手重试。带审批的重试在入队事务中检查并追加 `gen_tasks.retry_calls_json`，选线失败或后续重试不会抹去已受理的调用。厂商尝试和预算仍按实际提交记录核算。

按任务 ID 请求停止时，先持久化禁止提交的标记，再发送 `hua/task/cancel-requested`。即使取消返回状态冲突，停止意图仍有效。首次提交、换线和付费重试都检查任务自身和 `upstream_task_ids_json` 记录的所有直接及间接上游。运行取消在同一事务中标记各成员。命中时不再提交，已发出的请求仍按回执结算，下载失败仍可重试下载。

`recoverOnStartup` 默认开启。独立命令行关闭此项，只有显式恢复时才通过 `resumeSessions` 接管所选会话及子会话遗留的自备密钥任务。按本次尝试的发起会话筛选，状态版本已变或已接管的任务只返回快照。桌面 Host 已在启动时接管，后续调用只读取快照。独立命令行无法使用已保存的密钥时同样只读取快照，保留进行中的任务。从备份还原时仍执行防重复提交检查。

渠道停用只暂停绑定到该渠道的生成任务。同模型的其他渠道与云端任务继续运行。自备密钥请求在签名期间仍可停止，首次发送前复核停止意图和素材授权。签名失败按未发送处理。每次自备密钥提交都保存原连接的项目、区域等非密钥配置，恢复时核对配置、模型和格式，匹配后才按提交键找回或用上游任务号轮询、取消。

重启检查跨项目统计生成任务（排队、提交、运行、下载）和本地合成任务（排队、运行），包括界面发起且尚未创建 Job 的任务。生成任务报告最晚截止时间。结果未知、已结束以及退出账号或切换账号、环境后暂停的云端任务不阻止重启。仅断网时仍检查原账号的任务。

Host 通过 ctx.genTasks 创建和查询本机生成任务。SQLite 记录提交尝试、媒体资源和待投递终态，ctx.jobs 仅提供进程内进度。任务提交结果不明时，重试需明确确认。

`create` 接受 `connections.preview` 返回的服务 ID 作为 `selectedServiceId`。任务记录和助手审批摘要保留此选择，素材备案和重启后的排队任务也只用该服务。明确拒绝或服务失效时终止本次提交。即使备案插件同时重启，已确认服务的拒绝也不会触发自动重发。未传时按既有规则自动选线。

请求发出后，只有适配器用 `submissionRejected: true` 明确标记受理前整单拒绝，任务才按提交失败结算。无标记的异常或 `failed` 提交回执（包括按提交键查回的原回执）均进入 `unknown`，即使带有远端任务 ID。此时助手不能发起重试审批，用户须显式确认可能重复收费才能重新提交。轮询原任务时，只有任务 ID 匹配且无产物的失败回执可确认失败。任务服务将上述两种确认与失败状态一起写入 SQLite。助手重试已有提交尝试的任务时，入队事务复核 `GenTask.providerFailureConfirmed`，重新入队后清除标记。

助手重新生成时，`retry(id, { approval })` 将本次发起会话、调用 ID、估价和审批摘要与入队状态一起保存。提交前按本次审批复核，每次实际提交都保留对应审批，延迟回执按原尝试结算。任务 ID、原发起人和画布写回目标不变。界面重新生成时沿用原任务信息，恢复下载时保留已提交尝试的审批。

`readTaskReservations(db, sessionId)` 从持久任务读取 queued、submitting、running、downloading 和 unknown 的预留金额及结算键。回执未入账时按估价与已知实收的较大值预留。旧的 unknown 尝试在用户显式重试后仍占用额度，直到对应费用入账。

TSK 在发布计费事件前把成功回执按提交尝试写入 `gen_task_pending_charges`。任务完成、下载失败或重试均不清除这条记录。用量服务确认入账后，在同一事务内清除它。

待结算回执写入失败时，TSK 在任务行保存用量和 `HUA_TASK_PERSISTENCE_FAILED`，暂停下载。直接提交或按 token 查询成功的任务保留 submitting 状态和输出信息，轮询成功的任务保留 running 状态和厂商任务 ID。Host 重启时先按原 attempt 补记费用，成功后前者直接恢复下载，后者检查期限并按原 ID 恢复轮询。补记仍失败时继续保留预留，等待下次重启。

提交或轮询结束后才收到成功回执时，若待结算表写入失败，TSK 将实收单独保存在原提交尝试的 `late_charge` 字段。预算复核和 Host 重启时按原结算键补账，不改变当前任务状态或中断重试。

状态提交后，`hua/task/updated` 发送当前任务 `GenTask` 和可选的前一状态 `GenTaskStatus`。任务进入 succeeded、failed、cancelled 或 unknown 时，随后以相同参数发送 `hua/task/settled`。投递终态时，`hua/task/describe-result` 在发起会话中由识别该任务的工具返回摘要与结果字段，其他工具返回 undefined。

轮询成功后，任务先保存下载信息。内联图片先经 MED 暂存和导入，SQLite 只记录媒体 ID。下载中断按轮询间隔退避，`downloadRetryLimit` 默认允许重试 3 次。重试耗尽后，显式 retry 复用已保存的结果。地址过期会停止下载，再次生成可能收费。内联结果若未能暂存，retry 会拒绝重提，以免重复收费。下载期间取消会中止导入，迟到的结果不会登记为任务资源。

直接生成且未设置预算时，任务持久化直接生成标记，校验输入、来源和云端账号环境，跳过下述报价核对。成功回执提供实际金额时，任务返回 `actualAmount`，包含实扣为零的情况。读取成功任务的实扣时忽略厂商附加的嵌套用量明细。

Agent 任务在创建时保存草稿、完整校验结果、估价和计费来源的 SHA-256 摘要。生图工具传入的 `approvalDigest` 必须与入库摘要相同。每次调用厂商提交前，用实际校验结果、最新估价和路由来源核对摘要，包括重启后的 queued 任务。缺少历史摘要、估价不可用或摘要不符时，任务以 `HUA_TASK_APPROVAL_REQUIRED` 失败，须重新审批并创建新任务。已发送任务的回执查询、轮询和下载继续按原状态恢复。

需要报价的云端 Agent 任务创建时须在 `quote` 传入已获批的云端报价。TSK 将它连同规格、价格版本、账号环境与截止时间写入 `cost_estimate_json`，不再计算本地参考价。真正提交前（含并发排队或重启恢复后）核对路由的账号和环境与获批报价相同，再调用 `ctx.generation.quote` 免费重新询价并用 `quoteStillValid` 核对：账号、环境、价格版本、计量项与规格未变且新报价有效、金额不高于获批上限时沿用原审批提交；任一项变化、金额上涨、询价失败或缺少报价时以 `HUA_TASK_APPROVAL_REQUIRED` 失败，要求重新估价并确认，不改用自备密钥。

云端任务在入队事务中按模型选择连接，保存连接 ID、在线账号和环境。Agent 的报价必须属于同一账号和环境。重试、按键查回、轮询和取消沿用原绑定，禁止切换连接。账号离线、换号或换环境时暂停，原账号在原环境重新登录后继续。旧库中没有绑定的云端任务不发送请求，也不从报价或当前登录补绑。BYOK 任务不读写账号信息。

云端任务保存提交时的额度报价。手动任务未附报价时以零额度且无报价条款标记未知，不调用自备密钥估价。实际扣额取自网关回执。

云端任务按模型给出的顺序逐槽核对草稿与画布访问权，流式上传原件。上传完成后复核禁提标记，已禁提的任务按未发送取消。需审批的 Agent 任务若上传前取得的最新报价已过期，先免费续价并按原审批上限与条款核对，续价后再次检查禁提标记和账号绑定。直接生成免询价。在收费提交前，TSK 按任务状态、版本和提交键将有序输入 ID 写入 `cloud_inputs_json`，写入失败即停止。显式重试时新键清空旧输入 ID。提交响应头超时保留原键，任务进入 unknown，不自动重发。

BYOK 提交阶段按健康与权重顺序尝试连接。只有允许新提交且请求确定未被上游接收时才排除失败连接并切换，包含发送前路由失败和调用方以 `RetryableSubmissionRejection` 表示上游明确拒收。禁止新提交后，明确拒收的任务直接进入 cancelled，已受理的任务继续按回执处理。发送后超时或连接中断导致结果未知时不切换，任务进入 unknown 并要求显式确认重试。每次尝试前在事务中更新 `connection_id` 并记录 attempt。上游受理或结果未知后连接绑定不可变，后续轮询和取消重新解析该连接的路由。

异步任务沿用原连接，每次轮询或远端取消重新解析路由。并发轮询上限由 `globalConcurrency`（默认 4）和 `perConnectionConcurrency`（每个连接默认 2）控制。等待退避和下载期间不占用轮询名额。轮询使用 `pollBackoffMs` 配置（默认 2、4、8、16、30 秒，随后保持 30 秒），厂商给出更长的 `retryAfterMs` 时以厂商要求为准。`defaultDeadlineMs` 默认 900000。已发送但尚无回执时超时记为 unknown，running 超时记为 failed 并保留远端任务 ID。请求取消 running 任务时，厂商确认后将任务改为 cancelled。BYOK 厂商不提供取消接口或明确表示当前状态不支持取消时，任务在本地转为 cancelled，停止轮询并在 `errorDetail` 提示厂商可能仍会计费。远端取消结果不明时继续轮询。

云端任务发出后，Host 退出保留 submitting 与原提交键。重启按键查回原回执不受报价过期影响，已有网关 ID 的 running 任务按 ID 轮询。Host 只在原账号和环境下恢复。网关核账时仍为 running，`GenTask.reconciling` 反映本次运行最近一次在途回执，变化时发送 `hua/task/updated`。轮询的可重试错误也遵守网关的 `Retry-After`。

已发送的云端任务先保存本次尝试的 `cancelRequestedAt`。还没有网关 ID 时，调用方收到 `HUA_TASK_CANCEL_UNCONFIRMED`，拿到 ID 后任务服务继续取消。重启先核对原回执，仍在途才恢复取消。取消请求暂时失败时，调用方收到 `HUA_TASK_CANCEL_UNCONFIRMED`，任务服务按轮询退避和网关的 `Retry-After` 等待，查到原任务仍在途后自动重发取消。重复请求共用一次在途取消，202 由 caller 继续查询，确认 cancelled 后才结算为取消。可用 `deriveCloudTaskDisplayPhase(task)` 区分取消待确认和核账中。交付抢先时保留实扣，继续导入产物，下载期间拒绝取消。短期下载地址只供本次导入使用，任务表保存网关 ID 和产物元数据。

云端产物按槽位逐个下载，只接受路由的 `acceptsDownload` 认可的对象存储源，不跟随重定向。媒体库在发布原件前核对大小、MIME 和 SHA-256。每个槽位的原件记录与任务表中的本地媒体 ID 在同一事务中提交，崩溃重启只下载缺少的槽位，已入库的槽位不受远端到期影响。已入库的原件被回收或本地文件缺失时重新下载该槽位，原件损坏或被隔离时记为下载失败。全部槽位到齐后在同一事务中交付。没有可用地址（重启、签名被拒）时，按网关 ID 免费重查快照，换取新地址。网络中断先用原地址续传。对象是否到期以网关为准，快照不再给出地址时记录 `HUA_TASK_RESULT_EXPIRED` 并保留实扣。其他失败都记为 `HUA_TASK_DOWNLOAD_FAILED`，显式 retry 只继续下载。下载中离线、换号或换环境会中止传输，任务保持 downloading，原账号重新登录后继续。

从数据库备份恢复后，首次启动先在同一事务内消费恢复标记，将 queued、submitting、running 和 downloading 的生成任务转为 unknown，保留已有提交键和回执。事务失败时标记仍在，服务启动失败。恢复成功后不自动调用厂商，用户明确确认可能重复收费后才能重试。

Host 普通启动时扫描 queued、submitting、running 和 downloading 任务。每条重新纳入调度的任务发出一次 `hua/task/recovered(id, status)`，参数为任务 ID 和对账前的状态。调用方可在取消事务中用 `ctx.genTasks.blockSubmission(db, idempotencyKey)` 禁止新提交，提交事务后仍需调用 `cancel` 处理活跃任务。恢复或首次调度时，已禁止提交的 queued 任务直接进入 cancelled，其余 queued 任务进入提交检查。running 沿用原轮询时间和期限，downloading 直接复用保存的结果，云端任务重新取下载地址。BYOK 地址过期时记录 `HUA_TASK_RESULT_EXPIRED` 并停止下载。

submitting 只通过调用方可选的 `queryByToken(task, context)` 查询原回执。调用方使用 `context.submissionToken` 做只读查询，返回原 `ProviderStart`（含 `running`、`succeeded`、`cancelled`、`failed`）或 `undefined`。不支持查询、查不到回执或查询失败时，任务进入 unknown 并记录 `HUA_TASK_SUBMISSION_UNKNOWN`。只有用户明确确认 `retry(id, { confirmUnknown: true })` 才会再次提交。轮询或回执返回 `cancelled` 时直接将任务结算为 `cancelled`（`HUA_TASK_CANCELLED`），不把已取消当作生成失败；下载时同时校验可选的 `bytes`、`mimeType` 与 `sha256`，保留输出 `slot`。云端任务重启对账契约与可控内存协调器由 `reconcileCloudSubmittingTask`、`deriveCloudTaskDisplayPhase` 和 `FakeCloudTaskRecovery` 提供。

Host 通过 ctx.generationRouteResolver 解析每次操作的凭据，任务库记录来源、连接 ID 和云端绑定，不保存凭据。自带密钥的视频任务在每次提交时把地址、格式、路径和模型别名写入同一条尝试记录。重启后查询和取消使用该快照，原连接停用、换源或格式改变时停止请求。恢复时按原 ID、来源和能力查找连接，禁止重新选路。路由返回的连接 ID、来源、格式及可选的 `baseUrl` 必须与连接快照一致，否则在请求发出前停止该操作。

只有任务发起 Agent 的 Session 能通过 `attachJob` 绑定 Job，个人任务不能绑定。后台任务按模型类型显示图片、视频或音频生成。成片任务显示「成片合成」。任务运行期间复用 Job，进入结算状态后释放监听。显式重试后需重新绑定。显式调用 `ctx.jobs.kill` 会请求取消任务，取消成功对应 `killed`。LocalJobRegistry 卸载 Agent 或 jobs 服务时传入的 `owner disposed` 和 `jobs service disposed` 只结束监听。持久任务继续运行，结算后照常写入待投递收据。

`ctx.genTasks.deliveryReceipts(leaseMs)` 合并生成和本地任务，提供通知收据的扫描、按会话领取、续租和确认操作。每批收据使用独立的租约令牌，过期接管后旧令牌不能写回。只有投递方确认 Session 刷盘成功后才写入送达时间。


每次实际调用提供方的 start、poll 和远程 cancel 都会发出 hua/generation/call-finished，事件包含操作类型、任务、连接、来源、会话、指标、耗时与结果。未到达调用方的请求不会产生记录。明确拒单和轮询永久错误记为 `failed`，因中止而拒绝的调用记为 `cancelled`，结果无法确认的调用记为 `unknown`。轮询返回的任务 ID 必须与请求一致。错配时仅记录一次失败调用，不采用响应中的用量。成功回执优先按估价币种的 `usage.actualAmount` 或 `usage.costRef` 入账，缺少有效非负金额时沿用估价。成功提交、轮询或重启后按 token 查到同一成功回执，都使用 `generation:<任务 ID>:<attempt>:charge` 作为用量去重键。

插件停用时，仍在解析路由、核对审批或准备媒体的任务回到队列，不记厂商调用。重新启用后重新核对审批。已发送的请求等待回执，未知结果不自动重发。重启后提交中的任务只按原提交令牌核对，已受理的任务只按原厂商任务号轮询。等待插件期间仍执行原截止时间。取消未发送的任务会直接结束，取消已受理的自备密钥任务会停止本地轮询并提示远端可能仍会计费。已拿到下载地址的自备密钥任务由媒体库独立下载，不携带厂商密钥。云端取消仍需网关确认。云端下载暂停时保留已导入的文件，重新启用后按原任务号换取下载地址，只取回缺少的文件。

## 本地任务接口

`localTasks.projectForSession(taskId, sessionId)` 仅向任务的发起会话返回原归属键（项目 UUID 或 `canvas:<画布 UUID>`）。个人任务、其他会话的任务和不存在的任务均返回 `undefined`。

`ctx.localTasks` 是成片合成使用的独立 Host 服务定义。TSK 分配与 CMP 共用品牌的 UUIDv7，按项目和提交键去重。CMP 先用发起者和规范化清单摘要调用 `findByKey`，未命中才预检。随后 `enqueue` 再检查一次，新任务和回调里的清单、输入引用同事务提交。入队和终态回调须同步执行。持久化服务遇到返回 Promise 或其他 thenable 的回调时抛出 `HUA_DB_ASYNC_CALLBACK`，回滚任务与业务写入，不发布事件。UI 使用 `{ author: 'person' }`，只有 Agent 可以用原 Session 调用 `attachJob`。

`registerExecutor('compose', executor)` 返回注销函数。每次认领带独立代次、AbortSignal 和进度回调。已请求取消时，执行器释放资源后的结果按取消处理。TSK 先核对代次再调用终态事务回调 `onSettled`。旧代次进度和结果均报 `HUA_TASK_STATE_CONFLICT`。

| 事件 | 载荷类型 | 发送时机与内容 |
|---|---|---|
| `hua/task/local-updated` | `LocalTaskUpdated` | 首次入队、开工或进度提交后报告当前状态和阶段进度。持久化服务在首次提交运行中取消请求后也发送一次。 |
| `hua/task/local-settled` | `LocalTaskSettled` | 终态事务提交后，报告发起者、最终进度和成功、失败或取消的结果。 |
| `hua/task/local-recovered` | `LocalTaskRecovered` | 启动对账完成后，报告任务状态、执行代次和状态版本。 |

订阅方按项目过滤，按 statusVersion 去重，重连用 get/list 补读。事件不含清单、临时路径、提交键或摘要，进度不写入模型上下文。生成任务插件同时安装本地任务服务。

`createFakeLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec) })` 使用内存快照和夹具提供的事务。注册执行器后，用 `run(projectId, taskId)` 认领一项任务。可在执行器挂起时调用 `recover(projectId, taskId)` 撤销执行权，然后重新认领。fake 不自动调度，不持久化队列和投递收据。

Host 的默认实现由 `createPersistentLocalTasks` 提供，并通过 `local_tasks` 模块迁移创建 SQLite 队列表。入队、清单写入和输入引用回调在同一个同步事务中提交，`(kind, project_id, idempotency_key)` 唯一约束负责跨服务并发收敛。`claim` 在条件更新中递增代次和状态版本，进度与终态回调也带有代次条件，旧执行器不能写入新代次。Host 启用 `dispatch`，执行器注册完成或有新任务入队后按创建时间和任务 ID 串行认领排队项。调度异常记录到 Host 日志并停止本轮。省略 `dispatch` 的夹具使用手动调度。执行器注册时，逐项复查启动时运行中的代次，已提交终态或已换代的跳过。已请求取消的补结取消，其余以原阶段和 `HUA_COMPOSE_INTERRUPTED` 结算失败。每项调用 `onSettled`，提交后依次发送终态和恢复事件。回调失败时当前任务回滚，注册失败，重新注册可继续处理未结任务。

`tests/local-contract.ts` 导出 `localTaskContract`。夹具提供独立的 `ctx.huaDb`、`ctx.localTasks` 和手动调度入口。用例通过真实 SQLite 写事务验证回滚和提交后的可见性，通过 Host Job 注册表验证原 Session 归属、取消和卸载。

`local_tasks` 迁移 v2 为既有 Agent 终态补建 `local_task_deliveries` 收据。后续每次结算都在更新任务、提交业务引用的同一事务写入原 Session 的待投递收据，唯一键为任务 ID 和终态版本。个人任务没有收据。

## 参考素材

真实模式的 BYOK 任务在发送前按持久化草稿和当前画布权限重新校验媒体，恢复和重试使用同一流程。项目画布通过 MED 核对归属，独立画布的 BYOK 和云端提交均接受当前节点保留的上传版本、生成版本和直接输入，包括标注图和原图。接续首帧可通过媒体库的尾帧派生记录核对源视频的当前权限，草稿和提交参数均须把该图片列为首帧。输入引用只防止文件被回收。Host 按原件的 MIME 和大小检查模型声明的 `acceptsWebp`、`maxInlineBytesExclusive` 与 `inlineRequestMiB`。省略时允许 WebP，单件须小于 10 MB，编码后的请求不得超过 64 MiB，逐项读取原件。内联数据只在当次调用中有效，任务历史只保留媒体 ID 和可展示的本地诊断。

直接生成任务的授权与草稿、模型、来源及账号绑定。排队或恢复不重新询价，不改变提交令牌和结果未知时的恢复策略。

云端任务的 `cloudDisplay` 只含展示阶段、暂停原因和同一状态版本内的展示序号。账号切换、断网、取消意图与核账变化通过任务更新通知刷新卡片。两种来源的 `modelDisplay` 表示生成插件停用后的暂停与恢复，`revision` 在同一状态版本内排序，只保存在本次运行的内存中，重启后按插件是否可用重新判断。取回按钮传 `retry(id, { downloadOnly: true })`，原回执不可用或任务已变化时拒绝重提。

真人视频草稿带 `realPersonMode: true`。有输入的任务先在 queued 阶段检查访问权限，通过 `TaskMediaReview` 等待全部备案引用，再进入 submitting。已占用备案的任务等待备案适配器或视频渠道重新启用时显示已暂停，两者都可用后恢复原备案进度。准备期限由 `preparationDeadlineMs` 控制（默认 30 分钟）。无需中转参考视频时，从认领提交起计算 `defaultDeadlineMs`。准备失败、超时或停止按原有终态释放预算和素材占用，不发付费请求。未发送就退回队列时恢复原准备截止时间。重启沿用当前阶段的期限，准备中的任务按任务 ID 接续，已进入 submitting 仍只核对回执。首选连接与重试连接必须同属已备案的素材空间。

真实模式下，自带密钥的参考视频只在匹配的中转连接上提交。重启后，排队的任务在原截止时间内等待备案服务与已配置的适配器注册，已占用备案的任务还要等原空间的视频渠道可用，再做提交预检。Host 核对费用授权和素材归属后，每次尝试为同一视频只上传一次。临时地址只传给本次调用器。已提交的任务按原令牌核对回执、轮询和取回结果，不依赖当前中转。清理时按原任务、尝试和素材 ID 还原对象键，交由备案服务按首次上传配置回收。插件停用不影响共享存储清理，专属中转待插件恢复后重试。

参考视频从认领提交起单独使用一次 `preparationDeadlineMs`。多个视频依次上传和换线重传共用这段时间，每个文件另受 `uploadTimeoutMs` 限制（默认 10 分钟）。全部上传完成后，Host 在付费提交前将完整生成期限 `defaultDeadlineMs`（默认 15 分钟）写入任务的 `deadline_at`，并切换定时器。中转超时或写入失败时停止提交。重启后按已保存的期限核对回执和轮询。

Host 退出时，即使备案服务先卸载，排队中的任务也保留已上传的素材占用，重启后在原截止时间内继续检查。排队时 `modelDisplay.review` 表示已就绪和待备案的素材总数。备案失败在释放占用前将原因码和可选的图片序号写入任务详情，恢复后无需再查询厂商。

每次提交在同一事务中记录服务名，换用时更新并发出 `hua/task/updated`，未发出即重新排队时清除，取回重试保留。云端任务记录「云端 AI」，界面按语言显示。
