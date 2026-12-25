# Cloud API 兼容约定

- 响应对象只增加可选字段，不删除或改名已有字段；旧客户端忽略未知字段。
- 请求对象继续拒绝未知字段，以便尽早发现客户端错误。
- 订单、支付与发放状态按 [CLD-API §3.2](../../hua/docs/modules/CLD-API.md#32-支付定价与账本) 的封闭枚举校验。旧客户端遇到新版状态时显示本地化的「未知状态」，保留查单入口。档位与有效期仍以服务端返回值为准。
- 破坏性变更通过新版本路径发布，例如 `/v2`。

## CLD-API-01

[cloud.json](cloud.json) 是桌面账号、商品、订单、权益和浏览器授权的 OpenAPI 3.1 文件。生成器保留 [auth.yaml](auth.yaml) 的 M0 操作定义，从 `cloud/api/src/contracts/` 的 Zod 校验器生成请求与响应。改动后在仓库根目录加载自己的工程师环境并运行 `cd cloud/api && bun run openapi`。契约测试会比对已提交的文件并检查引用。

- 商品的 `version` 在下单时传为 `product_version`。金额（人民币分）、商品版本、额度和字节数均用十进制字符串。订单的创建和取消必须带 `Idempotency-Key`，重试沿用原键。创建收到 202 时按 `order_id` 查询。
- 取消返回 200 和订单当前状态。`cancel_requested` 表示等待渠道确认，继续查询直到 `cancelled` 或 `paid`。已付款或已关闭的订单原样返回，取消不会退款。
- `GET /v1/entitlements` 的 `token` 使用 Ed25519 签名，载荷见 `EntitlementClaims`。读取时先按 `kid` 验签、核对账号，再按 UTC 秒判断有效期和本地宽限期。额度余额另查账本。

## CLD-API-09

`GET /v1/entitlements` 按账号每 60 秒最多读取 60 次，超过后返回 429 和 `Retry-After`。没有可用签名密钥时返回 503 `HUA_ENTITLEMENT_SIGNING_UNAVAILABLE`，客户端保留仍有效的本地缓存并稍后重试。

## CLD-API-07b

`GET /v1/membership/plans` 保留三个桌面请求头，无需登录。未传令牌、令牌失效或设备不匹配时只返回已上架商品的 `items` 和 `next_cursor`。有效会话另有 `current_tier` 和 `renewable_product_ids`，后者只列出本页与当前档位相同的会员商品 ID。响应不含账号标识。按 IP 限流，收到 429 时等待 `Retry-After` 指定的秒数。

商品的 `method_ids`、建单请求和订单的 `method_id` 使用 `alipay`（支付宝当面付）或 `wechat`（微信 Native）。下单时从商品支持的渠道中选择。可扫码的待付订单返回 `checkout: { kind: "qr", content, expires_at }`，取代原来的 `checkout.url`。客户端在应用内将 `content` 编成二维码，仅保存在内存中，不写日志或 Session。到达 UTC 时间 `expires_at` 后停止展示并重查原单。付款与发放状态以查单为准。

## 使用 fake 和复用断言

`cloud/api/test/fake.ts` 导出 `createFakeCloud()`。每次调用建立独立的 Hono 应用和临时签名密钥，返回的 `app.request` 可直接收发 HTTP 请求，`await publicKey` 用于验证权益。fake 复用 M0 登录和授权路由，仅在内存中保存会话和订单。同一手机号同一用途的发码冷却为 60 秒，测试可推进传入 `createFakeCloud(now)` 的 Date 来模拟时间流逝。短信验证码固定为 `123456`，注册需传 `confirm_registration: true`，登录后还需确认设备。订单只模拟待支付和请求关单。两种渠道的模拟二维码随订单在 15 分钟后过期，请求关单后不再返回。fake 不联系支付渠道或发放权益。

在 `cloud/api` 目录执行 `bun test src/app.test.ts test/fake.test.ts src/contracts`。真实 M0 路由和 fake 都执行 `test/auth-contract.ts`。后续 provider 可参照 `test/fake.test.ts` 注册 `cloudContract`，每个用例提供独立的应用与验签公钥，按 `test/auth-fixture.ts` 预置免费账号，并准备可接收测试验证码的未注册号码、至少两件可售商品和模拟支付渠道。商品第一页需包含支持两种扫码渠道的会员商品。

## CLD-API-02

桌面端按 [cloud.json](cloud.json) 访问 `/v1/pricing/estimate` 和 `/v1/billing/*`。估价只读，账号与档位来自在线会话。流水按时间倒序返回，`from` 包含起点，`to` 排除终点。额度、用量、流水变动和目录发布号都用十进制字符串，只有流水变动允许负值。

### 按规格询价

`EstimateRequest.spec` 传影响单价的生成参数，如 `{ "resolution": "1080p" }`，数字与布尔值写成字符串，不要放提示词。可以多传，服务端只取价格规则用到的参数。所选规格没有价格时返回 422 `HUA_PRICING_MISSING`。`Estimate.spec` 是决定单价的参数，与总额一起展示。所有规格同价时省略该字段。

`PutPricingRule.rule.spec` 指定规则适用的规格，省略时适用于全部规格。选价与冲突规则见 [CLD-API §3.2](../../hua/docs/modules/CLD-API.md#32-支付定价与账本)。

### 网关接入和账本测试

fake 报价最长有效 60 秒，任一计量项切换命中规则时提前截止。预设的精确模型规则生效或到期回退到 `default` 时，报价版本随之更新。新调用携带旧版本会被拒绝，需重新估价。已冻结调用同参重放返回原回执，结算沿用冻结时的规则。

[ledger.ts](../api/src/contracts/ledger.ts) 定义进程内的 `Pricing` 和 `Ledger<Tx>`。网关传入共享事务、已认证账号、调用引用、权益版本、模型和用量上限。重新确认报价时用 `model.priceVersion` 指定预期版本。金额以 bigint 计算。LLM 上限传 `input_tokens` 与代表 max_tokens 的 `output_tokens`，结算时再传已计入输入的 `cached_tokens`。视频用整数毫秒。fake 按 CLD-API §3.2 合计后向上取整。报价明细先取各项整数部分，再按余数从大到小分配剩余额度，余数相同时按规则顺序分配。

`createFakeCloud(now).ledger` 使用内存状态，事务参数传 `undefined`。预置免费账号使用权益版本 1，测试渠道为 `fake`。先调用 `seedGrant(accountId, source, credits)` 准备已核实的商品快照，再按同一来源调用 `grant`。相同账号与调用引用只能冻结一次，重试必须复用原参数。超时先 `lookup`，仍在运行且有进展时 `renew`。失败或取消且确认未计费时调用 `release`。计量待核查时保留冻结。到冻结截止仍无可靠凭证时，由对账方以 `expired_unverified` 显式释放，迟到凭证不追扣。真实账本可复用 [ledgerContract](../api/test/ledger-contract.ts)，每个用例提供独立账号、已核实的订单、可推进的时钟和事务执行器。

### 目录、运营与事件

- `/v1/catalog/latest?kinds=models,pricing,prompts,templates&since=0` 与 `/v1/client/latest` 保留三个桌面请求头，免 Bearer 令牌。固定 kinds 集合的全部制品校验成功后才推进游标。
- `createFakeCloud().platform` 提供运营测试数据。在 `operators` 按测试令牌设置角色，`publisher` 发布制品，`finance` 维护配置和补查支付，`operator` 具备两类权限。首次写配置传 `expected_version: "0"`，更新传上次版本。发布和补查必须带 `Idempotency-Key`。补查从 `payments` 读取模拟回执。
- `artifacts` 只登记已通过校验的公开制品。fake 用临时 Ed25519 密钥签署清单，验签用 `platform.publicKey`，样例见 [fake-platform.test.ts](../api/test/fake-platform.test.ts)。高级提示词单独放入 `prompts`，仅通过 `resolver.resolvePrompt` 检查当次权益后在进程内读取。
- [catalog-release.json](samples/catalog-release.json) 是固定的签名清单样例，含公钥、制品原文和清单。云端测试断言发布结果与它逐字节相同，桌面端测试用自己的验签代码验证它。改动签名格式时两端一起更新。
- [platform.ts](../api/src/contracts/platform.ts) 的 `domainEvent` 定义五种云端事件。消费者按 event_id 去重，状态版本有缺口时重新读取权威数据。fake 的 `ledger.events` 与 `platform.events` 分别记录账本变更和目录发布，未模拟持久化投递、数据库回滚或外部渠道。

加载工程师环境后在 `cloud/api` 执行 `bun test src/contracts test/fake.test.ts test/fake-ledger.test.ts test/fake-platform.test.ts` 和 `bun run typecheck`。

## CLD-GW-02

[gateway.json](gateway.json) 独立发布网关的七个操作。沿用 M0 的 Bearer 认证、设备、平台和版本头。额度、用量、字节数与价格版本均为十进制字符串。模型参数由所选模型校验。媒体输入只传按顺序排列的已验证上传 ID。HTTP 错误码和恢复规则见 [CLD-GW §8](../../hua/docs/modules/CLD-GW.md#8-失败与恢复)。

- 对话和媒体提交前生成 UUIDv7 作为 `Idempotency-Key`。首次受理检查时间窗口。媒体上传和提交共用同一 `client_task_id`，值等于该键。已受理请求的同键异参重放返回 409。
- 丢失 202 后，用原账号调用 `GET /v1/media/tasks/by-key/{client_task_id}`，保存返回的 `id` 并按 ID 轮询。未受理与跨账号查询都返回相同的 404。查不到或无法确认原账号时，本地标为 `unknown`，禁止用 POST 探测。交付 72 小时后快照仍保留产物摘要，省略下载链接。
- 对话开流时 `X-Hua-Call-Id` 标记调用。SSE 的 JSON 帧遵循 `ChatEvent`，包含 `ChatChunk` 或仅含 `code, retryable, call_id` 的脱敏错误帧。成功结算后总会先发最终 `usage`，再发 `[DONE]`，无需指定 `stream_options.include_usage`。收到错误帧或提前断线时用原键调用 `GET /v1/chat/calls/{key}`，禁止重发消息。已核实用量的中断可结算，缺少可靠用量时等待核账。摘要不含正文。

仓库根目录加载工程师环境后运行 `bun cloud/gateway/src/contracts/openapi.ts` 重新生成，运行 `bun test cloud/gateway/test` 校验发布文件、模拟响应与[脱敏流帧快照](../gateway/test/__snapshots__/chat.test.ts.snap)。

[fixture()](../gateway/test/http-fixture.ts) 提供隔离的两个账号、固定时钟与原键。用 `owner(path)` 发 GET，`owner(path, body, key)` 发 POST。测试夹具设首次受理窗口和上传有效期各 60 秒，固定交付一张图片或五秒视频。用 `gateway.verifyInput(id)` 模拟上传校验，`gateway.finish(id, outcome)` 模拟交付或确认取消。GET 不推进任务。设置 `gateway.chatOutcome` 可模拟正常结束、中断或核账。真实实现可向 [recoveryContract](../gateway/test/http-contract.ts) 提供独立场景，复用丢失回执与账号隔离断言。
