# @hua/generation-cloud

向 `ctx.generation` 注册 `hua-cloud` 通配媒体网关 caller（`ctx.generation.registerCaller('hua-cloud', '*', caller)`，CLD-CLIENT §2、§3.5、§8）。

- `start`：仅接受 `source === 'cloud'` 的受限网关路由与持久化的 UUIDv7 `submissionToken`（同时作为 `client_task_id` 与 `Idempotency-Key`）。有参考素材时先按槽位调用 `POST /v1/media/inputs` 申请预签名地址并以不带认证头的 `PUT` 上传（上传不冻结额度）。所有槽位上传完成后等待 `onInputsPrepared` 复核审批并保存输入 ID，失败时停止。通过后调用 `POST /v1/media/tasks` 提交有序输入 ID 并返回网关任务 ID。
- `queryByToken`：在 `submitting` 缺网关 ID 时只读调用 `GET /v1/media/tasks/by-key/:client_task_id`。收到 200 返回原网关快照与 ID（覆盖 `running`、`succeeded`、`cancelled`、`failed`），收到 404 返回 `undefined`，绝不自动发送 POST 探测或重提。
- 每次接收回执都核对提交键、模型和类型，按 ID 轮询和取消还要核对网关 ID，匹配后才通知账务变化。在途回执透传 `Retry-After`，等待取消确认时也遵守这个下限。参数中的本地素材 ID 不传给网关，重用输入 ID 时只接受 Host 路由提供的列表。
- `poll`：免费读取 `GET /v1/media/tasks/:id`。`held`、`submitting`、`running`、`transferring`、`reconciling` 均保持在途（标记 `reconciling`），终态分别映射为 `succeeded`（附 `bytes`、`mimeType`、`sha256`、`expiresAt`）、`failed` 与 `cancelled`（不把取消当生成失败）。
- `cancel`：调用 `POST /v1/media/tasks/:id/cancel`。收到 `202`（取消待确认）时继续轮询直至网关确认 `cancelled` 才成功返回。确认查询暂时失败时遵守 `Retry-After`，只重试 GET。若网关抢先交付 `succeeded`，抛出冲突错误以便任务服务保留并入库已付款结果。
- 询价：`huaAccount` 与 `entitlements` 可用时注册 `createCloudQuoter`，按当前登录账号调用免费的 `POST /pricing/estimate`。请求只含模型、类型、用量和规格。规格与 `start` 提交的参数取自同一份配置，询价期间换号时放弃结果。
- 测试与 mock 模式使用 `FakeCloudMediaGateway` 与 `createFakeCloudMediaSetup`，完整模拟输入校验、单次冻结、同键重放与 `HUA_GW_KEY_CONFLICT`、跨账号 404 隔离、取消竞争及丢失 202 恢复。

直接生成仅获取登录账号和环境，不请求价格接口。实际费用取自网关结算回执。
