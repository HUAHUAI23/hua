# Cloud API 兼容约定

- 响应对象只增加可选字段，不删除或改名已有字段；旧客户端忽略未知字段。
- 请求对象继续拒绝未知字段，以便尽早发现客户端错误。
- 订单、支付与发放状态按 [CLD-API §3.2](../../hua/docs/modules/CLD-API.md#32-支付定价与账本) 的封闭枚举校验。旧客户端遇到新版状态时显示本地化的「未知状态」，保留查单入口。档位与有效期仍以服务端返回值为准。
- 破坏性变更通过新版本路径发布，例如 `/v2`。

## CLD-API-01

[cloud.json](cloud.json) 是桌面账号、商品、订单、权益和浏览器授权的 OpenAPI 3.1 文件。生成器保留 [auth.yaml](auth.yaml) 的 M0 操作定义，从 `cloud/api/src/contracts/` 的 Zod 校验器生成请求与响应。改动后在仓库根目录加载自己的工程师环境并运行 `cd cloud/api && bun run openapi`。契约测试会比对已提交的文件并检查引用。

- 商品的 `version` 在下单时传为 `product_version`。金额（人民币分）、商品版本、额度和字节数均用十进制字符串。订单的创建和取消必须带 `Idempotency-Key`，重试沿用原键。收到 202 时按 `order_id` 查询。
- `GET /v1/entitlements` 的 `token` 使用 Ed25519 签名，载荷见 `EntitlementClaims`。读取时先按 `kid` 验签、核对账号，再按 UTC 秒判断有效期和本地宽限期。额度余额另查账本。

## 使用 fake 和复用断言

`cloud/api/test/fake.ts` 导出 `createFakeCloud()`。每次调用建立独立的 Hono 应用和临时签名密钥，返回的 `app.request` 可直接收发 HTTP 请求，`await publicKey` 用于验证权益。fake 复用 M0 登录和授权路由，仅在内存中保存会话和订单。同一手机号同一用途的发码冷却为 60 秒，测试可推进传入 `createFakeCloud(now)` 的 Date 来模拟时间流逝。短信验证码固定为 `123456`，注册需传 `confirm_registration: true`，登录后还需确认设备。订单只模拟待支付和请求关单，不联系支付渠道或发放权益。

在 `cloud/api` 目录执行 `bun test src/app.test.ts test/fake.test.ts src/contracts`。真实 M0 路由和 fake 都执行 `test/auth-contract.ts`。后续 provider 可参照 `test/fake.test.ts` 注册 `cloudContract`，每个用例提供独立的应用与验签公钥，按 `test/auth-fixture.ts` 预置免费账号，并准备可接收测试验证码的未注册号码、至少两件可售商品和模拟支付渠道。
