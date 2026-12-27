# @hua/entitlement

目录快照的 `current` 表示上次成功检查距今未超过轮询周期和续期宽限之和。宽限由 `catalogGraceMs` 指定，默认 10 分钟，最长为一个轮询周期。没有新版本的成功检查也会续期。重启后首次检查前以缓存写入时间为准。到期立即检查，保留已验签内容，暂停提供新云端调用，直到检查成功。

Host 按 `catalogCheckIntervalMs` 核对系统时间，默认每分钟一次，休眠唤醒后补做错过的检查。失败后按同一间隔重试，最长不超过轮询周期。登录或重连时立即检查。目录出现故障时，在线手动刷新权益也会触发目录检查。

Host 通过 `ctx.entitlements` 读取权益、订阅变化、请求刷新、判断本地订阅功能，并处理会员与加购商品（`offers`）、订单创建与取消（`order`）、订单列表（`orders`）、内存态扫码收款复核（`checkout`）、服务端账务流水（`transactions`）、本会话订单的变化（`watchOrders`）和云端免费询价（`estimate`）。界面可从 `@hua/entitlement/types` 导入只读的 `EntitlementView`。快照使用 Unix 毫秒和十进制整数字符串，余额缺失与余额为零含义不同。余额只供展示，`OrderView` 省略二维码支付链接原文。基础能力始终可用，云端请求由服务端鉴权。Cordis 事件 `hua/entitlement/changed` 与 `hua/cloud/billing-changed` 分别广播快照变化和账务更新信号。

测试用 `new FakeEntitlements({ localFeatures, now, refresh, plans, signedIn })` 注入白名单、时钟、刷新结果与商品表。默认空快照、空白名单，无网络与持久化；未登录也可调用 `offers` 浏览商品价格，建单、扫码复核、查单、流水与询价要求已登录且在线。用 `publish`、`setPlans`、`setMembership`、`seedTransactions`、`setPriceRule`、`expireOrderQr`、`confirmCancel`、`grantOrder` 控制状态与发放，用 `clear` 模拟退出并隔离旧账号的内存订单和幂等键。订阅先发当前值，后续合并连续更新，取消时结束。每次读取重新判断到期与宽限截止时间，模拟定时器唤醒时可调用 `publish` 通知订阅者。

付费来源由 `ctx.connections` 按能力分别保存。权益变化不改变用户选择。

在 Host 加载插件时，`ctx.huaDb` 注册 `entitlement` v1 迁移。严格表 `cloud_cache` 按环境、用户、账号和类型唯一。权益和余额必须绑定用户与账号，公共目录两项均为空。缓存不写入云空间 outbox。

Host 只按当前环境的公钥表选择 Ed25519 公钥，验签后核对声明和账号。JWT 使用 UTC 秒，视图使用毫秒。有效期最长 24 小时，之后最多宽限 7 天，截止时刻立即切换状态。本机时间比 `iat` 早 5 分钟以内仍按有效处理，早得更多则拒收并标记 `HUA_ENTITLEMENT_CLOCK_SKEW`，此码只用于已通过验签与账号核对的令牌，界面据此提示校准系统时间。容差不延长 `exp` 与 `grace_until`。拒收不删除本地缓存行。权益声明、签名和缓存读取错误均不包含在界面数据中，界面只接收脱敏快照和错误码。

`EntitlementCache` 是 Host 内部的缓存，构造时传入 `db`、`account`、按环境返回公钥表的 `keysFor` 和本地功能白名单 `localFeatures`。身份恢复、换号后调用 `await cache.load()`，每次都重新验签。环境、用户和账号都相同的新绑定（断网重连）保留内存值与磁盘记录，只让旧请求失效，余额在下次读取成功前标记过期；换号才清理上一账号的记录。发请求前用 `cache.beginRefresh()` 取得本次绑定，收到权益后调用同一次返回的 `accept(token)`。新请求或换号会使旧结果失效。退出或撤销时调用 `cache.clear()` 清理该绑定的权益和余额；没有可用绑定时调用 `cache.clearAll()` 删除所有账号的私有行并保留公共目录。两者清理失败都向调用方抛出。读取用 `getState(offline)` 和 `allowsLocal(feature)`，不触发网络。验签失败保留已有可信值并标记 `HUA_ENTITLEMENT_INVALID`，缓存读写失败标记 `HUA_ENTITLEMENT_CACHE_UNAVAILABLE`，已验证的内存值仍可用。

同一登录绑定下，磁盘恢复和联网刷新可以并行。加载不会取消联网请求，刷新未成功时仍可恢复可信缓存。磁盘恢复成功后，联网验签错误仍保留到下次联网验签成功或清理绑定。最新联网响应通过验签后立即替换内存权益，仍在验签的磁盘旧值随即失效。

降档后若写入失败，Host 尝试删除磁盘旧权益，本次运行只使用已验证的内存值，直到成功写入。若删除也失败，磁盘旧记录可能保留到下次启动。退出清理失败时，后续加载或刷新会先重试清理，成功后才能读取下一次登录的缓存。

`CloudEntitlements` 实现真实的 Host 权益与余额同步服务。构造时传入 Cordis `ctx` 以及 `db`、`account`（提供 `current`、`request`、`watch`）、`keysFor`，可选 `localFeatures`、`now`、`refreshLeadMs`、`retryBackoffMs`、`maxRetryBackoffMs`、`billingDedupeLimit`。它会：

- 订阅 `account.watch`：登录、换号或重连时并行恢复磁盘缓存并触发 `GET /v1/entitlements` 与 `GET /v1/billing/overview`（重连刷新失败时沿用可信旧值）；断网时中止在途请求并保留已验证缓存（余额标记为过期）；退出或绑定失效时中止请求、清理私有缓存并清空内存视图。账号服务报告 `signed-out` 时（含冷启动时会话已撤销、已过期或属于其他云环境）删除全部私有行，公共目录保留；断网冷启动不删除。
- 独立更新与合并刷新：同一在线绑定的并发 `refresh()` 共享在途请求，单个调用方取消不会中止其他调用方；任一项失败时保留对应可用旧值并仅上报脱敏错误码。
- 账务通知与定时器：监听 `hua/cloud/billing-changed` 按 `(operation, reference, status)` 去重并合并刷新余额（在途时标记一次尾随刷新）；在状态变更时触发 `watch` 与 `hua/entitlement/changed`；按当前时钟调度到期前主动刷新以及 `exp`/`grace_until` 边界切换；在线处于宽限或过期状态时继续刷新，服务端仍返回旧权益时每隔 `maxRetryBackoffMs` 复查。
- 重试：网络错误、408、429 和 5xx 按接口分别退避重试，自行计算的延迟从 `retryBackoffMs` 翻倍到 `maxRetryBackoffMs`，断网、退出或卸载时取消。服务端的 `Retry-After` 不受该上限限制，期间的定时器、账务通知、重连和手动 `refresh()` 都不发请求；自行退避期间账务通知并入待发重试，手动 `refresh()` 和重连立即请求。

会员周期定时刷新：每次刷新权益时另读 `GET /v1/membership`，在会员到期、容量包到期和下一次发放额度的时刻重读权益与余额。服务端 worker 到点后才入账，所以之后 5 秒、1 分钟、5 分钟各补读一次。等待期间每隔 `scheduleCheckIntervalMs`（默认 10 分钟）核对当前时间，休眠醒来后最多晚这么久。本机时钟偏快时持续补读，直到服务端也越过该时刻。读取会员周期失败不影响权益视图，瞬时故障按 `maxRetryBackoffMs` 重试。断网、换号和退出时停止计时。

`CloudEntitlements` 还实现 `offers/order/orders/checkout/watchOrders/transactions/estimate`，账号对象需另外提供 `requestPublic`，供未登录浏览价格：

- 重启检查只读当前账号的本机状态。建单和取消请求在途、待付二维码有效、取消待确认时阻止更新。从列表或详情首次读到的待付单也会阻止更新，直到订单或二维码中较早的一项过期。读取待付单不会启动轮询。已付款从首次观察到付款起最多等 10 分钟，到账即放行。
- 写请求不自动重试。在途幂等键按账号存在内存中，超时后调用方用原键和原参数重发；同键换参数直接报 `HUA_ORDER_KEY_CONFLICT`，不发请求。202 回执按订单号读当前状态。
- 订单金额与建单时确认的金额不符时，`order` 和 `checkout` 报 `HUA_PRICING_CHANGED`，不返回二维码。二维码只随 `checkout` 返回值交给调用方。
- 建单返回 202 时可能还没有二维码。此时用原键重发 `order` 才会让服务端继续取码，只重复 `checkout` 没有作用。
- `checkout` 打开未结束的订单后每隔 `orderPollIntervalMs`（默认 3 秒）查原单，发放、关闭、明确拒绝、退出、卸载或超过订单有效期后 `orderPollTailMs`（默认 5 分钟）停止，遵守 `Retry-After`。
- 取消只登记请求，订单先变为 `cancel_requested`。等待确认的订单（取消中，或已付款待发放）一直查到有结果，不受上述时限约束，间隔随等待时间增加到 `maxRetryBackoffMs`。重启后从 `orders` 列表读到这类订单时接着查。`orderPhase` 把订单、支付和发放状态归纳为界面使用的一个状态。
- `watchOrders` 先返回本会话跟踪的订单，之后在任一订单变化时返回最新全部，换号或退出后为空。Host 和界面用 `isOrderRegression` 拒绝迟到的待付响应，保留确认进度或最终结果。此时 `checkout` 不再返回付款码。
- 本会话下单或扫码过的订单首次查到已发放时发 `hua/cloud/billing-changed`（`operation: 'order'`、`status: 'granted'`），权益与余额都重读，在途请求结束后再读一次。
- 换号或退出后，迟到的响应报 `HUA_ACCOUNT_NOT_SIGNED_IN`，不交给调用方。非 2xx 响应转为 `CloudHttpError`，无法解码的响应报 `HUA_ACCOUNT_PROTOCOL_ERROR`，不附带响应内容。

产品 profile 中，插件启动时立即校验 `Config`（权益公钥与目录公钥不得共用密钥，否则启动报错）。`catalogApiBaseUrl` 非空时，插件导入目录公钥、装配 `CatalogCache` 并挂载为 `ctx.huaCatalog`；`catalogArtifactOrigins` 省略或为空时默认仅信任 `catalogApiBaseUrl` 同源。`catalogApiBaseUrl` 为空（`HUA_CLOUD_ENVIRONMENT=none` 或显式设置 `HUA_ACCOUNT_API_BASE_URL=''`）时不创建目录缓存并记录警告；此时 `@hua/account` 也按未接入状态启动。目标环境未配置目录公钥时仅校验本地缓存并记录 `HUA_CATALOG_INVALID` 警告，不发起注定验签失败的联网轮询；离线、网络失败、缓存不可用或验签失败时保留内置内容或上次有效的缓存，按错误码记录警告（不泄露原始内容或密钥），并通过 `huaEntitlements` 快照的 `catalogStatus` 同步给 `@hua/ui-account` 展示用户可见提示，同步恢复后自动清除。在账号服务（`ctx.huaAccount`）存在时启动 `CloudEntitlements`，提供 `ctx.entitlements`，并用 `huaEntitlements` Remote 发布 `state`、`watch`、`refresh`、`offers`、`order`、`orders`、`checkout`、`watchOrders` 和 `transactions`。`offers` 合并全部商品页。`checkout` 在 Host 把支付链接编码成二维码图形，链接原文不经过 Remote。验签公钥来自插件配置 `publicKeys`：键为账号 API 的 origin，值是 `db:entitlement-keys` 列出的 `{ kid, x }`。没有配置公钥的环境一律验签失败（`HUA_ENTITLEMENT_INVALID`），余额与价格仍可读取。目录公钥在 `catalogPublicKeys` 中按同样格式配置，不得与权益公钥共用密钥，装配 `CatalogCache` 时用 `importCatalogKeys(config)` 取得 `keysFor`。`hua-base` 从 `HUA_ENTITLEMENT_PUBLIC_KEYS`、`HUA_CATALOG_PUBLIC_KEYS`（JSON）和 `HUA_ACCOUNT_API_BASE_URL` 读取，并仅在开发环境且未停用云端时解析可选 `HUA_CATALOG_ARTIFACT_ORIGINS`（JSON 数组）；安装包由主进程按随包的云端环境覆盖全部变量（含将 `HUA_CATALOG_ARTIFACT_ORIGINS` 置为 `'[]'`），且随包配置若共用权益与目录公钥会抛出 `CloudKeyReuseError` 终止启动。`estimate` 只供 Host 使用，响应的用量或规格与请求不符时报 `HUA_ACCOUNT_PROTOCOL_ERROR`。

`CatalogCache` 负责同步签名公共目录（`models`、`pricing`、`prompts`、`templates`），与账号权益隔离，写入 `cloud_cache` 中 `subject = ''`、`account_id = ''`、`kind = 'catalog'` 的单条记录。启动调用 `start()` 会先从磁盘加载并重新验签与核对字节长度和 SHA-256，再请求免令牌的 `GET /v1/catalog/latest?kinds=...&since=...`（仅带 `X-Hua-Device-Id`、`X-Client-Platform`、`X-Client-Version`，拒绝重定向），并按 `pollIntervalMs`（默认 6 小时）周期刷新。批次中所有清单都通过 Ed25519 验签、受信来源 URL、版本递增、流式字节长度、SHA-256 与 UTF-8 JSON 校验后才在同一 SQLite 事务中原子替换并推进游标；任何旧版本、重复/非预期类型、损坏制品、重定向、网络或写盘失败都会保留上一可信版本和游标，并发 `sync` 合并为单次在途请求。
