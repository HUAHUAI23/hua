# @hua/generation-openai-images

对应 GEN-1 目录的 `image/openai/gpt-image-1` 和 `openai-images`。支持同步文生图和最多 16 张参考图的图片编辑，每次一张 PNG。参数为必填的 `prompt`、`size`（默认 `1024x1024`）和 `quality`（默认 `medium`）。估价只含输出图片，不含提示词和参考图输入用量。

[OpenAI 模型页](https://developers.openai.com/api/docs/models/gpt-image-1)已标记该型号停用。开发时使用 mock，接入官方服务前需更新目录、规格与价格。

在 `@hua/generation` 和 `@hua/connections` 之后挂载此插件。插件通过 `ctx.connections.registerGenerationVendor` 一次注册厂商、模型、调用器、连接测试和中转路径。默认和 `HUA_MODEL_MODE=mock` 均返回固定 PNG，不读密钥、不使用外部 transport。只有显式选择 `real` 才通过注入的 transport 调用选定的 BYOK 连接。连接的 HTTPS 基址可为站点根（补 `/v1`）或带版本的 API 根。提交方用 `ctx.generationRouteResolver.resolve` 解析连接快照。adapter 使用路由的 `baseUrl` 和已绑定鉴权的 transport，不再接触密钥。

有参考图时调用 [Images 编辑接口](https://developers.openai.com/api/reference/resources/images/methods/edit)，按输入顺序提交 multipart 的 `image[]`，文件名不含本地路径或对象 ID。无参考图时仍用 JSON 提交。

[Images 接口](https://developers.openai.com/api/reference/resources/images/methods/generate)的 `b64_json` 作为 PNG data URL 返回给 TSK。消费方应将解码后的流交给 MED 的 `importStream`，避免在日志或 Session 中保存图片正文。只有完整的请求级错误与 HTTP 状态一致才能确认拒收，其中 HTTP 429 限流可切换同来源连接。错误与图片、任务号或用量并存，回执不完整，或发生传输故障时，提交结果保持未知，须先核实结果和费用。取消抛出 `AbortError`。
