# @hua/llm-cloud

向 `ctx.llm` 注册 `hua-cloud` 对话 adapter（CLD-CLIENT §2、§3.4、§8）。

- `providerRetryPolicy('hua-cloud')` 固定返回 `maxRetries: 0`，禁止外层重试插件在缺帧、中断或已受理后自动重发整轮付费调用。
- `listModels('hua-cloud')` 免费读取已验签目录中的对话模型；`prepareCall` 固化本次请求时的付费来源（必须为 `cloud`）、模型、只读云端连接和在线 `AccountBinding`。
- 产品 profile 在真实模式（`HUA_MODEL_MODE=real`）启用 `useHostCatalog`，由 `huaCatalog` 和登录状态更新三类只读连接。只有选择云端对话时才向助手和界面列出云端对话模型。独立装配时执行 `ctx.plugin(llmCloud, { catalog })`，`catalog` 与 `provideCloudConnections` 使用同一份已验签目录，缺少时启动失败。目录更新后替换模型列表并发出 `llm/models-updated`。对话模型的字段见 `src/catalog.ts`，内容不符时保留上一份列表并记录警告。其他模式使用内存 fake，不访问网关。
- 目录条目带 `images`（`maxImages`、`maxEdge`、`maxBytes`）的模型声明图片输入，其余模型只声明文字，并带「不支持看图」标签供选择器显示。纯文字模型的图片由 `ctx.llm` 替换为文字说明。
- 图片经 `ctx.attachments` 按模型上限缩放后以 `image_url` 内联发送，保持图文顺序。工具结果中的图片集中放在这组结果之后的一条 user 消息中。张数超限时抛出 `IMAGE_OFFLOAD_REQUIRED`，由 `dsh-compaction-image-offload` 移出旧图后重试。
- 无法发送的内容、缺少附件服务或图片读取失败都在生成调用键之前报错，不发出付费请求。
- `stream` 为每次显式发起创建新的 UUIDv7 `Idempotency-Key`，附带应用归因头调用 `POST /v1/chat/completions`，记录 `X-Hua-Call-Id`。不支持停止序列，发送前报 `UNSUPPORTED_OPTION`。
- SSE 用 `eventsource-parser` 分帧，支持 LF、CRLF 和任意位置的跨块切分。文本增量、工具调用增量、结束原因与最终 `usage` 按顺序转发。续片中为空串或 null 的工具 `id`、`name` 视为未提供，沿用首片的值。收到结束原因和 `[DONE]` 才算完成。出错、取消或调用方不再读取时取消响应体。
- 结束原因为 `content_filter` 时，已有内容和用量照常给出，再以 `CONTENT_REFUSED` 收尾，费用照常结算。
- 响应头超时、连接中断、提前断流以及不带网关错误码的 5xx 都报 `HUA_GW_OUTCOME_UNKNOWN`，不自动重发，可按原键查账。确定没有送达时报 `HUA_ACCOUNT_UNAVAILABLE`。网关明确拒绝时报对应的 `HUA_GW_*`。
- 结果未知、同键重复流（`STREAM_NOT_REPLAYABLE`、`KEY_CONFLICT`）、响应开始后的任何失败，以及调用方在结束帧前取消或停止读取时，adapter 在后台按原键查账，不阻塞错误交付，不重发付费请求。账务仍为 `held` 或暂时查不到时按退避重查，遵守 `Retry-After`。次数与退避由 `ctx.plugin(llmCloud, { lookup })` 设置，缺省 8 次、1 秒起逐次加倍、上限 60 秒。换号、退出、401/403 或卸载后停止。
- 每次查到账务都发出 `hua/cloud/billing-changed`，权益服务据此刷新余额。始终查不到时发一次状态为 `unknown` 的通知，引用原键。查账键只存内存，重启后靠服务端流水核对。
- `inspectCall(idempotencyKey, signal)` 按原键免费调用 `GET /v1/chat/calls/:key` 核对冻结、实扣或释放状态（即使未收到首帧也适用），并发出 `hua/cloud/billing-changed`。
- 测试与 mock 模式使用 `FakeCloudChatGateway` 与 `createFakeCloudLlmSetup`，在内存中验证跨包 SSE、工具增量、同键禁止重放（`HUA_GW_STREAM_NOT_REPLAYABLE`）、异参冲突（`HUA_GW_KEY_CONFLICT`）、断流按键查账与账号隔离。
