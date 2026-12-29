# @hua/ui-account

桌面端在侧栏底部提供账号入口，收起后仍可通过图标直接打开设置中的账号页。未加载账号插件时不显示入口。

等待授权时，账号页显示短码和 10 分钟有效期，可复制短码、打开云端验证页或取消登录。浏览器拒绝复制时可手动选中短码。新申请会清除上一次的复制提示。

Registers the hua account page in the shared Settings shell through the `./client` entry. The package root is a Host-safe no-op entry, so Host startup does not load React. The page displays the Host-owned login phase, account display name, membership tier and end date, cloud credit balance (available, held, used this month), cloud space capacity with active add-ons, the time of the last sync, and a manual refresh. It reads the entitlement snapshot and sellable plans from `ctx.remote.huaEntitlements`, provided by `@hua/entitlement`. Plan prices are readable without signing in. An unsynced value reads “Not synced yet” and a real zero reads 0. Offline, the page shows the cached snapshot with its last sync time and grace deadline; an expired or unverified entitlement no longer shows its quotas. Signed-in users can buy a plan, add-on or credit pack, review orders, and filter the server-side credit ledger by time, type and model ID. Account tokens never reach the Client. English and Chinese labels, locale-formatted numbers and dates, loading feedback, offline/error recovery, and browser-login controls are owned by this package.

A purchase confirms the plan, price and payment method (Alipay or WeChat Pay), places the order, then draws the QR code that the Host encoded. The payment link itself never reaches the Client. `OrderDesk` keeps one idempotency key per purchase intent until the Host answers, so repeated clicks and retries after a timeout do not place a second order. It lives as long as the plugin, not the page. When an order has no code yet, opening it resends the original intent once. Order changes arrive through the `watchOrders` stream; leaving the page does not stop the Host from checking. A cancelled order reads “Confirming” until the payment provider answers. An unrecognized payment method or order status changes only the text and actions of that order. The membership period and prices are read again whenever the Host accepts a new entitlement token.

订单列表和付款页优先用订单快照中的商品内容生成名称；不认识的商品类型只影响该条订单，显示通用名称和订单号，不显示内部标识。旧服务端省略快照时，只匹配商品标识和版本都一致的在售商品，否则显示通用名称。

The page opens the verification URL through the Desktop web view's external-navigation handler. Sign-in, retry, cancellation, and sign-out use `ctx.remote.huaAccount` and receive snapshots from its Remote stream.

客户端 `ctx.huaCloudStatus` 订阅同一份账号、权益和语言状态，供模型设置、对话和画布显示会员、可用额度、同步时间与云端禁用原因。缓存余额仅供显示。
