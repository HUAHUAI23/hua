# @hua/generation

GEN 提供图片、视频和音频生成的 Host 服务定义。它维护 `ModelSpec` 与 caller 注册表，解析参数默认值，检查媒体能力，计算估价，并把已验证任务交给选定的连接。

## 边界

- `ModelSpec` 只描述模型语义，不执行网络请求。
- caller 通过 `@hua/provider-callers` 的注入式 HTTP transport 发起请求。
- `submissionRejected` 表示适配器已确认整单被拒。只有同时满足该条件和 HTTP 429 限流的可重试错误才会转为 `RetryableSubmissionRejection`，允许任务队列换线。
- `submit` 将路由的 `baseUrl`、`taskId`、`submissionToken` 和 `signal` 传给 caller。自备密钥路由的 `beforeStart` 仅在模型、媒体和调用器检查通过后、调用 `start` 前同步触发。任务 ID 与提交 token 不会自动写入 HTTP 请求，路由仅在 Host 内用于本次操作。
- `hua-cloud` 网关连接使用统一的媒体协议，模型的 `apiFormats` 仍约束自备密钥连接。只有网关 caller 能收到本次提交的 `cloudInputs`，用于按槽位读取原件、等待审批复核和上传 ID 落库 或沿用原键已有的输入 ID。
- `generation` Typert namespace 暴露安全的模型列表与单模型公开能力信息，不暴露 ModelSpec 的 schema、闭包或 caller。
- caller 仅在上游明确拒收且可重试时抛出 `RetryableSubmissionRejection`。普通 `HUA_GEN_PROVIDER_RETRYABLE` 允许重试幂等查询，提交时无法据此判断是否受理。
- 真实模式的 BYOK 任务由 Host 按次注入 `resolveMedia`。声明了 `referenceVideoRequiresHttps` 的模型通过 `hua/generation/can-relay-video` 在估价审批前检查是否有可用的参考视频中转，提交时再次检查。手动运行节点或向下重跑时，网关保留 `HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS`，画布提示参考视频只接受公网 HTTPS 地址。
- `validate(draft, 'recovery')` 用于查询已有提交和取回结果，保留模型、参数与媒体规格检查，跳过当前中转预检。排队任务和重新生成仍使用默认校验。
- 持久任务、轮询恢复、结果下载和媒体入库由 TSK 与 MED 负责。
- 生成不经过 `ctx.llm`，也不注册 Agent 工具或 UI。

## 从画布创建草稿

助手只继承画布选择的模型、分辨率与比例。换模型时先用原模型尺寸表解析分辨率和比例，再映射到目标模型的字段。视频时长取自模型选项或参数范围，并按分辨率、任务模式和参考图取交集。自动值 `-1` 与可选秒数分别处理。

人和 Agent 共用 `ctx.generation.fromCanvasNode(canvasId, nodeId)`。它读取一次画布，以生图节点的 prompt 为准，按 order 解析媒体库对象、上传图片和上游已选输出。缺失的可选输入跳过，必填输入缺失、未选模型或提示词为空时报 `HUA_GEN_INVALID_CONFIG`。节点不存在沿用 `HUA_CANVAS_NODE_NOT_FOUND`，非生图节点、非图片模型和视频输入报 `HUA_GEN_UNSUPPORTED`。未挂载画布服务时报 `HUA_GEN_CANVAS_UNAVAILABLE`。

返回值是通过 ModelSpec 校验的原始草稿，保留模型转换前的字段，供 `validate` 后估价和 `genTasks.create` 共用。调用方另传带发起人信息的 `canvas_node` 来源，审批和提交之间不重读节点。

## 按计费来源报价

`ctx.generation.quote(task, source, signal)` 给出审批和任务保存所用的报价。自备密钥返回与 `estimate` 相同的本地参考价。云端向 `registerCloudQuoter` 注册的服务免费询价，返回额度、所选规格、价格版本、账号环境与截止时间，不改用另一来源。没有注册询价服务时报 `HUA_GEN_CONNECTION_MISSING`，其他失败以 `CloudQuoteError` 给出可直接展示的处理方式。

`ModelSpec.priceParams` 列出影响单价的提交参数，如 `resolution`。`priceSpec(task)` 从实际提交的参数读取这些值，提示词不进入规格。

审批时保存报价，原报价过期只触发免费重新询价；提交前重新询价，再用 `quoteStillValid(approved, current)` 比较。新报价须尚未过期，账号、环境、价格版本、计量项与规格须与获批时相同，且云端金额不高于获批上限（自备密钥金额须一致），否则返回 false，调用方须重新确认。`taskQuote(approved, current)` 在临时降价时沿用最新报价的计价字段与有效期并保留获批金额上限。

## 扩展

已有模型的中转渠道通过 `models.registerFormat` 临时扩展可用报文格式。停用渠道时同时释放格式与调用器，原厂商继续拥有唯一的模型定义。

厂商插件通过 `ctx.connections.registerGenerationVendor` 注册 `ModelSpec` 与 `ModelCaller`，公共目录随插件启停更新。`ctx.generation.validate` 的结果可直接交给 TSK 保存和提交。

直接模式的云端请求只取得账号绑定。未报价记录带有 direct 标记，金额占位值不表示免费或实际费用。

引用已标注的上传图片时默认使用原图，手动选用标注版本后使用该版本。

`GenerationTaskDraft.realPersonMode` 是由任务服务执行的视频输入要求。它保留在审批与持久化草稿内，不传入厂商模型参数。
