# Cloud API 兼容约定

- 响应对象只增加可选字段，不删除或改名已有字段；旧客户端忽略未知字段。
- 请求对象继续拒绝未知字段，以便尽早发现客户端错误。
- 响应中的档位、枚举与有效期遵循接口返回值，不把可演进的服务端取值写成固定常量。
- 破坏性变更通过新版本路径发布，例如 `/v2`。

## CLD-API-01

[cloud.json](cloud.json) 是桌面账号、商品、订单、权益和浏览器授权的 OpenAPI 3.1 文件。生成器保留 [auth.yaml](auth.yaml) 的 M0 操作定义，从 `cloud/api/src/contracts/` 的 Zod 校验器生成请求与响应。改动后在仓库根目录加载自己的工程师环境并运行 `cd cloud/api && bun run openapi`。契约测试会比对已提交的文件并检查引用。

- 商品的 `version` 在下单时传为 `product_version`。金额（人民币分）、商品版本、额度和字节数均用十进制字符串。订单的创建和取消必须带 `Idempotency-Key`，重试沿用原键。收到 202 时按 `order_id` 查询。
- `GET /v1/entitlements` 的 `token` 使用 Ed25519 签名，载荷见 `EntitlementClaims`。读取时先按 `kid` 验签、核对账号，再按 UTC 秒判断有效期和本地宽限期。额度余额另查账本。
