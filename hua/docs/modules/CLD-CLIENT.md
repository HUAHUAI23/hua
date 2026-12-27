# 模块规格：CLD-CLIENT 桌面账号、权益与云端模型

- 负责人：E2-codex
- 评审人：E1-codex-6.2-sol，方向审批 B0
- 状态：评审中
- 里程碑：[M4 云端](../00-master-plan.md)，付费用户免配密钥使用云端模型，能核对每笔额度变动
- 相关：Issue #607、[02 模块拆分](../02-module-breakdown.md) CLD-CLIENT、[CLD-0](CLD-0-ACCOUNT.md)、[ADR-0006](../adr/0006-byok-keychain-no-fallback.md)、[09 数据归属](../09-data-placement.md)、[10 云端架构](../10-cloud-architecture.md)

## 1. 职责与边界

桌面 Host 复用 CLD-0 登录，维护当前账号的权益与额度视图，为对话、图片和视频提供云端连接。用户逐项选择付费来源。登录、开通会员、额度用尽、断网和退出都不改变选择。未登录可编辑本地作品、使用通用 preset 和自备密钥（BYOK），无需请求 Hua 云端。BYOK 调用仍需要能访问所选厂商。

CLD-API 负责身份、商品、订单、权益签发、定价、余额与流水。CLD-GW 负责平台密钥、厂商路由、准入、冻结、结算和释放。桌面只展示服务端账务结果。生成服务负责校验和估价，任务服务负责排队、恢复、下载入库与交付。云空间容量在 M4 只展示，上传校验、备份与恢复归 M6 的 SPACE 和 CLD-SPACE。切换或注销账号不搬迁、删除或锁定本地作品。

## 2. 包与角色

| 包 | 角色 | ctx 键或入口 |
|---|---|---|
| `@hua/account`、`@hua/account-platform` | 扩展已有 Host 账号定义与实现，主进程仍独占安全存储和打开浏览器的能力 | `ctx.huaAccount`、`ctx.huaAccountPlatform` |
| `@hua/entitlement` | 定义与 provider，验签、缓存、刷新，提供会员、额度与订单视图 | `ctx.entitlements` |
| `@hua/llm-cloud` | 注册云端 LLM adapter，消费账号与模型目录 | `ctx.llm.registerAdapter(['hua-cloud'], adapter)` |
| `@hua/generation-cloud` | 注册网关媒体 caller，提供仅支持平台网关的传输实现 | `ctx.generation.registerCaller('hua-cloud', '*', caller)` |
| `@hua/connections`、`@hua/generation-route`、`@hua/gen-tasks` | 选择来源、解析固定连接、调度本机任务 | `ctx.connections`、`ctx.generationRouteResolver`、`ctx.genTasks` |
| `@hua/ui-account`、`@hua/ui-settings-models`、对话与任务界面 | Client 消费脱敏快照，发出用户命令 | `ctx.remote` 的账号、权益和连接控制器 |

遵守 [01 架构](../01-architecture.md) 的分层。插件通过服务定义协作，Desktop profile 装配，注册与订阅随 `ctx.effect` 或 `ctx.on` 释放，卸载中止本机请求。浏览器 profile 不装配桌面凭据。mock 模式用 fake，禁止访问真实网关。

## 3. 服务接口

以下为拟议的服务定义。HTTP 路径均以 `/v1` 为前缀，字段与错误以 CLD-API（#605）、CLD-GW（#606）发布的 `cloud/openapi/` 为准。先交付定义、fake 和共用契约测试，再接真实 provider。跨进程 ID 传字符串，Host 按领域解析为对应品牌类型。

### 3.1 账号与授权请求

保留 [CLD-0 §3](CLD-0-ACCOUNT.md#3-服务接口) 的 `getState/startSignIn/cancelSignIn/retry/signOut/watch`、系统浏览器 PKCE、回调校验和错误码。登录后从 `GET /me` 绑定用户与账号。原 `tier` 仅供加载时展示，授权依据见 §3.2。

```ts
interface CloudAccess { // ctx.huaAccount 的 Host 专用部分
  current(): AccountBinding | null
  request(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<Response>
}
```

- `current()` 返回当前用户、账号、环境和本次登录代次的只读绑定，无网络、无费用。仅在线登录可发请求。离线绑定只供本地权益校验。
- `request` 只接受按操作名区分的 API 或网关参数，Host 从已验证配置构造地址、路径、请求头和请求体。禁止传任意 URL、覆盖认证头或跟随重定向。非开发回环地址必须使用 HTTPS。每次带 `X-Client-Platform`、`X-Client-Version`、`X-Hua-Device-Id` 与内存中的 Bearer 访问令牌。返回值只供 Host 解析，费用和重放规则见下文。两个方法都不开放 RPC。
- 访问令牌到期前按登录代次合并并发刷新，先安全保存轮换结果，再发布可用状态。401 最多触发一次刷新，只有确认未受理的请求可按原键再发一次。轮换结果不明时停止重放旧令牌，引导重新登录。退出先使绑定失效、取消旧请求、清内存和权益视图，再按 CLD-0 删除本地刷新令牌，成功后尽力撤销服务端会话。删除失败明确报错。异步写入与退出串行化，写缓存和发布结果前复核绑定，迟到响应不得恢复旧状态。

### 3.2 权益、余额与交易

```ts
interface EntitlementView {
  state: 'empty' | 'valid' | 'grace' | 'expired' | 'invalid'
  refreshing: boolean
  offline: boolean
  plan: string | null
  features: readonly string[]
  quotas: { monthlyCredits: string; concurrency: number; spaceQuotaBytes: string } | null
  expiresAt: number | null
  graceUntil: number | null
  balance: { total: string; held: string; available: string; usedThisMonth: string; asOf: number } | null
  balanceStale: boolean
  error: string | null
}
interface Entitlements {
  getState(): EntitlementView
  watch(signal: AbortSignal): AsyncIterable<EntitlementView>
  refresh(signal: AbortSignal): Promise<EntitlementView>
  allowsLocal(feature: LocalFeature): boolean
  offers(signal: AbortSignal): Promise<MembershipAndPlans>
  order(input: OrderIntent, signal: AbortSignal): Promise<OrderView>
  orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage>
  checkout(id: OrderId, signal: AbortSignal): Promise<OrderCheckout>
  watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]>
  transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage>
}
```

| 操作 | 前提、结果与重试 |
|---|---|
| `getState / watch / allowsLocal` | 无登录要求，免费、只读。内存快照，订阅先发当前值，取消即结束。仅 Host 按本地功能白名单判断订阅权限，基础能力始终可用 |
| `refresh` | 同一在线绑定合并在途请求，分别读取 `GET /entitlements` 与 `GET /billing/overview`。前者返回签名 JWT，后者提供余额、冻结、可用额度与当月用量。独立更新，失败项保留可用旧值并标时间与错误。只读、免费 |
| `offers / orders / transactions` | 在线免费读取 `GET /membership`、`/orders`、`/orders/{id}` 或 `/billing/transactions`。`/membership/plans` 无需登录（产品负责人 12-21），未登录也展示会员价格，购买时再引导登录。展示周期、到期、有效加购、下一发放日、可售商品，订单按 ID 或状态查询，流水按时间、模型、类型过滤。列表按 cursor 分页 |
| `order` | 在线用户确认商品、版本、币种、分价与支付方式后发 `POST /orders`。取消未付单发 `POST /orders/{id}/cancel`。每次用户意图生成一个 UUIDv7 作为 `Idempotency-Key`，重复点击或超时沿用原键与参数。返回订单 ID、金额、有效期、支付和发放状态。建单不扣款，取消不退款。取消后订单为 `cancel_requested`，界面显示「确认中」，Host 继续查单直到 `cancelled` 或 `paid` |
| `checkout` | 在线按本人订单 ID 取最新待付单，复核金额与有效期，按服务端返回的 `checkout.kind = 'qr'` 在应用内显示支付宝或微信支付的收款二维码，由用户用手机扫码（对齐 mina 的支付宝当面付与微信 Native）。支付链接只留在 Host 内存，由 Host 编码成二维码图形后交给界面，不写日志或 Session。重复打开沿用原单，用户在手机上确认才付款。显示二维码期间轮询原单，发放成功再刷新。二维码过期后重新取码，扫码结果本身不能授予权益 |

启动恢复身份、登录、重连、权益到期前、会员或容量包到期、下一次发放额度的时刻、用户手动刷新与支付发放后刷新。服务端没有推送通道，Host 从 `GET /membership` 取得这些时刻自行计时。云端调用结算或释放时合并刷新余额。每次读取与定时器唤醒都按当前时间计算状态，避免休眠期间错过到期。余额和容量使用十进制整数字符串，单位分别为最小额度单位和字节。余额刷新失败时单独标记过期，已登录用户可手动重试。视图时间为 Unix 毫秒，JWT 时间按秒解析。

Host 以随客户端发布的多把公钥按 `kid` 选钥，只接受 Ed25519 签名，校验受保护头与声明的一致性、`sub`、`account_id`、`plan`、`features`、`quotas`、`iat`、`exp`、`grace_until`。每次从磁盘加载都重新验签，拒绝倒序时间和超长有效期。本机时钟可能偏慢，`now ≥ iat - 5 分钟` 的令牌按有效处理，容差不延长 `exp` 与 `grace_until`。更早则拒收并报 `HUA_ENTITLEMENT_CLOCK_SKEW`，提示用户校准系统时间，不删除本地缓存。接收新令牌与读取磁盘缓存使用同一判断。未知密钥、验签失败或账号不符时丢弃该份数据，不覆盖已有可信副本。

| 条件 | 本地订阅功能 | 云端 AI |
|---|---|---|
| 无绑定或无可信缓存 | 免费能力，空值显示「待同步」 | 未登录或离线时不可用，已登录先请求刷新 |
| `iat - 5 分钟 ≤ now < exp`，有效期 24 小时 | 按签名功能集启用 | 在线按服务端实时权益与额度裁决 |
| `exp ≤ now < grace_until`，最多再延 7 天 | 暂时无法刷新时保留本地订阅能力，标明截止时间 | 离线禁用，宽限不授予云端额度 |
| `now ≥ grace_until` 或明确撤销 | 回到免费能力，保留已有作品 | 重连重新核验，撤销须重新登录 |

在线请求即使持有有效缓存也必须通过服务端鉴权。服务端明确降档立即替换旧权益，明确撤销立即作废本地绑定。缓存余额只展示，永不本地扣减、发放或据此放行。离线时仍然无法取得只在服务端执行的高级提示词。

### 3.3 显式选择与付费确认

1. 对 `llm / image / video / audio` 分别用 `sourceFor(kind)` 读取、`setSourceFor(kind, source)` 保存。初始沿用 BYOK，重复选择无副作用、免费。仅用户可更改。M4 网关支持前三项，音频缺少云端能力时标明不可用，不能借用别的来源。
2. Host 按可信环境与能力提供稳定的只读 cloud 连接，无 `secretRef`，用户无需填写地址或密钥。拒绝将用户编辑的连接或还原的任意地址当作网关。使用已验签模型目录和价格，启用云端服务后在启动时及每 6 小时检查 `GET /catalog/latest`，按版本、签名和制品摘要验证后原子替换，失败保留上次可信版本。高级提示词正文不下发。
   - `models` 制品为 `{ "models": [{ "id", "name", "kind" }] }`，`kind` 取 `llm`、`image`、`video`、`audio`，其余字段由各能力读取。`kind` 缺失或客户端不认识时不提供该模型。
   - 能看图的 `llm` 模型须提供 `images: { maxImages, maxEdge, maxBytes }`，取值不得大于网关对该模型的限制（[CLD-GW §3.2](CLD-GW.md#32-与-cld-api-的内部约定)）。
   - `llm` 模型可另带 `description`、`contextWindow`、`defaultMaxTokens`，后两项为正整数。缺少 `defaultMaxTokens` 时单次输出上限按 4096 发送。任一 `llm` 模型的字段无效时，对话保留上一份模型列表。
   - 产品 profile 在真实模式装配 `@hua/llm-cloud`、`@hua/generation-cloud`。登录在线且目录有效时才提供新调用。最近一次检查成功（包括无更新）后默认有效 6 小时 10 分钟，重启后先按缓存写入时间判断。登录、重连或目录到期时立即检查，失败后默认每分钟重试，休眠唤醒后在一分钟内补做错过的检查。未登录、目录过期或同步尚未取得模型时，可选模型为空，已选来源不变。
   - 每类能力一条连接，ID 由网关地址和能力推导，重启后不变。模型下架只禁止新建调用，连接保留给在途任务查询和取消。
3. 对新请求按 `resolveSource(kind, model)` 校验，按 `select({kind, model, source})` 只选对应连接。BYOK 继续走原 LLM 路由和钥匙串解析器，cloud 走下述 adapter。旧会话保存的模型与当前来源冲突时报 `HUA_GEN_CONNECTION_MISSING`，要求重新选模型。模型缺失、密钥失效、额度不足、超时均直接报错。
4. 本条的审批只用于权限为「生成前问我」的生成动作；权限为「直接生成」时不比较报价、不停下询问，用户在画布上点生成视为批准（#818）。发起前展示来源、模型、发送内容范围与计费单位。云端媒体用 `POST /pricing/estimate` 按模型、类型、预计用量和影响单价的参数 `spec`（如分辨率、质量）免费询价，返回总额、分项、规则版本、截止时间和决定单价的 `spec`。报价与审批把这组参数和价格一起展示。提示词不放入 `spec`。Agent 沿用 `ctx.huaPolicy` 的审批与预算，审批摘要绑定来源、账号、模型、参数、输入与报价。服务端报价只有 60 秒有效期，短于用户阅读审批和上游节点生成的时间，因此报价过期只触发免费重新询价，不单独要求重新确认。提交前重新询价，账号、环境、模型、参数、输入、`spec` 与价格版本都和获批时相同且金额不高于获批金额，就沿用原审批提交；任一项变化或金额上涨则停止，重新确认。询价失败时不提交。LLM 明示按实际 token 计费，沿用调用预算。两个收费 POST 都由网关冻结并按实结算，客户端不把估价当作实扣。

### 3.4 对话

`listModels(provider)` 免费返回可用模型。`prepareCall(provider, model, signal)` 固定本次来源、模型、连接与账号，返回元数据及流入口。`stream(options: GenerateOptions): AsyncIterable<StreamChunk>` 在发送前校验绑定和能力，以新 UUIDv7 为本次调用键，带 `Idempotency-Key` 与 harness 的归因头向 `POST /chat/completions` 发送本次请求的 model、messages、max_tokens、stream 和支持的选项。

解析 SSE 分片，按顺序转发文本、工具调用增量、结束原因和 usage。记录 `X-Hua-Call-Id`，收到完整结束帧和 `[DONE]` 才正常收尾。取消信号关闭流，缺帧、中断或已受理的重复请求不自动重试整轮，adapter 禁用会重新发起付费调用的外层重试。按原键免费查询 `GET /chat/calls/:key` 核对用量与账务，即使没收到首帧也适用。正文不可重放，用户明确重发才创建新键。

- **响应头时限**：网关收到模型首个输出后才返回响应头，对话请求单独用 `streamHeaderTimeoutMs`（默认 120 秒），不受普通请求的 10 秒超时限制。
- **结果未知**：响应头超时、连接中断和不带网关错误码的 5xx 都报 `HUA_GW_OUTCOME_UNKNOWN`，保留原键且不重发。只有 DNS 解析或建立连接失败才能确定没有送达。
- **自动查账**：结果未知、同键重复流、响应开始后的失败和结束帧前的取消都在后台按原键查账，账务仍冻结或暂时查不到时按有上限的退避重查（缺省 8 次，约两分钟），换号或退出即停。查到账务后发 `hua/cloud/billing-changed` 刷新余额，始终查不到也以 `unknown` 状态通知一次。查账只发 GET，从不重发对话请求。
- **内容拦截**：结束原因为 `content_filter` 时，先交付已收到的内容和用量，再报 `CONTENT_REFUSED`，界面提示修改内容后重试。费用照常结算。
- **不支持的选项**：停止序列不在网关契约内，发送前报 `UNSUPPORTED_OPTION`，不生成调用键。

**图片输入。** 目录提供 `images` 的模型声明 `text` 与 `image`，其余只声明 `text`，并在模型选择器中带「不支持看图」标签。用户向后者发送图片时，会话接口在发送前提示切换模型。历史中的图片由 `ctx.llm` 换成说明文字。

- 发送前按 `maxEdge`、`maxBytes` 缩放图片，以内联数据放在原位置。工具结果中的图片在这组结果之后以一条 user 消息发送，因为 OpenAI 兼容接口的工具消息只能带文字。
- 图片超过 `maxImages` 时返回 `IMAGE_OFFLOAD_REQUIRED`，不生成调用键、不扣费。会话压缩插件记录移出哪些旧图后重试，移出的图片在请求中留有说明文字。
- 附件服务不可用或图片无法读取时直接报错，不改为纯文字发送。

### 3.5 图片和视频

`ctx.genTasks.create` 在入队事务中固化 cloud 连接、账号和环境。扩展现有仅处理 BYOK 的 `generationRouteResolver.resolve(connection, taskId, submissionToken, signal)`，按已存来源分派。cloud 每次只构造该任务的受限传输，禁止使用当前偏好重选。GEN 复用 ModelSpec 和 `ctx.generation.submit`，按格式找 `ModelCaller`。以下均接收 `ProviderTask, ProviderCallContext`，校验相同绑定与取消信号。

| 方法 | 请求、返回与费用 |
|---|---|
| `start → Promise<ProviderStart>` | 首次发送前持久化 UUIDv7 到 `submission_token`，作为 `client_task_id` 和 `Idempotency-Key`。按槽位向 `POST /media/inputs` 申请上传，带类型、模型、大小、MIME 和 SHA-256，按预签名地址上传，取得 input ID。上传不冻结。向 `POST /media/tasks` 提交模型、类型、参数和有序输入 ID。首次受理冻结，同键同参返回原快照。保存网关 ID 为 `provider_task_id` |
| `TaskCaller.queryByToken → Promise<ProviderStart \| undefined>` | `submitting` 缺网关 ID 时，将持久化的 `submission_token` 作为 `client_task_id`，用原账号在原环境只读调用 `GET /v1/media/tasks/by-key/:client_task_id`。查询免费。收到 200 时将快照的 `id` 作为 `providerTaskId` 返回，收到 404 时返回 `undefined`。账号或环境不符时暂停。查无记录或查询失败时任务进入 `unknown`（§8），禁止自动用 POST 探测或重提 |
| `poll → Promise<ProviderPoll>` | 凭网关 ID 免费读取 `GET /media/tasks/:id`。准备、提交、生成、转存与核账阶段保持在途，遵守轮询间隔。成功、失败和已确认取消分别交给任务服务处理。需在 caller 与任务契约中补齐已取消状态，不能把取消当生成失败 |
| `cancel → Promise<void>` | 未发送可本地取消。已受理时免费调用 `POST /media/tasks/:id/cancel`，重复取消沿用原任务。202 只显示取消待确认，继续查询。仅在网关确认 cancelled 后成功返回，若成功交付抢先则继续入库并展示实扣 |

任务服务只持久化稳定的任务与产物标识。成功时按网关 ID 和槽位取短期下载地址，经 `ctx.mediaStore` 校验大小、MIME 和 SHA-256 后以本地媒体 ID 交付。下载链接过期先重查快照，禁止重新生成。对象存储请求限定受信主机与签名指定的方法，不附带账号令牌或 BYOK 密钥。用户切换偏好只影响新请求，旧任务继续按原绑定轮询、取消和下载。

### 3.6 发布环境

各环境的账号 API 地址、AI 网关地址、媒体对象存储来源 `mediaOrigins`、权益验签公钥和目录验签公钥记录在 `apps/desktop/packaging/cloud-environments.json`。文件只含公开信息，密钥条目只接受 `kid` 与 `x`，两组公钥不得共用密钥。

- 打包用 `--cloud staging|production|none` 指定环境，未指定即失败，所选环境缺项时列出全部缺项并失败。正式发布的打包不接受 `none`，正式更新通道只接受 `production`。未签名打包脚本预设 `none`，可在命令末尾用 `--cloud staging` 改选。
- 所选环境写入安装包的 `resources/cloud.json`。主进程据此设置 `HUA_CLOUD_ENVIRONMENT`、`HUA_ACCOUNT_API_BASE_URL`、`HUA_AI_GATEWAY_BASE_URL`、`HUA_MEDIA_ORIGINS`、`HUA_ENTITLEMENT_PUBLIC_KEYS`、`HUA_CATALOG_PUBLIC_KEYS`，全部覆盖继承值。安装包不接受环境变量改写，避免登录被引到其他地址或信任外来公钥。
- 环境为 `none`，或随包文件缺失、损坏时，账号快照为 `not-connected`：账号页说明当前版本未接入云端，不请求任何地址，不读取也不删除已保存的登录。本地创作与自备密钥不受影响。
- 开发环境默认 `development`，连接 `127.0.0.1:3110` 与 `127.0.0.1:3120`，可用上述环境变量覆盖。
- 云端部署后填入对应环境的五项。`mediaOrigins` 是非空的精确 HTTPS origin 数组，如 `["https://media.example.com"]`，不含路径、通配符或签名参数。开发环境可用 `HUA_MEDIA_ORIGINS` 传入 JSON 数组，允许 HTTP 回环来源。换密钥时先随客户端发布新公钥，再在服务端启用。

## 4. 数据

| 数据 | 持久化与访问 |
|---|---|
| 账号凭据 | 访问令牌只在 Host 内存。沿用系统钥匙串与 CLD-0 的 `$HUA_HOME/account-refresh-token.enc`。主进程为该密文增加版本化记录，把刷新令牌与最近一次 `/me` 确认的环境、用户、账号一起保护，轮换原子更新。旧记录在线确认后升级。冷启动断网只按已解密且匹配的绑定读取缓存，旧记录无绑定时保持免费，禁止猜测最近账号 |
| BYOK 与平台密钥 | BYOK 只经系统钥匙串和 `ctx.credentials` 访问，连接仅保存引用。平台密钥仅在网关使用。无明文配置或环境变量兜底 |
| 本地配置与用量 | 复用 `hua_connections`、`hua_connection_sources` 与 `usage_records`。本机按来源统计用量，云端账本为结算依据。持久化配置不含认证信息 |
| 权益、余额、目录 | 按 [09 §5](../09-data-placement.md#5-实体归属表权威) 存在 `hua.db.cloud_cache`，不进云空间、项目包或 Session。退出、撤销或换号清理对应私有缓存。收到 `signed-out` 且没有可用绑定时（含冷启动时会话已撤销、过期或属于其他云环境）删除全部私有行，`catalog` 除外。允许清空重建 |
| 任务与结果 | 沿用本机 `gen_tasks`、尝试、资源和交付表，运行态不进画布或备份。原件保存在本地媒体库，业务引用媒体 ID。作品与 Session 仍由本地模块持有 |
| 云端 | 账号、订阅、订单、支付、冻结、流水和网关元数据归服务端。仅发送本次调用必需的消息、参数和参考素材。网关不落提示词与回复正文，媒体参数留摘要与长度。输入结算或释放后保留 24 小时，结果交付后保留 72 小时，调用元数据保留 18 个月 |

权益服务与任务服务分别通过 `ctx.huaDb.registerMigrations` 注册以下迁移，使用 SQLite STRICT，事务执行并按 `hua_migrations` 防重。两者均不写 `cloud_outbox`。

- `entitlement` v1 建 `cloud_cache`。列为 `id TEXT PRIMARY KEY`（UUIDv7）、`environment TEXT`、`subject TEXT`、`account_id TEXT`、`kind TEXT`、`payload TEXT`、`created_at INTEGER`、`updated_at INTEGER`，均非空。唯一索引为环境、用户、账号、类型。类型限定 entitlement、balance、catalog。仅公共目录使用空用户和空账号。payload 分别为签名 JWT、已校验余额 JSON、带签名的目录与版本。只接受当前绑定且未被更新请求取代的响应。
- `gen_tasks` v6（v4、v5 已用于计费回执）增加可空 `cloud_account_id TEXT`、`cloud_environment TEXT`、`cloud_inputs_json TEXT`。新增 cloud 任务必须有前两项，BYOK 保持空值。输入 ID 按槽位在收费提交前落盘。报价版本与截止时间随 `cost_estimate_json` 保存，取消意图用新增的 `cloud_cancel_requested_at INTEGER` 可空列记录，重启后先查原任务再恢复取消。复用主键、尝试表提交键唯一索引和 `status_version` 条件更新。旧 cloud 行缺绑定时禁止自动补绑。产物摘要与槽位写入 `provider_result_json`，短期 URL 不写入。

订单与 LLM 的在途键在 Host 内存中按账号隔离。重启后通过服务端订单列表与账务流水核对，无法关联时明确显示结果未知，不自动补单或补发。所有令牌、JWT、授权码、预签名链接和支付地址均不进入 Renderer、诊断日志、工具结果或 Session。诊断只保留安全错误码、请求标识、耗时与状态。

## 5. 事件

| 事件或流 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `huaAccount.watch`（已有） | 登录、离线、退出、换号 | AccountSnapshot | 权益服务、连接和账号设置 |
| `hua/entitlement/changed`（新增） | 刷新、跨过有效期或宽限期、失效 | EntitlementView | 权益控制器转发 watch，设置与额度指示器 |
| `hua/connections/source-changed` | 来源保存成功且值改变 | kind、source | 模型选择器、对话与生成入口。界面经 `connections.followSources` 订阅，先收到四类当前值 |
| `hua/generation/call-finished`、`hua/task/updated`、`hua/task/settled`（已有） | 调用完成、任务状态变化和终态 | 调用摘要或任务与前态 | 用量、任务卡、余额刷新 |
| `hua/cloud/billing-changed`（新增） | 对话查账、订单发放或媒体结算状态更新 | 操作类型、业务引用、冻结或结算状态 | Host 合并刷新本账号余额，过滤重复通知 |

## 6. 给模型的工具

不新增工具，新增上下文开销为 0 token。模型不能切换付费来源、读账号、下单或充值。现有生成工具与人共用同一服务，按原 Session 事件记录模型可见的请求、结果和脱敏错误，账务详情只展示给人。adapter 不临时拼入未记录的提示词。

## 7. 给人的 UI

沿用设置中的账号、模型和用量页。对话模型选择器和画布生成面板在提交前显示当前来源，选中云端时同时显示会员、可用额度与刷新时间。任务卡始终显示该任务实际选用的来源。

```text
设置 / 账号
  林青   专业版   到期 {日期}                 [刷新] [退出]
  云端 AI   可用 {额度}   冻结 {额度}   本月已用 {额度}
  云空间    总容量 {容量}   含有效容量包       [查看会员与加购]
  更新于 {时间}                              [订单] [流水]

设置 / 模型                       对话 / 画布生成
  对话   ○ 自备密钥  ● 云端          专业版 · 云端 · 可用 {额度}
  图片   ● 自备密钥  ○ 云端          {模型} · 预估 {额度}
  视频   ○ 自备密钥  ● 云端          将发送本次提示词和所选参考图
  音频   ● 自备密钥  ○ 云端暂不可用                    [生成]
```

- 未登录显示「登录后查看会员与额度」，保留本地与 BYOK 入口。加载时显示占位，未知余额显示「待同步」，真实零值显示 0。离线显示「上次同步」与宽限截止时间，禁用云端提交，提供重连和显式切换入口。
- 会员页区分会员周期、容量包和额度包，展示运营配置的价格、适用期和发放内容，未登录也可查看。确认购买时选择支付宝或微信支付，应用内显示收款二维码，扫码后显示「待支付 / 确认中 / 已发放 / 已关闭」。设置用量页分开显示本机调用统计与服务端流水，流水支持按业务引用核对冻结、释放与实扣。
- 任务卡区分排队、生成中、取消待确认、核账中、下载中与已入库。失败保留已有产物，提供对应恢复动作。所有文案、日期和单位由 Client 中英文 locale 格式化，选择与确认操作支持键盘。

## 8. 失败与恢复

HTTP 错误按 `code, retryable, details` 映射为结构化错误，界面按码本地化，禁止直接显示响应正文。下表列出 Host 处理规则，网关错误使用 `HUA_GW_` 前缀。

| 故障或错误码 | 用户看到的结果与恢复动作 |
|---|---|
| `HUA_ACCOUNT_NOT_SIGNED_IN`、`AUTH_REQUIRED`、会话撤销 | 提示登录。退出或换号中止本机传输，暂停旧账号任务，原账号重新登录后才允许查回。关闭窗口、退出和断网都不代表云端已取消 |
| `HUA_ACCOUNT_KEYCHAIN_ERROR`、`HUA_GEN_CONNECTION_MISSING` | 修复钥匙串或原连接。地址、账号、环境或连接不符时停止请求，不试其他来源 |
| `HUA_ACCOUNT_UNAVAILABLE`、`HUA_ENTITLEMENT_INVALID`（拟增） | 网络不可用显示缓存时间。验签或格式异常提示联网刷新或升级，缺少可信副本时关闭订阅功能。缓存写失败保留本次可信内存值并提示离线缓存不可用 |
| `HUA_ENTITLEMENT_CLOCK_SKEW` | 本机时间比签发时间早超过 5 分钟。提示校准系统时间后刷新或重启应用 |
| `NOT_ENTITLED`、`INSUFFICIENT_CREDITS`、`HUA_PRICING_CHANGED` | 分别引导刷新会员、查看流水和购买额度、重新确认报价。发放未完成查原单，不重复购买 |
| `RATE_LIMITED`、`ADMISSION_UNAVAILABLE`、`NO_CHANNEL` | 显示暂不可用。只读查询遵守 Retry-After 和有上限的退避，可取消。明确拒绝的新调用由用户重试 |
| `KEY_CONFLICT`、`STREAM_NOT_REPLAYABLE`、`OUTCOME_UNKNOWN` | 禁止自动换键。对话按键查账，媒体有 ID 时查原任务。异参冲突停止并提示核对，无法确定是否受理时显示「核账中」 |
| `EXPIRED`、`HUA_TASK_DOWNLOAD_FAILED` | 链接失效重新取签名。校验失败不发布原件。对象过期提示检查本地媒体库，保留账务结果。再次付费生成需用户另行确认 |

Host 重启时先恢复身份与连接，再扫描在途 cloud 任务。账号或环境与原绑定不符时暂停，不发请求。未发送的 `queued` 项复核审批和报价。

`submitting` 缺网关 ID 时，`TaskCaller.queryByToken` 在原环境用原账号和持久化的 `submission_token` 只读调用 `GET /v1/media/tasks/by-key/:client_task_id`。报价过期或已有取消意图都不影响查询。即使原审批和报价仍有效，也禁止自动用 `POST /media/tasks` 探测或重提。

- 命中时，任务服务核对当前尝试的提交键和状态，在同一事务中将原网关 ID 写入 `provider_task_id`，再按 ID 继续轮询、执行已保存的取消意图或取回已完成的结果。已有 ID 的任务直接按 ID 查询，余额不足也允许取回已付结果。
- 404 或查询失败时保留提交键与连接绑定，任务进入 `unknown` 并记录 `HUA_TASK_SUBMISSION_UNKNOWN`。仅用户明确确认可能重复收费后，才可按 TSK §6 用新键重试。

下载中断后按任务与槽位去重入库和交付。任务超时或用户取消等待时保留核账入口，worker 独立完成结算或释放。

## 9. 性能预算

桌面验收目标为热缓存 `getState` 和来源读取 p95 小于 5 ms，无网络或磁盘访问。启动不等待云端返回即可使用本地功能。同一账号的并发刷新每类最多一个在途请求，空闲时不逐卡轮询余额。SSE 收到完整帧到产出对应增量 p95 小于 50 ms（排除网络）。大媒体流式上传和下载，内存不随文件大小线性增长。超时、刷新提前量、退避与传输并发由 Host Config 校验。

## 10. 测试计划

| 层次 | 场景与可判定结果 |
|---|---|
| 单元 | 假时钟覆盖 iat、exp 前后和 grace_until 等号、休眠唤醒、轮换 kid、错账号、错误签名、旧响应覆盖、零余额及超出安全整数的额度。确认无越权与精度损失 |
| 契约 | fake 与真实 provider 共用断言。按 OpenAPI 校验请求头、签名声明、分页、订单同键重放、SSE 跨包和工具增量、媒体各状态及错误。拒绝自定义云端地址、跨站重定向和过期授权 |
| Host 集成 | 模拟并发 401 只轮换一次，退出与迟到刷新竞争。逐项切换来源，BYOK 失败时网关收到 0 次调用，cloud 失败时 BYOK 收到 0 次调用。确认人和 Agent 同路，审批变化阻止提交 |
| SQLite 与重启 | 旧库升级两次、密文升级、离线冷启动、换号、取消与成功竞争、下载过期与校验失败。换号或换环境暂停且不发请求，按键查询失败进入 `unknown`。确认每个槽位只交付一次、缓存与任务不进 outbox |
| 请求未送达 | 提交键落库后、请求发出前终止 Host。重启时审批和报价仍有效，按键查询返回 404，任务进入 `unknown`。创建任务的 POST、额度冻结和厂商提交均为 0 次 |
| 已受理但丢失 202 | 网关受理后丢弃 202，待报价过期再重启。按键查回并保存原网关 ID，继续轮询或取回结果。有取消意图时按原 ID 取消。重启不重发创建请求，全程额度冻结和厂商提交各 1 次 |
| 快照与泄露检查 | 无密钥回放云端成功、额度不足与中断，对照工具结果和任务卡。组件快照包含中英文、加载、真实零值、宽限和过期。扫描 RPC、日志、Session、任务表，确认无凭据、支付地址或签名 URL |
| 端到端 | 隔离环境用测试账号、模拟支付和可计量上游，登录 → 购买 → 发放 → 显式选云端 → 对话、图片、视频 → 离线再取回。逐笔对照网关调用、余额和流水，断流查账、失败释放、重复请求无双扣。退出后本地作品与 BYOK 可用 |

## 11. 拆分与估时

各行按 `CLD-CLIENT-编号` 建 Issue，估时单位为人日，包含对应测试。数字依赖指本表，API、GW 分别指 CLD-API、CLD-GW 的对应交付物，联调前用契约 fake。

| 编号 | 子任务与验收 | 估时 | 依赖 |
|---|---|---|---|
| 01 | 发布账号绑定、授权请求、权益快照与 watch 定义和 fake，验证旧账号 RPC 兼容 | 1 | B0 批准本规格、CLD-0、API 身份与权益契约 |
| 02 | 发布交易、模型路由、网关 caller 和任务恢复定义及 fake，覆盖取消与未知结果 | 1 | 01、API 交易与定价契约、GW HTTP 契约 |
| 03 | 升级安全存储绑定和登录代次，验证旧密文、冷启动、退出竞争 | 1 | 01 |
| 04 | 实现受限授权传输和合并刷新，验证请求头、重定向拒绝与 401 | 1 | 03 |
| 05 | 注册 cloud_cache v1，完成 JWT 验签、时间状态和账号隔离测试 | 1 | 01 |
| 06 | 接入权益与余额刷新、失效事件和 watch，验证断网与重连 | 1 | 04、05 |
| 07 | 接入商品、订单、支付跳转与流水查询，验证同键重试和发放后刷新 | 1 | 02、06 |
| 08 | 接入签名模型与价格目录的增量更新，验证损坏或旧版本不会覆盖缓存 | 0.5 | 05、API 目录契约 |
| 09 | 提供只读云端连接和四类来源事件，验证切换、旧会话和无跨来源调用 | 1 | 02、04、08 |
| 10 | 注册 LLM adapter 并映射 SSE，验证增量、工具、用量和取消 | 1 | 09 |
| 11 | 对话中断按键查账，验证无首帧、重复流、刷新余额与禁用整轮重试 | 0.5 | 06、10 |
| 12 | 接入媒体报价和 Agent 审批摘要，展示所选规格及其价格，验证换号、改价和改规格需重确认，报价仅过期时自动重新询价并沿用审批 | 1 | 06、09 |
| 13 | 迁移 gen_tasks v4，入队固定连接并扩展路由解析，验证旧任务与换号隔离 | 1 | 09、12 |
| 14 | 实现输入预签名上传、start 和只读 queryByToken，验证同键同参返回原任务、异参拒绝。提交键落库后请求未送达，重启按键查到 404 后进入 `unknown`，额度冻结和厂商提交均为 0 次 | 1 | 13 |
| 15 | 实现 poll、cancel 和重启对账，验证取消竞争与核账状态。已受理但丢失 202，报价过期后重启仍能查回原 ID 并继续轮询或取消，额度冻结和厂商提交各 1 次 | 1 | 14 |
| 16 | 按槽位下载、校验和入库，验证续签、过期与崩溃后单次交付 | 1 | 15、mediaStore |
| 17 | 账号设置展示会员、额度、离线状态与刷新，补中英文组件快照 | 0.5 | 06 |
| 18 | 会员加购、订单和流水页联通，验证重复点击、支付返回与未发放 | 1 | 07、17 |
| 19 | 模型设置、对话和画布展示来源、额度与估价，验证显式切换和禁用原因 | 1 | 09、11、12、17 |
| 20 | 任务卡展示取消、核账和取回状态，验证脱敏与无密钥回放 | 0.5 | 16、19 |
| 21 | Desktop profile 装配与隔离联调，按 §10 验收三类调用、账务和离线恢复 | 1 | 18、20、API 与 GW 测试环境 |

## 12. 依赖的待定决策

[D5a 已定，D5b 与 D6 按建议值推进](../11-decisions.md)。云空间随会员提供，容量包单独售卖且可叠加。以下默认值用于设计和测试，不阻塞接口拆分。

| 决策 | 当前默认值 | 改变时的影响 |
|---|---|---|
| D5b 档位 | 免费可匿名使用全部 BYOK 本地能力和通用 preset，默认无赠送云端额度或空间。专业版月付或年付，含每月额度、空间、全部 preset、高级链与更高并发。高级版月付或年付，更多额度与空间，享优先队列 | 调整服务端商品、features、quotas 与会员展示及测试样例。客户端按功能标识判定，不按档位名称硬编码。试用赠额只认服务端发放 |
| D5b 加购与价格 | 容量包按月或年叠加，额度包一次性充值。价格、赠额、容量和周期取运营配置 | 改价无需桌面发版。商品版本变化重新确认，新增计费单位或商品种类时更新接口、格式化和订单测试 |
| D6 云厂商与地域 | 阿里云华东（上海或杭州） | 变更发布环境的 API、网关、CDN 和对象存储域名、受信列表及预签名上传下载联调。隔离旧环境缓存与会话，不向新地址转发旧令牌，不改变本地作品归属 |
