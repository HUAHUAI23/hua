# @hua/provider-callers

本包定义桌面 Host 与云端网关共享的运行时中立厂商 caller 契约与实现。caller 接收 `ProviderCallContext`，通过调用方注入的 Fetch 兼容 `HttpTransport` 发起请求，输入媒体通过可选 `resolveMedia` 回调解析为 HTTPS 或 data URL，不依赖 Node 或 Bun 专有 API。

- 核心契约：`ApiFormat`、`HttpTransport`、`ProviderCallContext`（支持固化的 `cloudAccountId` 与 `cloudEnvironment`）、`ProviderTask`、`ProviderStart`、`ProviderPoll`（含 `cancelled` 终态、`cancelPending` 与 `reconciling` 标记，不把已取消当作生成失败）、`ProviderOutput`（含 `slot` 与 `sha256` 校验摘要）、`ModelCaller`。
- 错误归一：`ProviderCallerError` 将配置校验、连接缺失、不支持参数、4xx 永久错误、408/429/5xx 可重试错误统一归一为 `HUA_GEN_*`，取消传播标准 `AbortError`，不泄漏密钥或上游原文。
- Google 生图只有在回执明确拒绝整单时才允许重新申请审批。候选或预测项被过滤时不暴露对应图片。没有可用图片时，含候选、任务号或无法识别字段的回执一律保留为结果未知，即使每项都带过滤原因。助手须提示用户可能已扣费，先核实结果，不能直接重试。
- 火山 Ark Seedream 生图在各 HTTP 状态下都须确认整单被拒绝，助手才能重新申请审批。只接受完整且与状态码相符的参数、鉴权、限流或内容审核错误。错误回执含任务号、用量、逐图结果或未知字段，或响应不完整时，均保留为结果未知。即使所有图片都标记为拒绝，也不能据此重新提交。只有明确限流的 HTTP 429 才能触发自动重试。
- Seedance 首次提交只在完整错误与 HTTP 状态一致且明确拒绝整单时标记 `submissionRejected`。任务号、用量或产物与错误并存时提交结果未知。轮询失败或过期回执含产物时，助手不能重提。
- Veo 首次提交只在明确受理前整单拒绝时允许重提。HTTP 错误带有操作名、错误与视频产物并存且缺少操作名，或无法确认整单拒绝时，提交结果保持未知。仅有 HTTP 429 不会触发自动换线。
- Veo 轮询只在操作名匹配且有明确错误或过滤结果时返回失败回执。错名、缺失产物或无效下载地址会抛出轮询错误，不能据此确认原任务失败。
- 火山 Ark Seedream 图片 caller：`createVolcengineArkSeedreamProCaller`（`doubao-seedream-5-0-pro-260628`）、`createVolcengineArkSeedream55Caller`（`doubao-seedream-5-5-261028`）与 `createVolcengineArkSeedreamCallers`，覆盖文生图、图生图、透明背景编辑与图层拆分。`validate` 不解析媒体、不发请求，只报告 `start` 会拒绝的任务，云端网关在冻结额度前调用。包内不含认证凭据读取与重试调度策略。
- 火山 Ark Seedance 视频 caller：`VolcengineArkSeedanceCaller` 与 `VOLCENGINE_SEEDANCE_KEYS`（1.5 Pro、2.0、2.0 Fast、2.0 mini、2.5、2.5 Flash），参考视频只接受 HTTPS 地址，图片和音频也可用对应类型的 data URL。已备案图片可用 `asset://<id>`，不接受空 ID、路径或查询参数。支持 `validate` 提交前同步校验时长、分辨率与媒体槽位约束，支持通过 `upstreamModel` 映射渠道模型别名，并在上游失败异常中附带 `statusCode`、`providerCode` 与 `retryAfterMs`。
- Ark Seedance 视频轮询在核对任务 ID 后保留厂商明确返回的 `cancelled`。删除排队任务后若确认请求中断，后续轮询仍能确认取消。
- Ark 的图片返回、视频提交与轮询都用结构化错误码区分内容拒绝（`HUA_GEN_CONTENT_REJECTED`）和真人素材拒绝（`HUA_GEN_REAL_PERSON_REJECTED`）。任务和画布仅接收稳定类别。普通失败仍允许在节点上重试。

`ProviderCallContext.settings` 只包含连接声明的普通配置。认证交给 Host 提供的 transport。
