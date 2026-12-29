# CLD-0 Cloud API

CLD-0 runs a Bun + Hono API backed by PostgreSQL and Redis. It supports device authorization with PKCE, account login in the system browser, rotating refresh tokens, session logout, and `GET /v1/me`.

## Local development

Load the E1 environment before every build, test, or server command.

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api db:migrate
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api db:seed-test-user
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api dev
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api worker
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api test
```

The role file at `~/.config/hua/E1.env` supplies `HUA_CLOUD_ENV=development`, `HUA_CLOUD_DATABASE_URL`, `HUA_CLOUD_REDIS_URL`, `HUA_CLOUD_JWT_SECRET`, `HUA_CLOUD_PUBLIC_URL`, and the optional `HUA_CLOUD_API_HOST` / `HUA_CLOUD_API_PORT`. Never put connection URLs, passwords, or signing secrets in the repository or command output. The test-account seeder requires `HUA_CLOUD_TEST_USERNAME` and `HUA_CLOUD_TEST_PASSWORD`, creates one free personal account, and fails if that account already exists.

`HUA_CLOUD_PUBLIC_URL` must use HTTPS, except for a loopback address during local development. The browser login accepts the test account created by the seeder and returns to the app through `hua://auth/callback`.

镜像、全部环境变量、发布与回滚步骤见[部署说明](../deploy/README.md)。

## 浏览器授权

正式入口通过 `HUA_CLOUD_SMS` 启用中国大陆手机号注册与登录。未配置时页面提示短信暂不可用并保留密码登录。配置字段、密钥保管、发送限额和实机验证步骤见[短信联调手册](../../hua/docs/runbooks/sms.md)。

启用短信后，发送表单通过浏览器校验才会锁定提交。失败页可重新发送，返回登录页也可重试。登录页的 CSP 仅允许与发送脚本摘要匹配的脚本。安装 Playwright 对应的 Chromium 后，`bun test test/sms-submit.test.ts` 验证慢发送期间重复点击和回车只产生一次请求，并检查验证码可输入。

设备核对页的拒绝按钮向同源 `/auth/deny` 提交设备码。拒绝会让本次待确认的设备码立即过期，保留网页登录状态，提示用户返回桌面端，不发出桌面回调。

网页版的确认页逐行显示云端账号、设备和申请时间。只有确认页的 CSP 允许执行与时间格式化脚本摘要匹配的脚本。申请时间按浏览器时区显示，相对时间从云端记录的申请时长开始按分钟更新。禁用脚本时显示标明时区的北京时间。

## Database

Apply the forward-only Drizzle migration before starting the API. Auth codes and refresh tokens are stored as SHA-256 digests. Device codes expire after ten minutes, callback codes expire after two minutes and can be consumed once, access tokens last one hour, and refresh tokens rotate with a 90-day lifetime.

`POST /v1/auth/logout` revokes the session identified by a refresh token. It returns `204` when the session was revoked or is already absent. Desktop clients delete local tokens before making this best-effort request.

## 运营持久化

从 0003 起，业务事务通过 `src/ops/commands.ts` 的 `putSetting` 以预期版本追加配置（初版传 "0"）。`executeOnce` 接受已认证主体、操作、键和已校验的完整 JSON 参数，包含路径参数。两类订单共用 createOrder，在回调内核价、写单并返回订单 ID。按返回的引用加载原对象，处理中返回 202 和查询 ID。异常必须传出事务。渠道调用放在提交之后。

`createAdminApp` 仅供内网或 VPN 监听器挂载。调用方根据可信连接设置 `internal`，提供按 Bearer 摘要查询的运营身份目录和已就绪的领域处理器。公网入口不挂载。finance 可配置和补查，publisher 可发布，operator 可执行两者。PUT 的领域处理器负责校验预期版本，POST 的处理器按引用读取原结果。成功与审计同事务提交，拒绝及回滚后另记审计。审计仅保留操作者、操作、目标摘要、结果状态、版本及配置字段名。

领域变更在来源事务内调用 `enqueueEvent`。入队与消费统一使用小写 event_id，同一 UUID 的大小写差异不影响重放，其他载荷字段必须一致。`cloud/worker/src/domain-events.ts` 的 `createEventWorker` 按配置的租期、重试间隔（毫秒）和尝试上限生成单次轮询函数。每次领取待消费事件计一次尝试，包括实例中断。消费者用传入事务写入，确认事件时一并提交。外部系统按 event_id 去重，版本跳跃时重读账号状态。

业务尝试耗尽后，worker 先提交 `alert_pending`，再在事务外调用 `alert(eventId)`。告警失败按重试间隔补发，进程中断后由其他实例在租约过期后接管。补发不再调用业务消费者，也不增加业务尝试次数。告警成功并以当前租约确认后，事件转为 `failed`，运营按事件 ID 排查。发送成功到确认之间可能中断，告警接收方必须按 event_id 去重。

## 商品与周期

0005 需要 PostgreSQL 的 `btree_gist` 扩展，迁移角色需能创建它或由管理员预装。会员商品每个版本独立保存档位权益。会员周期引用档位版本，容量包引用加购商品版本，两者保留发放快照并按来源防重。订单来源用 `source = 'order'`，`source_id` 与 `order_id` 相同。会员周期按账号互斥，前一周期结束时可立即续期，容量包允许重叠。

内网通过 `createAdminApp(db, lookup, { putProduct })` 挂载 `PUT /v1/admin/products/{id}`。三类商品共用 `ops.platform_settings` 的 `products/{id}` 版本序列。每版记录上下架状态及会员或容量包版本的 UUID 引用，额度包直接保存商品配置。配置、版本和成功审计在同一事务内追加。预期版本过旧、超前或并发竞争失败时返回 409 `HUA_ADMIN_VERSION_CONFLICT`。

桌面端无需登录即可通过 `GET /v1/membership/plans` 按商品键分页，只返回最新版本仍上架的商品。按连接 IP 每 60 秒最多读取 60 次，匿名与登录请求共用计数，超过后返回 429 和 `Retry-After`。会话有效时附带当前档位和本页可续费商品，响应禁止缓存。详见 [公开价格契约](../openapi/README.md#cld-api-07b)。

下单事务在幂等重放检查之后调用 `productForOrder(tx, id, version)` 读取商品快照。版本不符时返回 `HUA_PRICING_CHANGED`，需要用户重新确认。下单流程见[订单](#订单)。

会员周期、加购叠加与到期按数据库 UTC 时间（默认在取得账号事务锁后读取 PostgreSQL `clock_timestamp()`）和半开区间 `[starts_at, ends_at)` 计算（`src/growth/entitlement.ts`、`src/growth/periods.ts`）。`GET /v1/membership`、`GET /v1/me` 和登录态 `GET /v1/membership/plans` 均从 `growth` 读取当前有效档位，不跨 schema 联表读取 `identity.accounts.membership_tier`。无有效周期时为 `free`；首次购买立即生效，同档续期从当前连续周期末尾衔接且未生效前不预发月度额度，跨档购买在账号锁内以 409 `HUA_ORDER_TIER_CONFLICT` 拒绝。容量包独立从发放时刻计时，生效期间与当前档位容量叠加，不改变会员档位。年付及多月周期按购买锚点逐自然月校验发放（短月取月末，后续月份恢复原锚点），`dueMembership` 供账本 `BillingGrants` 校验首月入账与停机补齐。

## 权益签发

`GET /v1/entitlements` 按数据库时间读取当前会员和容量包，用活动密钥签出 24 小时有效的 JWT，另含 7 天本地宽限期。读取不改变任何权益数据。付费的在线操作必须读取实时权益，不能以该 JWT 作为依据。

启动 API 时设置 `HUA_CLOUD_ENTITLEMENT_KEYS` 才会挂载该路由。它用于加密数据库中的签名私钥，格式与 `HUA_CLOUD_PAYMENT_KEYS` 相同，但应使用不同的密钥。更换时保留旧版本，直到用它加密的签名密钥全部退役。没有活动密钥或无法解密时返回 503 `HUA_ENTITLEMENT_SIGNING_UNAVAILABLE`。

首次启用和轮换步骤相同，需要 `HUA_CLOUD_DATABASE_URL` 与 `HUA_CLOUD_ENTITLEMENT_KEYS`：

1. `pnpm --filter @hua/cloud-api db:entitlement-keys stage` 生成待启用的密钥，并列出全部公钥。
2. 把新的 `publicKey` 随客户端发布，等仍受支持的客户端都已更新。
3. `pnpm --filter @hua/cloud-api db:entitlement-keys activate <kid>` 开始用新密钥签发，同时退役旧密钥。当前环境无法解密的密钥会被拒绝，原密钥继续签发。
4. 用 `db:entitlement-keys list` 查看旧密钥的 `trustedUntil`，在此之后才能从客户端移除旧公钥。退役的密钥不能再启用。

`grantMembershipPeriod` 和 `grantAccountAddon` 在同一事务内调用 `syncEntitlements`。当前会员周期、容量或下一变化时间有变时，账号版本加一，并写入 `growth.entitlements_changed`。重复发放和排队中的续期不产生事件，续期生效时再通知。

周期生效和到期由 worker 触发：用 `dueEntitlementAccounts(db, limit)` 取到点的账号，再逐个在独立事务中调用 `syncEntitlements(tx, accountId)`。多实例重复处理同一账号时只有一个写入事件，见[月度发放与到期](#月度发放与到期)。`/me`、`/membership` 和权益签发按实时数据计算，不依赖 worker。0010 会把升级前仍有效的会员和容量包登记为待处理。

## 价格规则

迁移 0006 需要 PostgreSQL 的 `btree_gist` 扩展。内网监听器把 `src/pricing/admin.ts` 的 `putPricingRule` 传给 `createAdminApp`。每个规则键从 `expected_version: "0"` 开始，改价时传上次返回的版本。写入会保留旧版，当前版按模型、渠道、任务、档位、计量项限制窗口不重叠。

窗口含起点、不含终点，`ends_at` 为 null 表示长期生效。起止时间必须能用整毫秒表示。例如，`.001000Z` 有效，`.000500Z` 会使接口返回 400 并保留原规则。排期切换请用不同规则键和首尾相接的窗口，更新同一键会立即替换整条配置。

`POST /v1/pricing/estimate` 在挂载 `membership` 时使用 `growth` 的当前有效档位，否则回退到认证资料的当前档位。按任务和档位优先选择生效的精确模型渠道，其次选择显式 `default`，同级渠道不唯一或缺计量项时返回 422。LLM 上限传含缓存的输入量和最大输出量，按较高输入费率预估。实际结算用 `charge` 从总输入中扣除缓存命中，再按冻结快照分别计费。明细按最大余数分配合计向上取整后的额度。

网关在账号锁内使用 `new PostgresPricing(tx).quote(...)` 复核 `priceVersion`，保存返回的规则快照。报价版本覆盖整套配置和已生效的窗口切换，与单条规则的运营版本分开。报价最长有效 60 秒，期间改价仍需重新确认。估价不创建冻结或流水。

## 结算与释放

`src/billing/settle.ts` 的 `BillingSettlements` 提供 `renew`、`settle`、`release` 和 `lookup`，与 `BillingReserves` 一样使用调用方的事务。构造时必须传入 `maxHoldMs`，它限定冻结从创建起的最长时长，续期不能超过它。各操作先锁账号再读冻结，因此结算、释放和续期并发时按先后执行，只产生一个终态。

- `settle` 的用量须包含冻结规则的全部计量项，LLM 的 `input_tokens` 含缓存命中。按冻结快照计费，同一事务写入余额、流水、月用量和 `billing.changed`。用量缺失、超过上限或缓存多于输入时返回 `HUA_BILLING_HOLD_CONFLICT`，冻结保持不变，由调用方转入对账。
- `release` 不扣款。`expired_unverified` 只在当前截止时间之后接受。
- 重试须传相同参数，返回原回执。参数不同或终态不同返回 `HUA_BILLING_HOLD_CONFLICT`。提交结果不明时用 `lookup` 查询。

月用量记在冻结创建时的 UTC 月份，跨月结算不改变归属，用 `monthlyCredits(db, accountId, at)` 读取。流水的 `occurred_at` 是结算时间，按流水时间汇总会与月用量不同。流水和月用量中的 `input_tokens` 不含缓存命中。

0009 为 `billing.billing_holds` 增加 `outcome` 和 `closed_at`，保存终态的原始参数与时间，供重试比对和对账。

## 目录发布

0011 建立 `catalog.catalog_releases`，保存每次发布的清单原文、签名和对象键。发布号由四种内容（models、pricing、prompts、templates）共用，从 1 递增。

内网通过 `createAdminApp(db, lookup, { publishCatalog: releases.publish })` 挂载 `POST /v1/admin/catalog/releases`，`releases` 是 `new CatalogReleases({ db, storage, publicBaseUrl, signingKey })`：

- `storage` 是 `new S3CatalogStorage({ staging, release, timeoutMs })`，`staging` 与 `release` 是 Bun 的 `S3Client`，分别指向私有的待发布桶和公开的发布桶。制品先放到待发布桶的 `{kind}/{名称}`，`artifact_ref` 填名称。待发布桶只放可以公开的内容，高级提示词包禁止放入。
- `publicBaseUrl` 是发布桶的 CDN 地址，须为 HTTPS，且在客户端的 `allowedArtifactOrigins` 内。
- `signingKey` 返回独立的目录 Ed25519 私钥和 `kid`。如与已登记的任何权益签名密钥共用密钥材料或 `kid`，发布失败。先随客户端分发公钥，再启用。换密钥后，已发布的清单仍是旧签名，移除旧公钥前要把每种内容用新密钥重新发布一次。

发布按以下顺序进行，任何一步失败都不产生可见记录，客户端继续使用上一版本，原幂等键可以重试：

1. 读取制品，检查大小（最多 10 MiB）、UTF-8 和 JSON。不合格返回 400，`details.field` 为 `artifact_ref`。
2. 上传到 `catalog/{kind}/{sha256}.json`。键由内容决定，重试和回退不会改变已发布的对象。
3. 在一个事务内分配发布号、签名、写入记录和 `catalog.published` 事件。

提示词制品在上传前预检已有版本，冲突时返回 409。所有制品均在事务外上传。上传后，发布事务按包键、版本排序登记基础包，并再次检查冲突。并发冲突会回滚登记，不发布清单，桶中可能留下未引用的对象。发布号在上传完成后才分配，并按提交顺序可见，因此客户端按发布号查询不会漏掉上传较慢的版本。存储或签名不可用时返回 503 `HUA_CATALOG_UNAVAILABLE`。要回退内容，重新发布旧制品即可得到更高的发布号。

`GET /v1/catalog/latest` 无需登录，每种内容只返回大于 `since` 的最新一条，按连接 IP 每 60 秒最多 60 次。签名覆盖去掉 `signature` 后的清单 JSON，字段顺序也在签名范围内，转发时不能重排。两端共用样例 [catalog-release.json](../openapi/samples/catalog-release.json)。

### 提示词包

0016 建立 `catalog.prompt_pack_versions`。基础包与高级包共用唯一的包键和版本组合。包版本独立于目录发布号。

- 公开制品 `prompts` 示例为 `{"packs":[{"kind":"basic","pack_key":"scene","version":"1","body":"场景说明"}]}`。包键以英文字母或数字开头，其余字符允许英文字母、数字、点、下划线和短横线，最多 200 字符。同一制品内包键唯一。版本是正的 64 位有符号整数十进制字符串。服务只上传校验后重新编码的 JSON。相同版本可按原文重新发布，改正文须换版本。
- 高级包由受信任的云端导入程序调用 `storeAdvancedPrompt(db, secrets, { packKey, version, requiredFeature, body })`，版本用 bigint，所需权益填会员商品的功能键。给 `SecretBox` 单独配置提示词加密密钥，保留仍有密文使用的历史版本。正文在入库前加密，绑定包键、版本和所需权益。
- 网关使用 `promptResolver(db, secrets).resolvePrompt(accountId, packKey, version)`。每次读取在同一只读可重复读事务中检查账号和用户状态、包版本及实时会员功能。账号 ID、包键或版本格式无效，或缺少版本或权益时返回 `HUA_ENTITLEMENT_REQUIRED`，存储或解密失败返回 `HUA_CATALOG_UNAVAILABLE`。读取不扣费，正文只用于内存中的模型请求，禁止写日志、缓存或回传客户端。

## 客户端更新

0015 建立 `catalog.client_releases`。内网用 `createAdminApp(db, lookup, { publishClient: releases.publishClient })` 挂载 `POST /v1/admin/client/releases`，复用上述 `CatalogReleases`。将已审核的安装包放在待发布桶的 `client/{名称}`。服务将非空制品读入内存，大小上限由 `maxClientBytes` 控制，默认 512 MiB。公开对象键为 `client/{sha256}`。签名覆盖去掉 `signature` 的完整响应 JSON，包含更新策略和制品摘要。

`GET /v1/client/latest?platform=linux&arch=x64&channel=stable` 无需登录，须携带桌面请求头。平台、架构和通道全部匹配时返回最后发布的版本，版本字符串不参与排序。无匹配时返回 404 `HUA_CLIENT_NOT_FOUND`。同一组合重复发布相同版本返回 409，原幂等键同参重试返回首次发布的清单。

## 支付渠道

0007 建立 `payments` schema。`payment_methods` 每次改配置追加一版，商户与密钥以 AES-256-GCM 密文保存，密文绑定所在行、渠道和商户号。`payments` 的商户单号、业务单、渠道交易号各自唯一，标记成功时必须有渠道交易号、付款时间和与应付相同的实付额。`payment_events` 只追加，按渠道、事件 ID 和类型去重。

内网通过 `createAdminApp(db, lookup, { putPaymentMethod: methods.put })` 挂载 `PUT /v1/admin/payment-methods/{id}`，`methods` 是 `new PaymentMethods({ gateways, credentials, secrets, publicBaseUrl })`。

- `gateways` 只登记已实现的渠道，目前为 `{ alipay: new AlipayGateway(), wechat: new WechatGateway() }`。未登记的渠道返回 503 `HUA_PAYMENT_UNAVAILABLE`，源码中没有模拟渠道可回退。
- `credentials` 是启动时从部署密钥库读入的凭据，按 `key_ref` 取用。支付宝凭据含 `app_id`、`environment`（`production` 或 `sandbox`，`HUA_CLOUD_ENV=production` 时拒绝 `sandbox`）、`private_key`、`alipay_public_key`，密钥可用 PEM 或裸 Base64，`merchant_id` 填 2088 开头的商户号。微信支付凭据含 `app_id`、`private_key`、`certificate_serial_number`、`api_v3_key`、`platform_public_key`、`platform_key_id`（可选 `environment: 'production'`，不支持 `sandbox`），私钥与微信支付公钥支持 PEM 或裸 Base64，`platform_public_key` 也支持平台证书 PEM，`merchant_id` 填微信支付商户号。
- `secrets` 是 `new SecretBox(当前版本, 各版本的 32 字节密钥)`。轮换时保留旧版本，直到重新启用渠道前下的订单全部完成，并且这些订单最后有变动那天的日对账也已完成（`clean` 或 `discrepancy`）；日对账打开下单时的渠道版本需要它。

内网运营监听器尚未接入任何进程。在此之前用 `pnpm --filter @hua/cloud-api db:ops` 在服务器上配置渠道、商品和价格规则（`put`）、补查支付（`sync`）、查看现状（`status`），写操作经由同一套运营路由，带校验和审计。环境变量与 worker 相同，启用渠道时另需 `HUA_CLOUD_PAYMENT_CREDENTIALS_FILE` 指向按 `key_ref` 分段的凭据 JSON。`status` 按渠道统计所有版本的未决支付（`creating` 和 `pending`）和最近一次支付活动的 UTC 日期（`last_activity_date`），另列最近 10 笔支付明细和最近 10 个 UTC 日的对账状态（`Daily reconciliation`）。真实渠道的接入步骤见[支付联调手册](../../hua/docs/runbooks/payments.md)。

启用时校验凭据并复制进新版本。找不到 `key_ref` 返回 503，密钥或商户号不合格返回 400，`details.field` 只给出字段名。停用不需要凭据。每个渠道同时只能启用一份配置，再启用另一份会返回 409 `HUA_PAYMENT_METHOD_CONFLICT`，需先停用原配置。

建单时用 `methods.current(db, provider)` 取配置版本，写入支付的 `method_id`。之后的下单、查单、关单和验签都用 `methods.open(db, method_id)` 打开该版本，换密钥或停用渠道不影响未决支付。渠道调用放在事务提交之后。`PaymentGatewayError.retryable` 为真时按原商户单号查单，为假时交运营处理。

`GatewaySession` 返回应用内扫码内容。支付宝未扫码的单查询为 `waiting` 且 `exists: false`，关单时改用撤销，若撤销时用户已付款，支付宝会退款并返回 `refunded`。`recheck` 表示单据状态已变，需重新查单。通知先验签，再核对应用和商户。下单时的版本与另一版本属于同一商户号、应用（支付宝另含环境）时只是密钥不同：任一版本能验签的通知都接受；渠道拒绝下单版本的密钥时，查单、关单和日对账查单都经由 `callPaymentMethod` 改用同一收款主体最新可读取的凭据，停用渠道后仍可使用。换密钥因此不影响未决订单与当日对账。金额与订单的核对由支付事务负责。通知地址为 `{publicBaseUrl}/v1/payments/notify/{provider}`，由[支付结果](#支付结果)中的路由处理。支付宝与微信支付共用同一个 `PaymentGateway` 接口和 `PaymentMethods` 渠道配置。

## 余额和流水

`src/billing/queries.ts` 的 `BillingQueries` 提供 `GET /v1/billing/overview` 和 `GET /v1/billing/transactions`。账号只取自登录会话，两个接口都只读数据库，不加锁，不为没有账本的账号建行，响应禁止缓存。

`overview` 在一个快照中读取余额、未终结冻结、可用额和当月用量。当月按 UTC 月份计，取冻结创建时所在的月份，见[账本](../../hua/docs/modules/CLD-API.md)。

`transactions` 按时间倒序分页，默认 20 条，最多 100 条。可按 `from`（含）、`to`（不含）、`model` 和 `type`（`grant`、`settle`）筛选。入账没有模型，按模型筛选时不返回。`next_cursor` 只记录位置，换账号使用仍只读到本账号的流水。全部页的 `delta` 之和等于余额。同一毫秒写入的多条按 ID 排序，此时相邻条目的 `balance_after` 可能不按先后衔接，核对余额以 `delta` 累加为准。

## 订单

0008 增加 `growth.membership_orders`，保存会员和容量包订单。额度充值写入 0004 的 `billing.billing_top_ups`，两表的列相同。`src/orders/service.ts` 的 `Orders` 提供 `POST /v1/orders`、`GET /v1/orders`、`GET /v1/orders/{id}` 和 `POST /v1/orders/{id}/cancel`。

`POST /v1/orders` 在一个事务内依次检查幂等键、商品版本、所选渠道和会员档位，再写入订单快照与唯一商户单号。任何一步失败都整体回滚，幂等键可以继续使用。每个账号最多有一笔未决会员订单，再次下单返回 409 `HUA_ORDER_PENDING`。容量包和额度充值不受此限。渠道未启用或本进程未登记该渠道时返回 503 `HUA_PAYMENT_UNAVAILABLE`，不留下订单。每个账号每 60 秒最多提交 30 次。

事务提交后才调用渠道，结果分三种：

| 渠道结果 | 响应 | 后续 |
|---|---|---|
| 已受理 | 201，含 `checkout` | 二维码先存库再返回，订单 15 分钟后过期，过期后不再返回二维码 |
| 超时、断网或繁忙 | 202，只含 `order_id` | 订单保持待付。用原键重试会先按原商户单号查单，仍待付时用同一单号重新取码 |
| 明确拒绝 | 201，订单为 `closed` | 重试返回同一张已关闭订单，重新购买需换新的幂等键 |

同一笔支付由 60 秒租约保证只有一个请求在调用渠道，其间的重复请求返回 202。租约过期后才到的结果会被丢弃，对应的二维码没有展示过，不会有人付款。重试查单发现交易已付款或已关闭时，按[支付结果](#支付结果)处理，响应返回处理后的订单。

取消接口只登记关单请求，不联系渠道，返回的订单为 `cancel_requested`。worker 向渠道确认关闭后订单变为 `cancelled`，在此之前到达的付款仍按成功处理，订单变为 `paid`。已付款或已关闭的订单原样返回，取消不会退款。会员订单在确认关闭之后才能重新下单。每个账号每 60 秒最多取消 30 次。

查询接口只读数据库，不联系渠道。订单与支付在同一个快照中读取。列表按创建时间倒序合并两张表，可按 `status` 筛选。

启动 API 时设置 `HUA_CLOUD_PAYMENT_KEYS` 才会挂载订单和支付通知路由，值为 `{"active":"2","keys":{"1":"<base64>","2":"<base64>"}}`，每把密钥 32 字节，须与写入渠道配置时使用的密钥一致。该值属于密钥，只从部署环境读取。容量包在云空间可用前不要上架。

## 支付结果

`src/payments/settlement.ts` 的 `PaymentSettlement` 是唯一决定支付结果的地方。渠道通知、定时查单、运营补查、建单重试时的查单和关单都进入同一个事务，先到的一方完成入账，其余的读到已有结果。

这个事务锁定账号和支付，核对后标记支付与订单已付，发放商品，再写入 `payment_events` 和 `payments.changed`。会员写入周期，立即生效的周期同时入账首月额度，排队的续期到生效时再发。容量包和额度充值各写入一条。任何一步失败都整体回滚，错误码记在 `payments.last_error_code`，下次通知或查单会重新处理。订单与商品的规则在 `src/orders/subjects.ts`。

以下情况不发放，写入一条 `mismatch` 事件，错误码为 `HUA_PAYMENT_MISMATCH`，由运营核对：

- 实付金额与应付不同，或渠道交易号已用于另一笔支付。
- 通知能用其他渠道版本验签，但那个版本属于另一个商户号、应用或环境，并且下单时的版本验不过。
- 已关闭的支付又收到付款，或已付款的支付又收到关闭或退款。先到的结果保持不变。

用户请求取消或订单过期后，只要渠道还没有确认关闭，付款仍按成功处理。

`POST /v1/payments/notify/{alipay|wechat}` 不需要登录，由渠道签名认证，请求体最大 64 KiB。只有事务提交后才按渠道协议确认，重复通知直接确认。验签失败、找不到支付、信息不符或处理失败都返回失败，渠道会重发。

内网通过 `createAdminApp(db, lookup, { syncPayment: settlement.syncPayment })` 挂载 `POST /v1/admin/payments/{id}/sync`，按原商户单号查单并返回处理后的状态。同一幂等键返回首次结果，要再次查单需换新键。渠道不可用时返回 503 `HUA_PAYMENT_UNAVAILABLE`，信息不符时返回 409 `HUA_PAYMENT_MISMATCH`。

## 定时查单与关单

`cloud/worker/src/index.ts` 是后台进程，用 `pnpm --filter @hua/cloud-api worker` 启动。需要 `HUA_CLOUD_ENV`、`HUA_CLOUD_DATABASE_URL`、`HUA_CLOUD_PUBLIC_URL` 和 `HUA_CLOUD_PAYMENT_KEYS`，取值与 API 相同。健康检查监听 3102 端口，见[部署说明](../deploy/README.md#健康检查与停止)。**开放下单的环境必须至少运行一个实例**，否则取消和过期的订单不会关闭，丢失的通知不会补查，后续月份的额度和到期通知也不会发出。进程不保存状态，可以运行多个实例，随时重启。收到 SIGTERM 后处理完当前一批再退出。

每一轮由 `src/payments/checks.ts` 的 `PaymentChecks` 领取最多 20 笔到点的未决支付，用 60 秒租约保证同一笔支付同时只有一个实例处理。实例中断后，租约过期即由其他实例接手。每笔支付先查单，再按结果处理：

| 查单结果 | 处理 |
|---|---|
| 已付款 | 入账并发放，已请求取消或已过期的订单也一样 |
| 渠道已关闭 | 关闭订单 |
| 未付款，未过期 | 稍后再查。创建后 2 分钟内每 10 秒一次，10 分钟内每 30 秒一次，之后每 60 秒一次 |
| 未付款，已请求取消或过期超过 30 秒 | 向渠道关单，确认后订单变为 `cancelled` 或 `closed`。关单时交易刚好变化的，5 秒后重新查单 |

支付宝撤销未扫码的交易时，如果用户恰好付款，会直接退款。支付记为 `refunded`，订单关闭，不发放。如果付款通知已先完成发放，则记录 `mismatch`，由运营核对。

渠道连续失败时，从 15 秒起逐次加倍重试，最长 5 分钟。连续失败 6 次，或遇到信息不符、渠道明确拒绝等重试无法解决的错误时告警，之后继续重试，每次失败再次告警，接收方按支付 ID 去重。告警通过可配置渠道投递（见[日对账与告警](#日对账与告警)），运营可用上面的补查接口重新核对。

## 月度发放与到期

同一个 worker 进程每轮由 `src/growth/schedule.ts` 的 `GrowthSchedule` 处理两类到点工作，时间以数据库时钟为准。

- 月度额度：`growth.membership_periods` 的 `granted_months` 记录已处理的月数，`grant_due_at` 是下一次处理时间。每个周期每轮在一个事务内入账一个月并推进进度。停机错过的月份在启动后逐轮补齐，期间已经结束的周期也照常补发。排队续期的首月在周期开始时发放。随支付入账的首月按账本业务键跳过。月额度为 0 的周期不排期。
- 权益变化：会员和容量包生效或到期时调用 `syncEntitlements`，写入 `growth.entitlements_changed`。桌面端重新请求 `GET /v1/entitlements` 即得到新权益。

多个实例可以同时运行，每个月只入账一次，每次变化只通知一次。单项失败整体回滚，不影响其他账号，从 15 秒起逐次加倍重试，最长 5 分钟。错误码记在周期的 `grant_error_code` 或账号的 `sync_error_code`。连续失败 6 次后每次失败都通过告警渠道投递，修复数据后下一次重试成功即清除计数。

0013 为已有周期登记首月起的排期，worker 启动后补发缺少的月份。

## 冻结巡检

同一个 worker 进程每轮由 `src/billing/patrol.ts` 的 `HoldPatrol` 领取最多 20 笔将在 15 秒内到期或已经到期的 `held` 冻结，时间以数据库时钟为准，多个实例不会同时处理同一笔。巡检通过 `CallCheck`（`src/contracts/ledger.ts`）向网关查调用状态，网关实现是 `cloud/gateway/src/billing/check.ts`。巡检只续租和排队，从不结算或释放，调用的终态与冻结只由网关在同一事务里写入。

| 网关记录 | 处理 |
|---|---|
| 从未取得发送权的 `held` | 到期前不告警。到期时网关标为 `failed`（媒体任务已请求取消的标为 `cancelled`）并释放全部冻结 |
| 在途，且租约有效或下次检查未到点 | 续期 60 秒 |
| `reconciling` 媒体任务有厂商任务 ID 且已安排复查（含到点待认领） | 续期 60 秒，保留原轮询计划。冻结满 24 小时仍无凭证且无有效租约时释放 |
| 已发送但结果未知，租约失效且无法按厂商任务 ID 复查 | 进入人工核查，记 `unverified`，立即告警。核查截止时仍无凭证且没有有效租约，网关关闭调用并以 `expired_unverified` 释放 |
| 查无记录或运行中任务失去进展 | 保持冻结，`review_reason` 记 `unverified` |
| 查询失败 | 保持冻结，记 `check_failed` |
| 仍在运行，但已达冻结最长时限（24 小时） | 保持冻结，记 `over_deadline` |

人工核查从首次发现结果未知时开始，即使首次巡检已晚于原冻结期限。worker 的 `HUA_CLOUD_HOLD_REVIEW_MS` 默认 86400000 毫秒，冻结最多到创建后 24 小时。核查期内不会重复续期。用 `bun cloud/worker/src/index.js review list` 列出待核查项，按 `review --help` 的参数在截止前执行 `review release` 确认未计费，或用 `review settle llm` 按厂商核实的用量结算。仍有厂商复查计划的媒体任务不能人工释放。

其余排队的冻结按过期时长复查，间隔 15 秒到 5 分钟。过期满 5 分钟仍在队列时通过告警渠道投递，之后每次复查再次投递，接收方按冻结 ID 去重。恢复运行后自动移出队列。待核查队列即 `status = 'held' AND review_reason IS NOT NULL`。

worker 读取网关表，数据库须同时执行过 `pnpm --filter @hua/cloud-gateway db:migrate`。网关组装账本时须使用同一个 `maxHoldMs`（24 小时）。0014 为 `billing.billing_holds` 增加 `patrol_at`、`patrol_version` 和 `review_reason`。

## 日对账与告警

API 与 worker 均支持通过环境变量配置运营告警投递渠道（`src/ops/alerts.ts`）：

- `HUA_CLOUD_ALERT_CHANNEL`：可选 `log` 或 `webhook`。未配置 URL 时默认 `log`（输出结构化错误日志）；配置 `HUA_CLOUD_ALERT_WEBHOOK_URL` 时启用 `webhook`。
- `HUA_CLOUD_ALERT_WEBHOOK_URL`：接收 JSON `POST` 的 HTTPS 地址（本机调试与测试允许回环 `http://localhost`、`http://127.0.0.1`、`http://[::1]`），不得在 URL 中内嵌用户名或密码。请求头带 `Idempotency-Key: <dedupe_key>`，接收方按 `dedupe_key` 去重。
- `HUA_CLOUD_ALERT_WEBHOOK_BEARER_TOKEN`：可选 Bearer 密钥，仅在 `webhook` 渠道下作为 `Authorization` 请求头发送，永不写入日志或错误消息。

0017 建立 `ops.reconciliation_runs`（只追加的对账审计记录）和 `ops.reconciliation_days`（按 UTC 自然日的排期与租约）。worker 在当前排队的查单、月度发放和冻结巡检空闲后，由 `src/ops/reconciliation.ts` 的 `DailyReconciliation` 领取已过结算缓冲期（UTC 次日 `00:20:00Z` 起，晚于 15 分钟订单有效期与 30 秒关单宽限）的对账日，停机错过的日期逐日补齐：

1. 在 `repeatable read` 只读快照中按领域分别读取 `payments`、`growth`、`billing`，不跨 schema 联表；仅对报告日需核对的交易在事务外按商户单号向支付渠道只读查单（历史发放关联的旧支付仅作定位引用），查单期间自动续租并逐笔保存查单进度，多实例接力不丢已查结果且最终只落一份审计。
2. 逐笔核对支付与渠道状态/金额/交易号、`mismatch` 支付事件、支付与订单状态/金额、已付订单的会员周期/容量包/充值入账及到点月度发放（含归属账号、金额、同源发放次数与实际发生时间）、未付订单的误发放与孤立发放。
3. 在 `billing` 内按账号核对 `credit_balances.balance` 与全部 `billing_transactions.delta` 之和、未终结冻结总额是否超余额、冻结终态与结算流水/规则快照、月度 `account_quota_usage` 汇总。
4. 无论是否有差异都写入不可修改的 `ops.reconciliation_runs`，绝不覆盖账本、订单或支付状态。发现差异时先持久化 `alert_pending` 再投递告警，投递失败按退避间隔重发，直到确认送达后标为 `discrepancy`。
