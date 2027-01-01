# @hua/chains

工具执行期间，Host 从本次调用获取目标画布，核对真实会话、项目或独立画布范围以及编译目标。项目内的工具运行在输入依据中另存画布 ID，独立画布使用作用域 ID。

重启检查统计所有 `state='running'` 的创作链，包括尚未分配 Job 的写作步骤。运行结束后即放行，未结算的用量不会延长等待。

创作工具通过 Host 的 `chainSpend.run` 直接调用会话模型，无需报价或审批。按模型能力与配置限制上下文、输出和修复次数。未设会话预算时，缺价仍按次记录 token，账目省略币种和费用，运行的 `usage.metrics.unpriced` 为 1，界面不能把未计价显示为免费。剧本工作台与助手启动单步写作前用 `playbookChains.prepareModel` 解析当前模型能力。未设预算且缺价时，写作快照以 `UNPRICED` 标记调用上限，沿用对话的 token 记账路径。已设预算时需先补价。分镜请求的可选 `instruction` 随剧本与原稿一起冻结。新写和修订均从目标视频配置取得 `videoTiming`，按普通镜头与参考图镜头分别提供可选秒数。

`screenplay` 收到方法步骤 `intent.step` 时使用独立成稿协议，消息只包含阶段和步骤指导、固定模块、显式原文与参考以及本轮要求。按需模块存在时，费用上限另计一次路由调用。路由只看本步材料、任务和候选条件，按键筛选，未命中或未返回的模块不加载。路由接受裸 JSON 或单个 JSON 代码块，语法或结构错误会中止写作。每次请求都先记入 `hua/chain-request`，写作请求记录实际发送的模块键、版本和正文，修复沿用本次选择。路由单独记账，输出不进入正文预览。

显式设置会话预算后，创作链在登记前核对同币种已用金额、在途预留和本次费用上限。缺价、无法核对或超限时不启动任务。通过检查后，创作链将本次费用上限、已审批的链将批准金额写入 `chain_runs.reserved_amount`。运行中、结果未知或中断时仍有未决模型调用的链继续占用预留。用量服务按运行 ID 查回每次模型调用的实收，策略只累加尚未结算的差额。

作品写作可在 `PlaybookChainBinding.preview` 传入回调，接收每次模型调用的过程：发出请求、思考、正文和收到全文，带运行、工作项和尝试编号。过程只在进程内传递，不持久化，判断模块条件的调用不通知。流式用量与进度一起写入 `usage_json`，同一工作项只保留当前尝试的最新待结算快照。重启后按原运行、工作项和尝试编号补记已知用量，保留已有账目及其结果。补账与清除快照同事务提交。写入失败或旧记录仅有累计用量时，仍按运行扣除已入账分笔并预留差额。中断且没有未决调用的运行释放未使用的报价。

`ctx.chains` 在 Host 上处理一次单链请求。目录的业务键对应 `@hua/prompt-packs` 中的 mina 入口键。请求只包含作用域、语言、幂等键和该链的意图，Host 从绑定上下文复核授权、资源、报价和发起人。文档输入指定版本，区间沿用 DOC 的 UTF-16 半开区间。资产清单由 Host 按域读取，插入计划还须绑定目标画布。

同域同键重复提交返回原运行，改变意图、语言或应用权限会冲突。用 `findByKey(scope, idempotencyKey)` 恢复遗失的运行 ID，再用 `get` 和 `outcome` 核对进度与回执。查询不会启动 job。报告只读，资产按项确认，文档、风格和可插入的完整计划整体确认。同一运行的同一项正在写入时，再次确认报 `HUA_CHAIN_WRITE_CONFLICT`，提交完成后重放返回原回执。不同资产项可独立确认，回执逐项保留。

Host 复核域权限后，用 `prepareChainInput` 读取该链声明的文档片段、资产清单、风格档案、生成模型能力或审阅候选。工具使用发起人的 Session，UI 使用绑定的 Session。快照保留语言、包摘要、协议、启用的有序模块、模型信息和实际请求。模型声明的默认输出上限和推理强度在组装时写入请求，显式参数优先。Host 提供的 `readMedia` 须检查媒体和时段授权，并返回可持久回放的附件块。每项上传或看片区间共用一个 `upload_N` 标签，空结果报 `HUA_CHAIN_MEDIA_UNAVAILABLE`。

初次调用与每次修复都走 `callLoggedChainModel`。它向所属 Session 追加 `hua/chain-request`，待 `ctx.sessions.flush(session)` 确认持久化后才派发请求副本。日志失败时报 `HUA_CHAIN_SESSION_LOG_FAILED` 且不调用模型。`prepareChainRepair` 仅追加原输出和定位错误，沿用上一轮冻结的材料。`readChainInputSnapshots` 从日志按序恢复尝试，无需读取当前资源。事件只表明请求已登记，不能据此认定调用成功。

剧本重跑明确使用采用稿时，`step.referenceHeads` 按 `continuity` 的顺序锁定每个工作稿的当前版本。读取正文和写入依据仍使用指定采用版本，工作稿再次变化会阻止采纳。

工作台逐处确认更新时，`PlaybookChains.apply` 可带上 Host 按接受的修改合成的正文，按原目标和依据一次写入，链保留原始候选。

Host 只向工作台 provider 交付 `PlaybookChains`。工作台使用自己的运行 ID 登记剧本请求，采纳时复核活动运行后凭同一 ID 应用。普通入口可以查询有权查看的候选，不能直接采纳工作台稿件。恢复检查点使用回执中的文档 ID 和版本。

`ChainRegistry` 按传入的模块顺序生成目录。每个键必须有唯一执行器和完整的中英文系统、输出协议，缺项在装配时失败。运行期不可用的模块保留在目录中，`resolve` 抛出同一个不可用原因。协议和执行器只供 Host 派发使用。

`createFakeChains` 返回独立的 `chains` 与 `playbooks` 入口。测试注入注册表、访问检查、报价与审批，以及 DOC、AST、风格和计划插入的内存目标。访问检查须按当前绑定复核请求引用的资源和目标画布，按键查无记录时只检查域。执行器可用 `progress` 报告累计用量，取消后迟到的结果不会覆盖终态。fake 仅在内存中登记与去重，不创建真实 job 或调用模型。

`tests/contract.ts` 导出 `chainsContract(create)`。每例创建独立的服务和写入目标，接入用例提供的注册表、权限、报价、审批与计划插入函数。文档提交后、写入调用返回前同步调用 `onDocumentCommit`。内存实现的接法见 `tests/fake.spec.ts`，持久 provider 可用同一个入口运行这些用例。

即使当前用户有权访问两个域，已有稿件的保存目标与审阅引用的运行也必须属于请求所在域。报价和派发前核对保存目标类型，剧本只能追加到 `script`，分镜只能追加到 `storyboard`。类型不符时报 `HUA_CHAIN_INVALID_INPUT`，不占用幂等键。审阅只接受已成功的编译或看片运行，引用种类必须与原链一致。

## 本机存储

Host 加载 `@hua/chains` 时向 `huaDb` 登记 `chains` 迁移。第 2 版增加最后执行阶段和尝试次数，旧记录按 job 及完成数补齐。运行、编译计划、逐镜结果和应用回执只保存在本机。个人提示词包与风格档案由 `@hua/prompt-packs` 和 `@hua/style-profiles` 分别迁移和备份。报价在拆分工作项和读取媒体前固定生效包的 ID、名称、版本与启用模块，所有看片区间共用同一份正文和包摘要。预览和运行使用同一份链协议。

`ChainStore` 只供 Host 使用。provider 复核访问、快照与审批后调用 `reserve`。只有 `created` 为真时才能派发并调用 `attachJob`，重放沿用首次的发起人、会话和包摘要。空 job ID 表示尚未记录派发结果，恢复时需核对。进度和累计用量随 `progress` 一起提交，调用返回后才能用已提交的序号发通知。

`settle` 仅结算运行中的请求。编译成功时传入编译器版本，同一事务写入计划和全部镜头。阻塞报告可供审阅。原会话可用 `chains.adjustDurations` 调整本地预览，Host 核对分镜版本、原计划、画布和模型配置，再按镜号替换越界时长并重编。计划 ID 不变，逐镜结果和运行序号在同一事务提交，`hua/chains/plan-adjusted` 通知卡片重读。调整不改分镜文档、不调用模型，其他阻塞仍然生效。用 `outcome` 查询终态、候选与回执，运行中返回 `undefined`。损坏的记录或数据库异常会报 `HUA_CHAIN_OUTCOME_UNKNOWN`，须核对结果后再决定下一步。

应用前用 `beginApplication` 按运行与候选项登记，工作台必须传原工作台运行 ID。返回 `applied` 时直接使用原回执。新占位返回 `pending`，目标写入在事务外执行。成功后用该占位 ID 调用 `commitApplication`，回执按提交顺序返回。补记和读取回执时会核对可由冻结请求与候选确定的目标，包括文档追加版本、资产更新 ID，以及计划中逐镜身份和输入指纹。目标明确拒绝且没有写入时才调用 `releaseApplication`。结果不明或重启后先查 `pendingApplications`，结合冻结的请求、候选和发起人核对目标，再补记回执或释放占位。

## 链 job 与重启

工作台写作失败时，任务通知携带受控诊断键、原因和下一步。厂商返回的原始文本不进入通知。

Host 安装 `jobs` 后，插件提供仅供 Host 调用的 `ctx.chainJobs`。单链 provider 每次先复核作用域和资源访问权，新请求还须冻结输入并完成估算和审批。用 `run(input, binding)` 传入已批准的 `ChainInput`、绑定的 Session ID、币种和注册表。工具可传入 Agent 和工具调用标识，编译链须带实际编译器版本。此入口不直接暴露给 Remote。执行器调用模型仍须走 `callLoggedChainModel`，流和待执行项共用执行信号。

登记时 `status` 为 `running`，`stage` 为 `queued`，取得 Session job 后绑定 `jobId`。派发前中断的运行保留空 ID。执行器以 `progress(completed, usage, attempt)` 提交已完成项、累计用量和从 1 开始的尝试次数，修复时递增次数。

Host 用 `ctx.on('hua/chains/progress', listener)` 订阅 `ChainProgressEvent`，读取阶段、已完成项数、总项数和尝试次数。用 `ctx.on('hua/chains/settled', listener)` 订阅 `ChainSettledEvent`，读取终态和可选的结果类型或错误码。两类通知都在提交后发出，携带 `scope`、`runId` 和 `seq`。转发前复核作用域，按运行忽略旧序号，首次连接、跳号或重连时用 `get` 和 `outcome` 补读。遗失运行 ID 时用 `findByKey` 找回。

`cancel` 与 job 取消共用终态写入。首次提交后保留用量，迟到的结果和进度无效。Host 启动时在开放服务前将遗留运行记为 `interrupted`。已绑定 job 的中断会附 `HUA_CHAIN_OUTCOME_UNKNOWN` 诊断，账单可能包含尚未记录的用量。查询和同键重放均不会自动重发请求。

若取消落库失败，Host 仍中止执行并报告 `HUA_CHAIN_OUTCOME_UNKNOWN`，不会发送已取消通知。此时本机可能仍显示上次提交的进度，可在存储恢复后重新取消或由下次启动对账。

## 候选应用与回执恢复

首次应用按冻结输入核对 DOC 来源和保存目标、风格修订号、AST 清单及 GEN 能力。文档依据按实际读取顺序保留 ID 与版本，区间只用于读取。资产提取在派发前复核完整材料，报价时另存剧本与所引用风格的摘要及清单内每项的内容指纹。确认时复核该摘要，更新只比较选中项的原始指纹。旧运行只有整份摘要时仍须完整材料匹配。选中资产被修改或删除时返回 `HUA_CHAIN_STALE_INPUT`。输入过期时保留原候选供查看。

计划插入前，Host 复核分镜文档版本、视频参数、媒体绑定及目标画布授权。请求画幅优先于镜头画幅，报告时长优先于请求时长。模型下架时返回 `HUA_CHAIN_MODEL_UNAVAILABLE`。Host 的 `resolveBinding` 按当前镜头、生成节点、分集与媒体授权重新解析每个键，无法确认时返回 `undefined`。即使多个键合并到同一媒体槽，也须逐个匹配。有效计划只有在显式 `apply` 时交给 `insertPlan`，其节点映射和输入指纹随应用回执保存；重放返回原回执。目标写入后回执提交中断时，Host 只能依据唯一的镜头身份和输入指纹补记，无法唯一确认时保留待核对状态，不得重复插入。

持久 provider 使用 `applyStoredCandidate` 共用复核与目标写入编排。读取终态、加载冻结上下文或复核失败时释放本次占位。进入目标写入后如有异常，保留占位供核实。资产回执的引用键不能为空。冷启动时 `recoverStoredApplications` 把目标核验交给 Host，只允许唯一证明已提交的回执补记。新建文档没有可靠 ID 时须保持 pending 并报告结果未知，不得按标题和正文重建。

Host 的候选应用与重启补记共用插件提供的 `ctx.chainStore`。首次提交回执后发送 `hua/chains/applied`，携带作用域、运行 ID、提交序号、候选项键、目标 ID 和计划警告。回滚或重放不重复通知。

## 模型报价与审批

Host 用 `estimateChainRun` 计算同步费用上限。每个镜头或看片区间各计一次初始请求和至多 `maxRepairs` 次修复，其他链计一项。每次按 `maxInputTokens` 与 `maxTokens` 预留，输入取普通、缓存读写三者的最高价。Host 按模型路由提供每百万 token 单价，缺价报 `HUA_CHAIN_ESTIMATE_UNAVAILABLE`。

审批前用 `prepareChainQuote` 装配各项实际请求。Host 的 `inputTokens` 须覆盖协议、消息、附件和修复历史。审批展示 `estimate`、所选模型和待发送媒体区间，完整快照仅留在 Host。批准后保存 `digest`、币种和金额，`checkChainApproval` 复核当前授权与单价。摘要包括发起人、目标、会话、模型、实际材料和预算。报价时还没有 job，登记后只补运行 ID。

新请求以 `quote.input` 登记，`ChainJobBinding.model` 提供报价、Session、审批策略、用量记录和可选预览。传入的 `ctx` 来自已注入 `llm` 与 `sessions` 的 Host provider。登记前、写入 Session 前和确认落盘后均复核审批。已有运行仍按原键查询，不重发。Host 用 `recordUsage` 将单次实际调用交给 `@hua/usage`，同次调用的多条用量快照只取最后一条，推理 token 单列且不重复计费。缺少用量时累计 `unknownCalls` 并停止。

执行器对每项调用 `execution.model.streamChainText(unit)`，序号从零开始。返回正常结束的原文，执行器校验后才可提交候选。可修复时传入第二个参数作为诊断，调用会追加上一轮原文并重新核对输入上限。预览只携带运行 ID、工作项序号、尝试次数、可见增量和本次累计文本。模型 job 用实际累计用量提交进度与终态，执行器返回的估算不会覆盖账目。

派发时先将本次尝试计入 `unknownCalls`，收到用量后更新为已知费用。取消保留最后提交的计数并丢弃迟到的预览。每项必须取得完整输出后，模型 job 才能提交成功候选。已结束的 job 不能再发起修复。

## 输出解析、有限修复与失败分类

执行器使用 `jsonOutputParser` 做确定性输出校验：先剥离单个外层 JSON 代码块围栏与首尾不可见字符，再按 Zod 结构校验；必要时仅对 JSON Schema 明确拒绝 `null` 的可选字段将 `null` 还原为缺省，必填字段、可空字段、未声明类型限制的宽松字段与无法唯一归属的联合分支（含区分键缺失和必填可空分支）原样保留。语法与结构错误将修复所需的原始详情（`repairPath`、`repairMessage`）与可持久化诊断分开：仅受控文案和基于 schema 声明属性的安全定位路径写入终态记录，动态键名脱敏为 `<key>`，不回显原始 Zod 文案或输入片段。可选语义校验器可将问题区分为可纠正语义（`semantic`）或不可修复错误（`unrepairable`）。

`runChainOutput` 编排单工作项的生成、解析与有限修复循环，默认遵循报价冻结的 `model.limits.maxRepairs`（允许向下覆写，禁止超过报价上限）。仅 `format` 和 `semantic` 错误会经 `buildChainRepairPrompt` 构造定位明确的聚焦修复提示，并通过 `streamChainText(unit, repairRequest)` 追加原输出与修复指令写入 Session 后再派发，其余冻结输入不变。每次尝试均记录原输出、诊断和发起的修复请求。

`unrepairable` 错误、修复次数耗尽、超出预算或审批失效、流截断、模型不可用和取消均不继续修复。`classifyChainFailure` 与 `classifyLlmFailure` 将链错误、LLM 失败码和运行中止信号归类到终态状态、失败类别和可持久化诊断：仅以运行 `AbortSignal` 确认主动取消，且仅持久化白名单错误码和受控文案（不落盘原始供应商报错文本）；缺少用量确认的已派发调用始终保持 `HUA_CHAIN_OUTCOME_UNKNOWN`。失败时用 `toChainFailureCompletion` 返回终态，保留安全定位诊断、尝试次数和实际累计用量。

## style 链

`styleChain` 实现 `style`（对应 `style.bind` 提示词包）的单链提炼与局部修订，内置中英文系统协议和输出协议（`styleProtocols`），并复用 `runChainOutput` 做确定性 JSON 校验与有限修复。 运行快照从冻结请求读取修订依据版本 `styleBaseRev`，新增档案时省略。

- **空档案首次提炼**：请求不带 `current` 时，冻结输入阶段若域内已存在风格档案即提前报 `HUA_CHAIN_STALE_INPUT`；模型必须返回完整档案（`summary`、`image.prompt`、`video.prompt`，以及可选的 `image.negativePrompt`、`video.negativePrompt`、`referenceNotes`）。确认应用后以 `expectedRev: null` 保存为第 1 版。
- **已有档案局部修订**：请求携带 `current: { id, rev }` 时，执行器只读取报价时通过 `model.context(0)` 冻结的 `StyleProfile`，用 `parseStyleBindPatch` 解析差量并经 `applyStyleBindPatch` 按字段覆盖；省略字段原样保留，`negativePrompt: null` 显式清空避用元素，`referenceNotes` 整体替换；无实际字段变化（如返回 `{}` 或字段值均未变化）时保留原 `sourceText`、标记 `candidate.unchanged: true` 并附 `STYLE_NO_CHANGES` 诊断，确认应用时跳过写库并返回原 `{ id, rev }` 回执，不递增修订号也不使基于同版的其他有效候选过期。
- **冲突保护**：候选确认前 `revalidate` 核对当前域档案的 `id` 与 `rev`；若并发写入已产生新版本则报 `HUA_CHAIN_STALE_INPUT` 并释放占位。若并发修改恰好发生在 `revalidate` 与 `styleProfiles.save` 之间，原子修订冲突 `HUA_STYLE_PROFILE_REV_CONFLICT` 映射为 `HUA_CHAIN_WRITE_CONFLICT` 并释放占位，禁止覆盖新版本，原候选仍可通过 `outcome` 查看。

## 界面 Remote

Host 提供 `canvas` 和 `chains` 后，插件挂载 `chains` 命名空间。仅本机所有者可访问。文字创作面板按会话工作区读取和订阅本工作区的作品候选稿，不要求先建画布。其他面板请求通过画布服务双向核对主会话绑定。编译请求和计划应用另核对目标画布。服务提供方用传入的 UI 会话复核报价、审批并记录模型输入，继续负责域内资源授权。

会话工具卡片的 `watch` 和 `apply` 按运行 ID 核对运行所属会话、工具发起会话和原画布的作用域。切换画布后仍可在原卡片逐项采纳，采纳人记为用户。同图或同项目的其他会话不能代为读取或采纳。缺少画布 ID 的旧项目记录仍须核对主会话绑定。工作台运行沿用工作台的确认入口。

- `list` 返回目录。`estimate`、`run` 的 `input` 只含 `chain`、`locale`、`idempotencyKey` 和对应的 `intent`。不接收作用域、费用、审批、Agent 或发起人。
- `findByKey` 在当前域恢复运行，查无时返回 `null`。估价、运行和恢复均拒绝空串或全空白的幂等键，其他键按原文匹配。
- `get`、`outcome`、`cancel` 和 `apply` 按运行 ID 复核作用域。运行中 `outcome` 返回 `null`。确认时仅传 `selection`，发起人为当前用户。
- `watch(sessionId, runId)` 首次连接和重连返回 `{ run, outcome }`，后续按运行序号过滤通知，合并连续刷新。进度跳号或候选已应用时直接读取最新状态。断开订阅不取消运行。

## screenplay 链

工作台报价和派发时核对会话主画布、工具选中的画布或会话工作目录所属的工作区。链记录在 `basis.canvasId` 保存非主画布，在仅靠工作目录匹配时记录 `writingByCwd`。读取、后台结算、采纳和重启核对均复查派发时的目标和作用域，不随对话切换画布。主画布解绑、选中画布删除或原工作区不可用时停止对应核对。

`screenplayChain`（位于 `src/writing/screenplay/`，内置协议见 `screenplayProtocols`）从创作意图与可选原文、上一稿、承接稿生成纯 Markdown 剧本候选，可经 `ChainRegistry` 与 `@hua/prompt-packs` 的 `writing.screenplay` 模块完成三层提示词组装。

续写时 `writtenText` 含停下时的全部正文，包括最后一行。模型只交付后续文字。预览和候选共用 `joinWrittenText`，仅当回复开头逐字包含整段原文时去重。

输出经 `parseScreenplayOutput` 确定性校验并接入 `runChainOutput` 有限修复循环：仅剥离首尾不可见字符与单个外层 Markdown 代码围栏，拒绝空文本、未闭合或非协议围栏、JSON/XML 结构化包装、超过 `MAX_SCREENPLAY_CHARS`（50 万字符）的超长正文以及正文中的 `@ref` 标记。命中 `@ref` 时，持久化诊断仅保留受控文案，具体标记仅写入单轮修复提示。候选按与冻结输入和应用复核一致的顺序（原文、上一稿、承接稿）携带不含区间的 `basisRefs`，确认应用后经 DOC 新建或追加 `script` 版本；上游或目标文档版本变化时拒绝写入并保留原候选。

## 内置链模块

### `shots_compile`

按分辨率和任务模式冻结模型的可选秒数，逐镜区分普通输入和参考图。仅支持自动时长的模式拒绝指定秒数。画布设置的参考时长不参与逐镜编译。

`shotsCompileChain` 按报价拆出的单个 `shotId` 请求读取冻结的 storyboard 版本。模型只返回该镜头的制作协议，执行器保留源分镜的显式首帧和时长，然后将生成正文交给 `@hua/compiler` 的 `compilePlanGraph`。编译器只使用输入快照中的资产、上传引用、风格和模型参数，返回带逐镜报告、输入指纹和阻塞项的 `PlanGraph`。该链不会写入画布，计划确认由 CNV 负责。

请求可用 `edits` 按选中镜号锁定 `body` 或 `firstFrame`，其中 `firstFrame: null` 表示移除首帧。接续镜头须一同选中前驱。整组选镜共用一次冻结的分镜、资产、媒体、风格和模型配置。每次模型调用只附当前镜号的手改描述，按请求顺序计费和报告进度，计划按文档顺序生成。Host 可通过 `ChainInputServices.shotResources` 提供已授权的声音、分集绑定、上传类型与按模型配置限制的模式和时长。旧请求的 `episodeId` 仍可读取，新增节点直接放在目标画布。应用时通过同一读取器复核模型组合限制。未提供时按 GEN 公开能力和时长参数编译，仅将媒体读取器返回的图片作为上传图片。

### `assets_extract`

`assetsExtractChain` 导出可直接装配到 `ChainRegistry` 的资产抽取模块，内置双语系统协议与输出协议（`assetsExtractProtocols`），结合 `@hua/prompt-packs` 的 `assets.extract` 模块完成三层提示词组装。执行器从冻结的 `ChainContext` 读取剧本正文与当前域 AST 清单摘要（`assetInventory`），通过 `runChainOutput` 校验 JSON 结构、身份唯一性、类别与名称冲突、状态继承无环性与原文依据，过滤未变化的已有资产，仅输出新增（`createOnly: true`）或变更（带真实 `AssetId` 与已有父变体 `VariantId`）的 `AssetCandidate` 列表及 `ASSET_UNRESOLVED` 诊断，不提前推测新资产的引用键，也不在执行阶段写入 AST。

确认阶段只允许按 `{ kind: 'asset', itemId }` 逐项应用：仅确认项经 `storyAssets.upsert` 写入并返回 AST 实际分配的 `refKey`，未确认项保持未写入，同项重放直接返回原回执且不重复创建。若新增项在确认前与域内已有同类同名资产冲突，`storyAssets.upsert` 抛出 `HUA_ASSET_CONFLICT` 且 `applyStoredCandidate` 释放本次占位，消除冲突后可重试同项。

## 分镜链与固定读写格式

`storyboardChain` 对应 `writing.storyboard`，提供中英文内置协议 `storyboardProtocols` 与执行器 `executeStoryboardChain`。固定分镜格式按块组织：`#shot <正整数序号> [sh_xxxx]`（可选 `- <标题>`）、`duration: <n>s`、可选 `continues: sh_xxxx | <接续依据>`、可选 `source: <来源>`、`---`、正文提示词及可选 `--- keyframe ---` 首帧提示词分段。

`parseStoryboardDocument` 与 `formatStoryboardDocument` 负责分镜文档的解析与规范化写回，保留镜号、时长、接续、来源与提示词，输出可被 `@hua/compiler` 的 `parseShotText` 直接消费。手改稿往返通过 `repairStoryboardShotIds`、`ensureStoryboardShotIds`、`renumberStoryboardShots`、`replaceStoryboardShot`、`insertStoryboardShot`、`removeStoryboardShots` 和 `mergeStoryboardByShotId` 维护稳定镜号与位置顺序。

执行期 `parseStoryboardOutput` 严格拒绝空正文、非协议包装、重复显示镜号、重复稳定镜号、缺失或非正整数秒时长、缺失/后向/成环接续及资产清单外的 `@ref`，可纠正问题交由 `runChainOutput` 有限修复循环处理。成功候选携带规范化文本、结构化镜头列表与按请求顺序冻结的 `basisRefs`（剧本及可选草稿），应用前复核上游版本、资产清单、风格修订号与目标文档预期版本，确认后写入 DOC 的 `storyboard` 文档版本。

## watch 链

`watchChain` / `createWatchChain`（位于 `src/production/watch/`，内置协议见 `watchProtocols`）移植 mina `production.watch` 的直接视觉观察与有序并发逻辑，可经 `ChainRegistry` 与 `@hua/prompt-packs` 的 `production.watch` 模块完成三层提示词组装。

预检在派发前执行：`prepareChainInput`、`prepareChainQuote` 与 `createWatchMediaReader` 按顺序校验模型视觉模态（缺 `image` 模态报 `HUA_CHAIN_MODEL_UNAVAILABLE`，禁止按对照文本臆测画面）、区间语法与时长预算、作用域媒体授权（先于读取媒体库，未授权报 `HUA_CHAIN_FORBIDDEN` 不泄露跨作用域存在性）、媒体就绪状态及实际时长边界（越界报 `HUA_CHAIN_INVALID_INPUT`，不静默截断到末帧），并将采样帧持久化为可经 Session 冷恢复的图片附件块；若 `readMedia` 未返回任何图片块则报 `HUA_CHAIN_MEDIA_UNAVAILABLE`。

执行器通过 `inOrder` 按 Host 配置的分段并发度（默认 `WATCH_CONCURRENCY = 3`）并发执行各区间的 `runChainOutput` 校验与修复，始终按输入区间顺序产出 `WatchObservation`（携带媒体 ID、毫秒区间、观察、匹配、差异与未知项）；识别 `NO_MEDIA_RECEIVED` / `NO_VIDEO_RECEIVED` 为不可修复的 `HUA_CHAIN_MEDIA_UNAVAILABLE` 并停止派发后续分段，取消信号同样中止在途分段并阻止新段派发。看片报告只读（`application: 'none'`），`apply` 与 `beginApplication` 均拒绝写入。

## review 链

`reviewChain` 使用 `reviewProtocols` 和 `production.review` 提示词包。报价时一次读取指定版本分镜和同域成功候选，按请求镜号拆分。计划按文档 ID 和稳定镜号匹配，可对照生成描述、时长、接续和编译诊断。参考镜号只说明分镜指定的对照范围，不提供参考画面。

分镜只在请求的读取范围内逐镜定位。重复镜号、空正文或正文混入其他镜头时，跳过受影响的镜头。前驱不在片段内时，仍审阅本镜并将接续列为无法判断项。

看片区间没有结构化镜号。先按观察正文定位区间，再逐条核对匹配项、差异和未知项的镜号。多镜审阅要求正文和采用的每个条目都唯一指向当前镜头。单镜审阅也可使用未标镜号的内容。报告保留源时间和本镜的看片未知项，不重新读取媒体。

无法定位分镜或没有可归属证据时，Host 直接填写无法判断项，该镜不调用模型。其余镜头逐一核对返回镜号和依据原文，依据为空时只允许列出无法判断项。输出修复耗尽后不发布部分报告。成功的 `ShotReview` 按请求顺序返回，应用请求报 `HUA_CHAIN_FORBIDDEN`。

`localChains` 按目录顺序加载七个真实执行器。分镜预览直接使用 DOC 中的正文、首帧和时长，按镜号覆盖手改字段。需要模型补写时另行报价和审批，两条路径共用选镜、引用解析、能力检查及逐镜报告。

`hua-base` 装配风格档案与链插件。参考片面板通过 `chains.estimate/run/watch` 预览已存分镜，工具通过 `ctx.chainPreview.preview` 获取同一计划的运行 ID 和计划 ID。预览在单个 SQLite 事务内提交，费用与模型调用数为零，保留可审阅的阻塞项。仅在明确应用计划时调用 `canvas.insertPlan`，首次应用前按登记的摘要复核材料与画布指纹，旧记录缺少摘要时须重新预览。草稿与模型运行不能复用同一幂等键。

Host 单独提供 `ChainPreview`、`ChainSpend` 与 `PlaybookChainHost`（`ctx.playbookChains`），三个服务均不经 Remote 暴露。`@hua/playbooks` 通过 `ctx.playbookChains` 同步估算 `screenplay` 单步上限、以工作台运行 ID 登记后台链 job 并独占确认剧本候选；冷启动提供服务前先补记证据确凿的待决应用回执。模型调用通过 `ctx.chainSpend.prepareSpend` 报价，`chain_run` 审批后用同一摘要派发。`hua-chains` 的 `routes` 保留为显式覆盖（如 mock 路由）；未命中 `routes` 时统一通过 `@hua/connections` 解析当前对话模型的单价（用户本机保存价格优先于内置目录非零价格；目录零价格视为未知，仅用户显式填 `0` 为免费）与 `ctx.llm.resolveModelInfo` 的上下文和输出上限，视觉能力取模型的 `image` 模态并使用经校验的 `vision` 默认抽帧与每图 token 预算。修改本机模型价格后旧报价立即失效，缺少价格或上限时报携带模型标识 `model` 的 `HUA_CHAIN_ESTIMATE_UNAVAILABLE`，本地预览仍可用。

分镜和镜头制作链根据请求冻结的清单把模型回复中的 `@名称` 转回稳定资产键，再校验引用和编译。跨类型重名时要求补充类型。
