# @hua/account

Host account service for hua Desktop and hua Web. It performs browser authorization with PKCE, restores sessions by rotating the saved refresh token, exposes a token-free account snapshot, and signs out locally before requesting server revocation.

`apiBaseUrl` defaults to the local CLD-0 API at `http://127.0.0.1:3110`. HTTP is accepted only for loopback development addresses. Other API origins must use HTTPS. `cloudEnvironment` names the environment (`development` by default). With `none`, both addresses are ignored, the snapshot stays at `not-connected`, no request is sent, and saved credentials are neither read nor deleted. Packaged applications fix all three values at build time. The package requires `@hua/db` for the stable device id and `@hua/account-platform` for secure storage, browser launch, and the custom-protocol callback.

Host 只在内存中持有访问令牌。刷新令牌由桌面主进程或部署机的加密凭据服务保管，不进入 Remote 快照或日志。

The generated `./remote` subpath is consumed by `@hua/ui-account`; `./types` exposes the token-free Client snapshot types.

Desktop session restoration checks for the encrypted refresh-token file before querying system secure storage. With no saved token, startup settles to `signed-out` without opening or probing the OS keychain; unavailable storage while reading or writing a saved token is reported in the account snapshot.

[浏览器版登录](../../../docs/design/web-6.md)由 Host 发起并轮询。申请短码前检查密钥保护方式。断网或云端返回可重试的 5xx 时，Host 在短码有效期内延长轮询间隔。取消后停止轮询，已发出的兑换仍等待响应，以便撤销迟到的会话。浏览器版撤销遇到断网或可重试的响应时重试一次，服务端要求等待超过请求超时时间时直接停止。取消或退出后仍无法确认撤销时，账号页提示用户检查设备列表。账号页只显示短码和同源验证链接。未配置 `HUA_ACCOUNT_API_BASE_URL` 时不提供登录。

浏览器登录与会话恢复互斥。`startSignIn()` 等待正在进行的恢复结束。登录尝试结束前，`retry()` 直接返回当前快照，避免旧账号的刷新或 `/me` 响应覆盖新凭据和绑定。

Host 通过 `ctx.huaAccount.current()` 取得由 `/me` 确认的只读绑定。将原对象传给 `request(binding, operation, signal)` 读取账号、签名权益或余额，调用方负责解析响应。离线时绑定只供本地校验，退出、重新绑定或卸载会取消旧请求。两个方法均不发布为 RPC。CLD-0 的读取端点仍为 `state`。

Host 只按受限 `CloudOperation` 操作名构造 Cloud API（`apiBaseUrl`）或 AI 网关（`gatewayBaseUrl`，同样要求 HTTPS 或本地回环）的方法、路径、幂等键与 JSON 请求体，忽略调用方附带的任意地址与认证头，禁止跟随重定向。`requestPublic` 仅支持无需登录的公开商品列表（`listPlans`）与签名目录增量读取（`getLatestCatalog`），同样不发布为 RPC。`readCloudHttpError` 将非 2xx 响应解析为脱敏的 `CloudHttpError`（`code`、`retryable`、`retryAfterMs`、`details`），不向界面暴露响应正文。

普通请求受 `requestTimeoutMs`（默认 10,000 毫秒）限制。网关收到模型首个输出后才返回对话响应头，因此对话请求改用 `streamHeaderTimeoutMs`（默认 120,000 毫秒），只限制等待响应头的时间，不限制之后的输出。两种请求失败时都报 `HUA_ACCOUNT_UNAVAILABLE`，原始错误在 `cause` 中。付费调用方用 `failedBeforeDelivery(cause)` 判断请求是否确定没有送达。返回 `false` 时（包括响应头超时）服务端可能已受理，须按结果未知处理。

测试可用 `createFakeCloudAccess(respond)` 注入内存响应，通过 `bind`、`goOffline`、`clear` 切换身份和在线状态。fake 不读取凭据。

主进程沿用 `account-refresh-token.enc` 的加密与原子替换。Host 写入的 v1 记录只含刷新令牌、API 源和最近一次 `/me` 确认的用户与账号 ID。首次确认前身份为空，旧版裸令牌也按未绑定处理。绑定持久化成功后才发布登录状态。登录代次只在进程内生成。

冷启动断网时，只有当前环境已确认的绑定可供 Host 校验本地权益。未绑定时保持免费。不同环境的记录不会用于刷新或远端撤销。刷新后 `/me` 返回不同用户或账号时清除凭据，须重新登录。

退出时立即清空内存身份、取消在途请求并停止发布旧代次的结果。已经开始的安全写入完成后再删除本地记录，删除失败报告钥匙串错误。迟到的轮换令牌只用于删除成功后的服务端撤销。

Host 发出刷新请求前，先把旧密文原子替换为不含令牌的轮换标记。写标记失败时不发送请求。确认 DNS 解析或建立连接失败时，恢复原记录与已确认的离线绑定。等待响应头超时、连接中断等无法确定轮换结果的情况会清除标记并提示重新登录。

轮换成功后，未绑定的记录先保存新令牌。已有绑定时，Host 在核验 `/me` 期间仅在内存中保留新令牌。身份一致或网络不可用时，才将新令牌与已确认的绑定一起写回。若收到 401 或身份不符，立即清空内存绑定并删除轮换标记。

收到 `/me` 的 200 响应后，若读取响应体时断网或超时，Host 仍按离线处理。完整响应的 JSON 语法或字段错误则报告协议错误。若中断的是刷新响应体，轮换结果仍不明，须重新登录。

删除标记失败时，Host 报告钥匙串错误。显式重试和冷启动遇到残留标记时只尝试清理，清理成功后需重新登录。

在线读取前，Host 按令牌请求发出时间和返回的 `expires_in` 计算到期时间。Host 配置 `refreshLeadMs` 指定刷新提前量，单位为毫秒，须为正安全整数，默认 30,000。实际提前量不超过有效期的 10%。到达刷新时间后，读取与手动重试共用一次轮换。已在线且身份一致时保留原绑定，等待安全写入后再继续读取。取消单个读取不影响其他等待者或轮换。轮换写入失败时，等待读取的调用方收到 `HUA_ACCOUNT_KEYCHAIN_ERROR`，不会使用未保存的令牌重发。

三个只读 GET 收到 401 时共用一次刷新，原路径最多重发一次。同一登录代次内，旧令牌的迟到 401 复用已完成的轮换。重发仍被拒且令牌仍为当前版本时，Host 退出该会话，先尝试用不含身份和令牌的轮换标记原子替换本地记录，再尝试删除。读取撤销令牌失败时仍执行这两步，并报告钥匙串错误。仅取得与当前环境匹配的令牌且本地删除成功后，才向服务端请求撤销。其他 HTTP 状态交给调用方处理。退出或重新登录后，旧请求的 401 不触发新会话刷新。
