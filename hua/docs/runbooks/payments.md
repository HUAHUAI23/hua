# 支付宝与微信支付联调手册

给产品负责人接入真实支付用。照着第 4 节逐步做，每步对得上「预期结果」再做下一步。手册只写配置项的名称，任何真实的密钥、口令、连接串都不要写进仓库、聊天、Issue 或 PR。

代码已经用假渠道跑通全部流程（下单、扫码、通知、发放、重复通知、丢通知后查单、取消、过期、迟到的付款、重启、换密钥），见 `cloud/api/test/payment-flow.test.ts`。联调要验证的是商户资料、网络和配置。

## 0. 开始前

需要技术同事先准备好下面几项：

| 项目 | 要求 |
|---|---|
| 云端服务 | `api` 和 `worker` 两个进程已部署。`worker` 至少一个，没有它，取消、过期、丢通知的订单都不会处理。部署方式见 `cloud/` 下的部署说明（任务 CLD-DEPLOY-1） |
| 数据库与缓存 | PostgreSQL（能创建 `btree_gist` 扩展）和 Redis |
| 域名 | 公网可访问的 HTTPS 域名，服务挂在域名根路径下（不能带 `/xxx` 前缀）。微信支付要求域名已备案 |
| 服务器时间 | 开启自动对时。与微信差 5 分钟以上时验签会失败 |
| 桌面端 | 指向上面这个域名的版本，见第 2.5 节 |

下文的命令在部署了代码的服务器上、仓库根目录执行。用容器部署时进入 `api` 容器，在 `cloud/api` 目录用 `bun src/scripts/ops.ts …` 代替 `pnpm --filter @hua/cloud-api db:ops …`，其他脚本同理（文件名见 `cloud/api/package.json`）。命令里的文件路径一律写绝对路径。

## 1. 商户资料

两个渠道互相独立，可以先只做一个。

### 1.1 支付宝（当面付，扫码付款）

在支付宝开放平台和商家平台准备：

- 已实名的企业或个体商户账号，已签约开通「当面付」。
- 一个应用，记下应用 ID（`app_id`）。应用已上线并绑定当面付。
- 接口加签方式选**公钥模式**（不是证书模式），算法 RSA2。用支付宝密钥工具生成一对应用密钥，把应用公钥填到开放平台。
- 需要保存两样：**应用私钥**（自己生成的）和**支付宝公钥**（开放平台给出的）。支付宝公钥和应用公钥长得很像，别填反。
- 商户 PID（`2088` 开头的 16 位数字）。

想先不花钱试一遍，可以用开放平台的沙箱环境，它有独立的应用 ID、密钥、PID 和沙箱版支付宝。

### 1.2 微信支付（Native 扫码付款）

在微信支付商户平台准备：

- 微信支付商户号（`mchid`），已开通「Native 支付」。
- 与商户号绑定的 AppID（`wx` 开头，公众号、小程序或开放平台应用均可）。
- **商户 API 证书**：下载得到的私钥文件 `apiclient_key.pem`，以及证书序列号。
- **APIv3 密钥**：自己设置的 32 位英文、数字或符号（不含空格）。
- **微信支付公钥**及其公钥 ID（`PUB_KEY_ID_` 开头）。用公钥模式，没有有效期问题。

微信支付没有沙箱，只能用小额真实付款验证。

## 2. 全部配置项

### 2.1 服务进程的环境变量

放在服务器的密钥库或只有服务账号可读的环境文件里。

| 名称 | 谁需要 | 内容与来源 |
|---|---|---|
| `HUA_CLOUD_ENV` | api、worker、运维命令 | 固定填 `development`。当前代码只接受这个值，正式环境也这样填 |
| `HUA_CLOUD_DATABASE_URL` | api、worker、运维命令 | PostgreSQL 连接串，来自数据库 |
| `HUA_CLOUD_PUBLIC_URL` | api、worker、运维命令 | `https://你的域名`。回调地址由它拼出 |
| `HUA_CLOUD_PAYMENT_KEYS` | api、worker、运维命令 | 加密渠道密钥用，自己生成。格式 `{"active":"1","keys":{"1":"<密钥>"}}`，密钥用 `openssl rand -base64 32` 生成。**和数据库一起备份，丢了就打不开已存的渠道配置**。api 缺少它时下单和回调接口不存在 |
| `HUA_CLOUD_REDIS_URL` | api | Redis 连接串 |
| `HUA_CLOUD_JWT_SECRET` | api | 登录令牌签名口令，至少 32 个字符，`openssl rand -base64 48` 生成 |
| `HUA_CLOUD_ENTITLEMENT_KEYS` | api、密钥命令 | 加密权益签名私钥用。格式同 `HUA_CLOUD_PAYMENT_KEYS`，用另一把密钥。缺少它时桌面端看不到会员权益 |
| `HUA_CLOUD_API_HOST`、`HUA_CLOUD_API_PORT` | api | 选填，监听地址与端口，默认 `0.0.0.0:3100` |
| `HUA_CLOUD_ISSUER`、`HUA_CLOUD_AUDIENCE` | api | 选填，保持默认 |
| `HUA_CLOUD_TEST_USERNAME`、`HUA_CLOUD_TEST_PASSWORD` | 建测试账号时 | 自己定。用户名填邮箱格式。`HUA_CLOUD_TEST_DISPLAY_NAME` 选填 |
| `HUA_CLOUD_PAYMENT_CREDENTIALS_FILE` | 启用渠道时的运维命令 | 第 2.2 节凭据文件的绝对路径 |

支付宝和微信的商户资料**不是**环境变量。它们只在启用渠道时读一次，加密后存进数据库。

### 2.2 渠道凭据文件

启用渠道时临时创建，权限设为 600，启用成功后删除。需要哪个渠道写哪一段。密钥可以写成一行 Base64（去掉 `-----BEGIN …-----`、`-----END …-----` 两行和所有换行）。

```json
{
  "alipay-main": {
    "app_id": "<支付宝应用 ID>",
    "environment": "production",
    "private_key": "<应用私钥>",
    "alipay_public_key": "<支付宝公钥>"
  },
  "wechat-main": {
    "app_id": "<微信 AppID>",
    "private_key": "<apiclient_key.pem 的内容>",
    "certificate_serial_number": "<商户 API 证书序列号>",
    "api_v3_key": "<APIv3 密钥>",
    "platform_public_key": "<微信支付公钥>",
    "platform_key_id": "<PUB_KEY_ID_…>"
  }
}
```

支付宝沙箱把 `environment` 写成 `sandbox`。微信支付不要写 `environment`。

### 2.3 渠道文件

每个渠道一个。支付宝 `channel-alipay.json`：

```json
{ "provider": "alipay", "key_ref": "alipay-main", "merchant_id": "<2088 开头的 PID>", "expected_version": "0", "enabled": true }
```

微信支付 `channel-wechat.json`：

```json
{ "provider": "wechat", "key_ref": "wechat-main", "merchant_id": "<商户号 mchid>", "expected_version": "0", "enabled": true }
```

`key_ref` 对应凭据文件里的名称。`expected_version` 是这个渠道当前的版本号，第一次填 `"0"`，以后每改一次都要填 `db:ops status` 里显示的版本号，防止覆盖别人的修改。

### 2.4 联调商品文件

两个一分钱商品，只用于联调。`price_minor` 的单位是分。

`trial-credits.json`（额度包）：

```json
{ "expected_version": "0", "enabled": true, "product": {
  "kind": "credit_top_up", "price_minor": "1", "currency": "CNY", "method_ids": ["alipay", "wechat"], "credits": "1" } }
```

`trial-pro.json`（一个月专业版）：

```json
{ "expected_version": "0", "enabled": true, "product": {
  "kind": "membership", "tier": "pro", "period_months": 1, "price_minor": "1", "currency": "CNY",
  "method_ids": ["alipay", "wechat"], "features": [],
  "quotas": { "monthly_credits": "1", "concurrency": 1, "space_quota_bytes": "0" } } }
```

只做一个渠道时，`method_ids` 可以只写那一个。上架后所有用户都能看到，联调结束要下架（第 4 节最后一步）。

### 2.5 桌面端

请技术同事完成：

- 安装包：按 `apps/desktop/packaging/README.zh.md` 填写云端环境后打包。打包配置还要求网关地址和目录公钥。
- 从源码启动：设置 `HUA_ACCOUNT_API_BASE_URL`（你的 `https://域名`）和 `HUA_ENTITLEMENT_PUBLIC_KEYS`（格式 `{"https://你的域名":[{"kid":"…","x":"…"}]}`）。

两种方式用到的公钥来自第 4 节第 6 步。

## 3. 回调地址

| 渠道 | 地址 |
|---|---|
| 支付宝 | `https://你的域名/v1/payments/notify/alipay` |
| 微信支付 | `https://你的域名/v1/payments/notify/wechat` |

系统在每次下单时把地址发给渠道，两边的后台**不需要**另外填写。要保证的是：渠道的服务器能从公网用 POST 访问到；网关、防火墙、CDN 不能要求登录或弹验证、不能改请求内容，必须原样转发请求头（微信支付用 `Wechatpay-` 开头的请求头验签）。

## 4. 逐步核对清单

「日志」指 api 和 worker 进程的输出。

| 步 | 操作 | 预期结果 | 出错时看哪里 |
|---|---|---|---|
| 1 | 按 2.1 配好环境变量 | 变量齐全 | 启动时报 `Invalid Cloud API configuration for: 名称`，就是该项缺失或格式不对 |
| 2 | `pnpm --filter @hua/cloud-api db:migrate` | `Cloud API migrations are up to date` | 数据库连接串、数据库账号权限（`btree_gist`） |
| 3 | 启动 api 和 worker，访问 `https://你的域名/health` | 返回 `{"status":"ok"}`，worker 日志有 `Cloud worker started` | 域名解析、证书、反向代理、Redis 连接 |
| 4 | 在任意一台外网电脑执行 `curl -i -X POST https://你的域名/v1/payments/notify/alipay`，微信同理换成 `wechat` | 状态 500。支付宝返回 `fail`，微信返回带 `"code":"FAIL"` 的内容（没有签名所以被拒绝，说明请求到了服务） | 返回 404：没配 `HUA_CLOUD_PAYMENT_KEYS` 或代理改了路径。超时、403、验证页面：网关或防火墙拦截 |
| 5 | 设好测试账号的两个变量，`pnpm --filter @hua/cloud-api db:seed-test-user` | `Development test account created` | 账号已存在时会失败，换个用户名或直接用原账号 |
| 6 | `pnpm --filter @hua/cloud-api db:entitlement-keys stage`，记下输出里新密钥 `publicKey` 下的 `kid` 和 `x`，再执行 `db:entitlement-keys activate <kid>` | 该密钥状态为 `active` | `HUA_CLOUD_ENTITLEMENT_KEYS` 是否配置 |
| 7 | 打开桌面端，设置里的账号页点「登录」，在浏览器用测试账号登录并确认设备 | 账号页显示已登录、免费版 | 桌面端地址是否指向你的域名。提示「会员权益校验失败」：公钥没配对 |
| 8 | 写好 2.2、2.3 的文件，执行 `HUA_CLOUD_PAYMENT_CREDENTIALS_FILE=/绝对路径/credentials.json pnpm --filter @hua/cloud-api db:ops put payment-methods/alipay /绝对路径/channel-alipay.json`（微信把 `alipay` 换成 `wechat`），成功后删除凭据文件 | `200 {"version":"1","enabled":true,"provider":"…"}` | 见第 7 节「启用渠道报错」。这一步只检查格式，密钥对不对要到第 10 步才知道 |
| 9 | `pnpm --filter @hua/cloud-api db:ops put products/trial-credits /绝对路径/trial-credits.json`，会员商品同理用 `products/trial-pro` | `200 {"version":"1"}` | `400` 看文件格式，`409` 说明版本号不对，见 `db:ops status` |
| 10 | 桌面端账号页「查看会员与价格」→ 额度包 → 购买 → 选支付方式 → 「下单并扫码支付」 | 几秒内出现二维码 | 「此支付方式暂不可用」：渠道未启用。没有二维码或订单直接关闭：日志 `Payment creation failed` 的 `code`，对照第 7 节 |
| 11 | 用手机扫码，付 0.01 元 | 手机显示付款成功，桌面端订单变「已发放」，可用额度加 1 | 按第 5 节查 |
| 12 | 按第 5 节核对这笔付款 | 四项都符合 | 第 5 节 |
| 13 | 再下一单，不付款，在订单里点「取消订单」 | 先显示「确认中」，一分钟内变「已取消」。此后扫旧二维码付不了款 | worker 是否在运行；`db:ops status` 的 `last_error_code` |
| 14 | 再下一单，不付款，等 17 分钟 | 订单变「已关闭」 | 同上 |
| 15 | 再下一单，停掉 api 和 worker，扫码付款，再启动两个进程 | 两分钟内订单变「已发放」，额度只加一次 | 同第 5 节。渠道会在之后补发通知，属正常 |
| 16 | 买一次 `trial-pro`（会员），付 0.01 元 | 账号页变为专业版并显示到期时间，额度再加 1 | 订单已发放但界面没变：点「刷新」；仍不变查第 6 步的公钥 |
| 17 | 把两个商品文件改成 `"expected_version": "1", "enabled": false`，重复第 9 步 | `200 {"version":"2"}`，桌面端价格列表里不再出现 | `409`：版本号不对 |

第二个渠道要重做第 8 步和第 10 至 15 步。第 16 步做一次即可。若用第二个渠道再买一次会员，会按续费处理：到期时间顺延一个月，这个月的额度到续费生效时才发。

## 5. 小额真实付款怎么核对

执行 `pnpm --filter @hua/cloud-api db:ops status`，在 `Latest payments` 里找到这一笔（最新的在最上面）：

| 核对项 | 应当是 |
|---|---|
| 系统记录 | `amount_minor` 为 `1`，`payment` 为 `succeeded`，`order` 为 `paid`，`grant` 为 `granted`，`last_error_code` 为空 |
| 回调到达 | `notified` 为 `true`。`settled_by` 是 `notify` 或 `scheduler` 都可以 |
| 渠道账单 | 支付宝商家平台或微信支付商户平台里有一笔 0.01 元的收款，商户订单号等于 `trade_no` |
| 用户所见 | 订单「已发放」，「额度流水」里有一条入账 |

`notified` 为 `false`（等一分钟后仍是）说明钱和发放都没问题，但**回调没有进来**，系统是靠定时查单发放的。上线前必须解决：回到第 4 节第 4 步检查网络；日志里有 `Payment notification rejected` 时看它的 `code`。

联调的钱在渠道后台手工退款。系统目前不处理退款：已发放的额度和会员不会收回。支付宝全额退款后会发来「交易关闭」通知，日志出现 `Payment facts do not match`，并在一天左右内重复，属预期。

单笔需要重新向渠道查询时，用 `status` 里的 `payment_id`：`pnpm --filter @hua/cloud-api db:ops sync <payment_id>`。

## 6. 关闭渠道

把渠道文件改成 `"enabled": false`，`expected_version` 填当前版本号，执行（不需要凭据文件）：

```sh
pnpm --filter @hua/cloud-api db:ops put payment-methods/alipay /绝对路径/channel-alipay.json
```

预期 `200`，`enabled` 为 `false`。之后该渠道不能下新单（桌面端提示「此支付方式暂不可用」）。已经下的单照常收款、查单和关单。重新开启时照第 4 节第 8 步做，版本号填当前值。

渠道后台的密钥和应用至少再保留 30 分钟。之后运行 `pnpm --filter @hua/cloud-api db:ops status`，核对下面两张表：

1. `Unresolved payments by provider`：找到要关闭的渠道（`alipay` 或 `wechat`）。`unresolved` 统计该渠道所有版本中仍在创建（`creating`）或等待付款（`pending`）的支付，必须为 `0`。同时记下该渠道的 `last_activity_date`（该渠道最近一次支付活动所在的 UTC 日期）。`Latest payments` 只显示所有渠道合计最近 10 笔，不能用来判断是否可以关停。
2. `Daily reconciliation`：日对账在 UTC 次日 `00:20`（北京时间 `08:20`）之后才向渠道查前一天的交易。找到 `report_date` 等于 `last_activity_date` 的那一行（如果该渠道从来没有支付，`last_activity_date` 为空，不需要等对账），确认 `status` 已为 `clean`（无差异）或 `discrepancy`（有差异已告警），且更早的日期也没有停在 `pending` 的行。

**只有 `unresolved` 为 `0`，且最后一批交易所在 UTC 日期的日对账已完成（`clean` 或 `discrepancy`），才能撤掉密钥、关闭应用或更换商户。** `Daily reconciliation` 里还没有那一天的行、`status` 仍是 `pending` 或 `alert_pending` 时，保持 api、worker 和密钥运行，稍后再查；若 `pending` 持续重试，按该行的 `last_error_code` 处理。也可以直接查库：`SELECT report_date, status, attempts, last_error_code FROM ops.reconciliation_days ORDER BY report_date DESC LIMIT 10;`；要确认更早的日期没有遗留未完成项，加查 `SELECT report_date, status, attempts, last_error_code FROM ops.reconciliation_days WHERE status IN ('pending', 'alert_pending') ORDER BY report_date;`。

## 7. 换密钥与出错对照

### 换密钥

- **换渠道的密钥**（应用密钥、支付宝公钥、商户证书、APIv3 密钥、微信支付公钥，应用 ID 和商户号不变）：先在渠道后台换，紧接着按第 4 节第 8 步用新凭据启用（版本号填当前值）。两步之间下的单会失败，挑没人付款的时候做。旧订单和日对账会自动改用新密钥查单和关单，新旧密钥签的通知都接受。
- **换应用 ID 或商户号**：这是换了收款主体。先按第 6 节关闭并确认满足关停条件，再用新资料启用。
- **换 `HUA_CLOUD_PAYMENT_KEYS`**：在 `keys` 里**增加**一个新版本（如 `"2"`）并把 `active` 指向它，旧版本保留，重启 api、worker。之后按第 4 节第 8 步重新启用一次渠道（需要凭据文件，版本号填当前值），让配置用新密钥加密。旧版本至少保留到重新启用渠道前下的订单全部完成，并且这些订单最后有变动那天的日对账也已完成（`clean` 或 `discrepancy`）；否则查单、关单和日对账都无法打开下单时的渠道版本。

### 启用渠道报错

| 返回 | 原因 |
|---|---|
| `503`，`field` 为 `key_ref` | 凭据文件路径没设对，或里面没有 `key_ref` 指的那一段 |
| `400`，`field` 为某个字段名 | 该字段格式不对。私钥、公钥报错常见原因是复制不全或填反 |
| `409 HUA_ADMIN_VERSION_CONFLICT` | `expected_version` 不是当前版本 |
| `409 HUA_PAYMENT_METHOD_CONFLICT` | 同一渠道已有另一个名称的配置处于启用状态 |

### 日志和 `last_error_code`

| 代码 | 含义与处理 |
|---|---|
| `ALIPAY_NETWORK_ERROR`、`WECHAT_NETWORK_ERROR` | 服务器访问不到渠道，检查出网 |
| `isv.invalid-signature`、`WECHAT_SIGN_ERROR` | 渠道不认我们的签名：应用私钥（支付宝）或商户私钥、证书序列号（微信）与后台不一致 |
| `ALIPAY_RESPONSE_SIGNATURE_INVALID`、`WECHAT_RESPONSE_SIGNATURE_INVALID` | 我们验不过渠道的签名：支付宝公钥、微信支付公钥或公钥 ID 填错 |
| `ACQ.ACCESS_FORBIDDEN`、`isv.insufficient-isv-permissions`、`WECHAT_NO_AUTH` | 当面付或 Native 支付未开通、应用未上线 |
| `WECHAT_APPID_MCHID_NOT_MATCH` | AppID 没有绑定到这个商户号 |
| `NOTIFY_SIGNATURE_INVALID` | 回调验签失败：公钥填错、服务器时间不准，或代理改了请求 |
| `NOTIFY_DECRYPT_FAILED` | 微信 APIv3 密钥填错。下单和查单正常，只有回调失败 |
| `NOTIFY_MERCHANT_MISMATCH` | 回调里的应用或商户号与配置不一致 |
| `HUA_PAYMENT_MISMATCH` | 金额、交易号或状态与订单矛盾，系统不发放。对照渠道账单人工处理 |
| `Payment needs an operator`（日志） | 某笔支付连续查不到结果，按同一行的 `code` 处理，修好后会自动继续 |

表里没有的代码是渠道原样返回的错误码，到渠道的文档里查。
