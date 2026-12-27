# @hua/reference-video-local

参考片分析与本地合成共用 `compose` 重启阻止原因。排队、运行中和正在取消的分析均计入，取消时等迟到响应的用量处理完毕、状态转为终态后放行。

Host 插件在同一个 hua.db 上登记迁移 `reference_video`、备份实体 `reference_videos` 和 MED 的可备份 owner `reference_video`。数据库模块名只允许小写字母、数字与下划线。

排队、运行中和正在取消的分析从 `reference_runs` 读取报价。每批发送前用原请求键复核，自己的预留只计一次。终态与实收同时提交，费用未知时继续保留尚未入账的差额。

绑定保存原片 ID、SHA-256 和时长，原件由 MED 管理。已采纳分镜随 DOC 版本备份。运行、请求键与候选仅在本机的 `reference_runs` 中保存。

`createReferenceStorage(ctx, access)` 供 Host 组合服务使用。每次调用从 `access.current()` 取得可信作用域，`canReadMedia` 判定媒体授权，与原件是否已下载分开。原件暂缺时绑定标记 `previewAvailable: false`。新绑定只接受 MED 已探测出视频画面和正时长的可读文件。

同文档同源重试不重复引用。换源前先解除，排队、运行中或正在取消时拒绝解除。解除仅写绑定和媒体引用的墓碑并清空本机候选，保留请求记录及 DOC 历史。只有提交成功且绑定发生变化时才发出 `hua/reference/changed`。

面板独立读取运行摘要和候选。正文无法按 REF 格式解析时单独提示并保留原稿，仍可查看进度和取消。

`read` 读取 DOC 当前版本和最近运行摘要。支持空正文、REF-1 镜头 JSON 数组及带 REF 来源的 CHN 分镜。CHN 的 `source` 行保存原片毫秒区间、帧和局限，生成时长按最近整秒且至少一秒写入。正文按景别、运镜、动作、转场、引用、视频提示词排列，图片提示词写入首帧段。无法无损重建的正文报 `HUA_REF_INVALID_SHOT`，`StoryboardReadError.line` 从 1 开始计数。来源和引用解析失败时保留镜号，行号指向原文中的对应字段，计入多行正文和镜间空行。指定 `runId` 时只读该绑定下对应的候选，`candidate_json` 格式为 `{ version: 1, shots: Shot[], limitations: string[] }`。尚未分配 job ID 的运行暂不返回摘要，指定读取时报 `HUA_REF_BUSY`。

每个存储实例的分页读取器只缓存最近一份正文的解析结果，文档 ID、版本和内容一致时复用。每次读取仍检查绑定、时间线和运行状态，返回独立的镜头副本。按镜号读取只返回一镜。翻页游标分别绑定 DOC 版本或运行 ID 和进度序号，跨绑定、跨来源或过期游标报 `HUA_REF_INVALID_RANGE`，从首页重读。

## 区间采样与本地预览

`createReferenceStorage(ctx, access, options)` 的第三个参数可选。Host 在创建时校验 `maxDurationMs`（默认 120000）和 `maxFrames`（默认 48）。`sample(id, { startMs, endMs })` 只接受原片内的整数毫秒半开区间。越界报 `HUA_REF_INVALID_RANGE`，超过时长预算报 `HUA_REF_INPUT_LIMIT`。

MED 探测原件后，Host 用本地 FFmpeg 读取选段的显示时间。等距目标包含起点和末端最后一毫秒，按当时正在显示的帧去重，起点前已经开始的帧由段内首帧替代。按实际时间逐帧调用 MED 的 `frames` 派生，重叠选段共用缓存。无法解码的帧计入漏采提示，全段无可用帧时报 `HUA_REF_SAMPLE_FAILED`。

采样开始和替换缓存前均检查同一绑定的作业。排队、运行或取消中返回 `HUA_REF_BUSY`，保留已审批采样。Host 每个绑定仅保留最近一次成功采样的时间、摘要与凭据。相同区间和帧摘要复用采样 ID。换区间或换帧后旧预览失效，后续审批应绑定新采样。`preview(id, frame.preview)` 重新鉴权并核验摘要，返回的 PNG 仅用于 Host 本地预览。采样结果不含路径或字节，采样与预览均无模型调用和网络传输。

## 视觉报价

Host 通过 `currentSample(id, sampleId)` 鉴权并读取当前绑定和采样的独立副本。`VisionRoute` 由 Host 按模型键提供，包含已解析的连接和模型能力、单批图片数、输出上限、单图与消息开销的 token 上界、币种和每百万输入与输出 token 的单价。文字按 UTF-8 字节数保守计入，消息开销应覆盖提供方附加格式。未知能力、未声明上下文或价格不可用时停止。

相邻批共享一帧，报价按实际发送次数计图文和每批最大输出，逐批向上取到币种小数点后六位。指纹绑定原件、选段、采样、逐批时间与摘要、模型路由、价格、输出上限和完整提示词。侧重按集合处理。

模型按批返回 `cuts` JSON，每项描述 `timeMs` 起始的镜头。`mergeVisionBatches` 校验 JSON 字段、批内采样时间与升序，跨批共享帧上的相同切点按时间去重，并生成连续的半开镜头区间。模型无法输出采样列表以外的时间。短于 400 毫秒的相邻切点附快切检查提示。失败批次以时间缺口保留在预览结果中，任何缺口都会令 `adoptable` 为 `false`，不能整批采纳。

## 审批、派发与回放

`createReferenceVision(ctx, storage, resolve)` 复用同一 Host 的 `attachments`、`llm`、`sessions` 和 `huaPolicy`。同步的 `resolve(modelKey)` 返回当前 `VisionRoute` 快照。图片数受模型和附件服务两处上限约束，`estimate(input)` 只读取采样摘要和快照。

运行层完成请求键去重后，对新运行调用 `prepare(session, input, key, approval)`。只传入可信 Host 审批流程签发的单次批准，拒绝传 `null`，不能接受客户端自报的批准。会话、请求键、输入指纹与预算必须匹配，且会话策略仍有余额。返回的 `total` 是批数，逐次消费 `sendNext(signal)` 返回的模型流。禁止并发消费，同一批一经派发即扣除该批上限，流中断也不重发。

每批重新核对当前采样、指纹和可用额度，借助 `llm.prepareCall` 把实时视觉能力、上下文和派发锁定到同一连接。只把通过 SHA-256 校验的 PNG 交给 `attachments.saveImages`。Session 事件 `hua/reference-request` 保存审批、从零开始的批号、逐帧时间与摘要、模型配置、完整文字和持久附件引用。刷盘后再次检查授权与预算才派发，日志失败报 `HUA_REF_LOG_FAILED`。记录表示准备发送，不能单凭它判定已计费。冷启动通过 `readVisionRequests(session)` 和 `attachments.readImage` 回放，不依赖抽帧缓存，不重发请求。

## 运行编排、取消、防重与启动对账

`createReferenceAnalysis(ctx, host, storage, access, resolve, options)` 提供视觉分析的运行编排入口（`estimate`、`analyze`、`cancel`、`getRun`、`findRunByKey`、`reconcile`、`dispose`）。启动时自动对账 `reference_runs` 中无进程内可接管 job 的未终结运行：一律标为 `interrupted`，若 `pending_batch` 非空（请求已发出而响应未落库）同时标出 `HUA_REF_OUTCOME_UNKNOWN` 与 `unknownSpend: true`，不自动重发。

`analyze(input, key, approval)` 在当前可信作用域内按 `(scope_kind, scope_id, request_key)` 去重：等价侧重且审批与原会话一致时返回原运行，异参报 `HUA_REF_KEY_CONFLICT`（优先于 `HUA_REF_BUSY`）。新请求先完成审批与预算校验，再于 SQLite 登记 `queued`，随后通过 `ctx.jobs.start`（`kind: 'hua-reference'`）登记并异步串行派发各批。

每批在派发模型流前于 SQLite 记下 `pending_batch`，流结束后按 `parseVisionBatchReply` 解析并校验本批切点，再调用 `mergeVisionBatches` 合并为半开分镜并写入 `candidate_json`，通过 `hua/reference/progress` 按单调 `seq` 发布进度与终态。坏批次保留已成功批次的预览缺口并将运行标为 `failed`（`HUA_REF_INVALID_OUTPUT`），流中断或无确认回执标为 `HUA_REF_OUTCOME_UNKNOWN` 并立即停止后续批次。`cancel(runId)` 幂等标记 `cancelling`、通知 job 并阻止后续批次；迟到响应不得发布为成功或写入候选，但仍核对并记录已用额度。

配置 `options.accounting` 后，登记运行时将已审批的额度来源写入 `input_json`。对已派发的运行，终态写事务从运行记录读取会话、模型、额度来源和用量，调用 `record` 同步入账。旧记录缺少额度来源时跳过入账。

## 逐镜改稿与提交

Host 先调用 `previewSave(id, expectedVersion, edits)`，按镜号展示 `changes` 中的 `before` 和 `after`。只有本绑定的成功运行可按镜采纳。采纳与手动添加都只插入，遇到重复镜号或区间重叠时整批停止。调整分界与合并要求前后两镜首尾相接。按半开区间重分帧，拆分保留左镜号，合并沿用首镜描述与提示词、末镜转场，并合并引用和局限。可在同批用 `update` 明确修改首镜字段。

`update` 省略 `imagePrompt` 时沿用原首帧提示词，显式传入空字符串或 `undefined` 时清除。预览差异和保存正文都省略空首帧，非空提示词必须能原样回读。

`refs` 可以保留角色文字、替换成带 @ 的规范资产键，或用空数组清除。描述和提示词内的资产引用也要通过 `ctx.storyAssets.resolveRef` 在当前项目或画布内解析。保存时重新校验整稿，失效引用须先修正。

确认后用同一批操作调用 `save(id, expectedVersion, edits, author)`。只向 DOC 追加一次版本，沿用原有文档依据。原版本过期时返回 `HUA_DOC_VERSION_CONFLICT`，重新读取并核对差异。若响应丢失，用 `findSavedVersion(id, expectedVersion, preview.content, author)` 对照 DOC 历史中紧随预期版本的作者和全文，即使已有人继续修改也能读取匹配稿。未匹配时返回 `undefined`，不自动重提。

## 参考片面板

`reference` Controller 仅接受本机所有者请求。工具 Host 用同一主会话解析当前画布、项目和可见媒体，面板和工具共用采样缓存、作业与用量。每批候选的画面风格、结构、叙事与出场摘要按顺序去重合并。readBrief 将手改覆盖到最近成功候选上，saveBrief 按绑定版本和成功运行 ID 校验后仅保存改动字段，与分镜版本独立。旧候选的摘要留空。界面读取最近一次运行和候选镜头摘要，断开连接不会触发取消。

编辑器通过 readEditor 读取完整 DOC 镜头与版本。空稿只采用最近一次成功运行的候选作为初值。previewSave 返回逐镜差异与拆合后的镜号，save 以本人身份按同一版本重验后提交。
