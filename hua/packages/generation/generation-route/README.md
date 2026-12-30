# @hua/generation-route

TSK 调用 `ctx.generationRouteResolver.resolve(connection, taskId, submissionToken, signal, cloudBinding?)`，把返回值交给 `ctx.generation.submit`。每次提交、轮询或取消都用原连接快照与原绑定重新解析，不使用当前来源偏好重选。任务只持久化绑定信息，不能保存或记录路由。

解析器严格按已存来源隔离分派：

- `source === 'byok'`：只接受启用的 BYOK 生成连接和 `ctx.credentials.resolve` 返回的已保存凭据（桌面版 `keychain`，浏览器版 `hua-encrypted`），不访问云端账号服务。
- `source === 'cloud'`：要求无 `secretRef` 的只读 `hua-cloud` 连接，且任务固化的 `(accountId, environment)` 与 `ctx.huaAccount.current()` 在线绑定及可信网关源完全一致，不读取 BYOK 钥匙串。Host 仅在 real 模式按操作读取在线账号和该账号服务配置的网关。申请输入、提交与按键查询只能使用本次尝试的提交键。受限 transport 仅将 `/v1/media/*` 路径翻译为受限 `CloudOperation` 调用，可选的预签名 `PUT` 上传限定受信对象存储域名且剥离认证头，所有请求均拒绝重定向。

Host 插件只允许向网关与 `trustedUploadOrigins` 中的精确 HTTPS 来源（例如 `https://objects.example.test`）上传和下载。开发环境开启 `allowLoopback` 时也接受显式列出的 HTTP 回环来源。部署时须显式列出网关使用的对象存储源。云端路由的 `acceptsDownload(url)` 按同一列表判断产物下载地址是否受信。

连接删除、来源或端点等绑定信息变化、换号/离线或钥匙串不可用均报 `HUA_GEN_CONNECTION_MISSING`（或对应账号错误），不跨来源回退。测试可用 `createFakeCloudGenerationRouteResolver` 注入内存态 `CloudAccess` 与上传桩。

caller 先用 `context.customEndpoint` 解析中转路径，未配置时根据 `context.baseUrl` 拼接厂商路径，通过 `context.transport.request` 发送。transport 只向绑定的 HTTPS 地址（本机 `127.0.0.1`、`localhost`、`[::1]` 也允许 HTTP）及其子路径、本次按配置展开的精确同源地址注入凭据，拒绝重定向。密钥只供本次操作使用，不进入 caller 上下文、任务和错误详情。

Hua profile 依赖 `connections` 和 `credentials`。只有显式设置 `HUA_MODEL_MODE=real` 才允许外发 HTTP 请求，默认模式由 adapter 使用离线 fixture。开发测试注入模拟的钥匙串和 HTTP 服务。插件卸载时中止解析和已交付路由上的请求。

`reviewTransport` 为素材备案创建单次请求的传输层。使用连接密钥时沿用 BYOK 地址范围与认证头，独立密钥由适配器自行签名，只接受 HTTPS。两种方式都在发送前复核连接，并禁止重定向。

生成、查询、取消和复用连接的备案请求都由连接的 transport 完成认证。签名器只能返回请求头，签名完成后再次检查连接绑定和取消信号。BYOK 路由的 `onBeforeSend` 允许任务服务在这些检查通过后、实际发送前同步阻止提交。
