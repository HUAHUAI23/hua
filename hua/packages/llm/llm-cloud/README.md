# @hua/llm-cloud

向 `ctx.llm` 注册 `hua-cloud` 对话 adapter（CLD-CLIENT §2、§3.4、§8）。

- `providerRetryPolicy('hua-cloud')` 固定返回 `maxRetries: 0`，禁止外层重试插件在缺帧、中断或已受理后自动重发整轮付费调用。
- `listModels('hua-cloud')` 免费读取已验签目录中的对话模型；`prepareCall` 固化本次请求时的付费来源（必须为 `cloud`）、模型、只读云端连接和在线 `AccountBinding`。
- 当前只支持文字输入：模型目录固定声明 `inputModalities: ['text']`，图片由 `ctx.llm` 替换为文字说明。序列化时仍遇到图片或文件内容块则抛出 `UNSUPPORTED_CONTENT`，不生成调用键，也不发出付费请求。
- `stream` 为每次显式发起创建新的 UUIDv7 `Idempotency-Key`，附带应用归因头调用 `POST /v1/chat/completions`。按顺序解析跨包 SSE 的文本增量、工具调用增量、结束原因与最终 `usage`（续片中为空串或 null 的工具 `id`、`name` 视为未提供，沿用首片的值），记录 `X-Hua-Call-Id`，仅在收到结束原因和 `[DONE]` 后正常收尾。提前断流或收到网关脱敏错误帧时返回对应 `HUA_GW_*` 错误码，不自动重放消息正文。
- `inspectCall(idempotencyKey, signal)` 按原键免费调用 `GET /v1/chat/calls/:key` 核对冻结、实扣或释放状态（即使未收到首帧也适用），并发出 `hua/cloud/billing-changed`。
- 测试与 mock 模式使用 `FakeCloudChatGateway` 与 `createFakeCloudLlmSetup`，在内存中验证跨包 SSE、工具增量、同键禁止重放（`HUA_GW_STREAM_NOT_REPLAYABLE`）、异参冲突（`HUA_GW_KEY_CONFLICT`）、断流按键查账与账号隔离。
