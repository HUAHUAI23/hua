# @hua/account

Host account service for Hua Desktop. It performs browser authorization with PKCE, restores sessions by rotating the saved refresh token, exposes a token-free account snapshot, and signs out locally before requesting server revocation.

`apiBaseUrl` defaults to the local CLD-0 API at `http://127.0.0.1:3110`. HTTP is accepted only for loopback development addresses. Other API origins must use HTTPS. The package requires `@hua/db` for the stable device id and `@hua/account-platform` for secure storage, browser launch, and the custom-protocol callback.

The Host keeps access tokens in memory. Refresh tokens are passed only to the Desktop Main secure-storage provider and are never included in remote snapshots or logs. The generated `./remote` subpath is consumed by `@hua/ui-account`; `./types` exposes the token-free Client snapshot types.

Session restoration checks for the encrypted refresh-token file before querying system secure storage. With no saved token, startup settles to `signed-out` without opening or probing the OS keychain; unavailable storage while reading or writing a saved token is reported in the account snapshot.

浏览器登录与会话恢复互斥。`startSignIn()` 等待正在进行的恢复结束。登录尝试结束前，`retry()` 直接返回当前快照，避免旧账号的刷新或 `/me` 响应覆盖新凭据和绑定。

Host 通过 `ctx.huaAccount.current()` 取得由 `/me` 确认的只读绑定。将原对象传给 `request(binding, operation, signal)` 读取账号、签名权益或余额，调用方负责解析响应。离线时绑定只供本地校验，退出、重新绑定或卸载会取消旧请求。两个方法均不发布为 RPC。CLD-0 的读取端点仍为 `state`。

测试可用 `createFakeCloudAccess(respond)` 注入内存响应，通过 `bind`、`goOffline`、`clear` 切换身份和在线状态。fake 不读取凭据。
