# 模块规格：CLD-GW 云端 AI 网关

- 负责人：E1-codex-6.2-sol（规格），E5（M4 实现）
- 评审人：E7-slot、B0（方向审批），接口由 CLD-API、CLD-CLIENT 负责人共同核对
- 状态：评审中 · [#606](https://github.com/HUAHUAI23/hua/issues/606)
- 里程碑：[M4 云端](../00-master-plan.md)，付费用户免配置调用平台模型，额度扣减准确
- 相关：[01 架构](../01-architecture.md)、[02 模块拆分](../02-module-breakdown.md)、[09 数据归属](../09-data-placement.md)、[10 云端架构](../10-cloud-architecture.md)、[ADR-0006](../adr/0006-byok-keychain-no-fallback.md)、[CLD-0 桌面账号](CLD-0-ACCOUNT.md)

## 1. 职责与边界

CLD-GW 只处理用户明确选用 cloud 的 LLM、图片和视频请求。网关校验调用资格，按同一逻辑模型选择平台渠道，转发请求，取得实际用量，驱动冻结、结算或释放，并向原账号交付结果。一次逻辑请求最多产生一笔净扣减。客户端退出、跨月、重试或切换设备都不能改变这笔账。

- CLD-API 管理账号、设备、权益、定价、余额、额度来源和不可变流水。网关不发放额度，不处理支付，不从客户端接受账号归属、价格或用量。
- CLD-CLIENT 通过 Host 的云端 adapter 调用网关。人和 Agent 走同一入口。BYOK 直接使用本机钥匙串中的密钥，不进入网关。任一来源失败都向用户报告，禁止在 BYOK 与 cloud 之间自动切换。
- Host 持有创作数据和本机任务。网关只接收当次调用必需的内容，不接管画布、流程、Session、项目或媒体库。网关临时桶独立于 CLD-SPACE，不消耗会员的云空间容量。

## 2. 包与角色

| 包或进程 | 角色 | 接入点 |
|---|---|---|
| `cloud/openapi/` | HTTP 定义，按 [10 §5](../10-cloud-architecture.md#5-api-约定) 从 zod 生成，包含流帧和错误示例 | CLD-CLIENT 与网关共用契约测试 |
| `cloud/gateway` | Bun/Hono 无状态服务，多实例共享 PostgreSQL 和 Redis | 公网 HTTPS 与仅供 worker 调用的内部接口，无 Cordis ctx |
| `@hua/provider-callers` | 运行时中立的厂商协议转换、用量归一化 | 网关注入渠道与传输，不引入桌面 provider |
| `cloud/api` | 身份、权益、计价和记账服务定义与实现 | §3.2 的领域接口 |
| `cloud/worker` | 按数据库租约调度轮询、补偿、对账与清理 | 以服务身份调用网关，不能读取平台密钥 |
| `@hua/llm-cloud`、`@hua/generation-cloud` | CLD-CLIENT 的 Host 消费方 | `ctx.llm`、`ctx.generation`，媒体任务由 `ctx.genTasks` 跟踪 |

## 3. 服务接口

### 3.1 桌面端

沿用 [M0 认证协议](../../../cloud/openapi/auth.yaml)。每次请求带 `Authorization: Bearer <access_token>`、`X-Client-Platform`、`X-Client-Version` 和 `X-Hua-Device-Id`。CLD-API 验证会话、设备绑定及吊销状态，返回可信的账号和设备 ID。Host 负责令牌刷新，访问令牌只在内存中使用，刷新令牌只存系统钥匙串。M0 的账号快照没有授权能力，M4 需补充 Host 内部的认证请求接口，Renderer 不接触令牌。

以下路径均带 `/v1` 前缀。读、取消、补取链接也要验证账号归属，跨账号与不存在返回同一 404。会员到期后仍允许原账号查询、取消和取回有效期内的结果。

| 方法与路径 | 前置条件与请求 | 成功响应、幂等性与费用 |
|---|---|---|
| `POST /chat/completions` | 有 LLM 权益，传 `model, messages, max_tokens, stream: true` 和模型支持的可选参数 | 200，OpenAI 兼容 SSE，响应头 `X-Hua-Call-Id`。冻结后转发，按实际 token 结算。同键重放返回 409 和原调用状态，正文不可重放 |
| `GET /chat/calls/:key` | 原调用的幂等键，即使没收到首帧也可查询 | 200，返回调用 ID、状态、用量、账务摘要与错误码。只读，免费 |
| `POST /media/inputs` | 有对应媒体权益，传 `client_task_id, kind, model, slot, mime, bytes, sha256`，大小、类型和数量受限 | 200，返回 `input_id, put_url, expires_at`。按账号、任务键和槽位去重，同内容可续签，换内容返回 409。只上传，不冻结 |
| `POST /media/tasks` | 有图片或视频权益，传 `client_task_id, kind, model, params, inputs[]`。引用本次上传且已校验的 input ID | 202，返回任务快照。仅首次受理冻结，同键同参返回原任务的最新快照，成功交付按实结算 |
| `GET /media/tasks/by-key/:client_task_id` | 按认证账号和原 `client_task_id` 查询已受理的任务，无需网关任务 ID | 200，返回与按 ID 查询相同的最新快照。未受理或跨账号均返回 404。只读、免费，不创建任务、不冻结、不提交 |
| `GET /media/tasks/:id` | 网关任务 ID | 200，返回最新快照，可重复查询，免费。成功时为未过期结果签发短期下载链接 |
| `POST /media/tasks/:id/cancel` | 网关任务 ID | 202，记录取消意图。重复请求不重复发起取消，已终态返回 200 与原快照。取消本身免费，最终费用见 §8 |

任务快照含 `id, client_task_id, kind, model, status, billing, error_code?, outputs[]`。每份产物含 `mime, bytes, sha256, expires_at` 和有效期内的 `download_url`。账务摘要 `billing` 含 `state, held_amount, charged_amount, usage, price_version`，冻结状态为 `held / settled / released`，未确定的实扣与用量为 null。额度以最小单位的十进制整数字符串传输。

**重试规则。** 两个收费 POST 必须携带 `Idempotency-Key`（客户端首次发起前生成 UUIDv7，媒体须等于 `client_task_id`）。按账号、操作和键查重，再处理新请求的权益、准入与冻结。对规范化请求求摘要，包含模型、正文、参数及有序输入标识，排除令牌、设备和临时链接。已受理键与摘要绑定，异参返回 409。并发首发由数据库唯一约束裁决，只有插入成功者能提交。查询原记录不重新验证已过期的输入。首次受理时校验 UUID 时间窗口，拒绝未来键和超出重试窗口的旧键。窗口短于元数据保留期，防止清理后重放。

**媒体回执恢复。** Host 按 [TSK §6](TSK.md#6-状态与提交回执) 在 `hua.db` 中将本次尝试的 `submission_token` 与原账号 ID、`client_task_id` 绑定。事务提交后才能发送首个媒体请求，上传与提交共用该键。重启时若本地任务仍为 `submitting` 且缺少网关任务 ID，`TaskCaller.queryByToken` 只用原账号按键查询，禁止用 POST 探测。命中后将快照中的 `id` 作为 `providerTaskId` 保存，按 ID 继续轮询或直接处理终态。账号不符、查无记录或查询失败时，TSK 将本次尝试标为 `unknown`，不自动重提。

### 3.2 与 CLD-API 的内部约定

以下是 M4 拟新增的服务方法。带 tx 的方法由 CLD-API 提供进程内领域接口，双方共享单库事务上下文，各模块只操作自己的 schema，网关不直接读写或关联查询 `identity`、`growth`、`billing` 表。外部网络调用在事务外执行。

| 方法 | 前置条件、返回值与副作用 |
|---|---|
| `authenticate(token, deviceId)` | 验证在线身份，返回 `accountId, deviceId`。只读 |
| `authorize(accountId, kind, model)` | 读取当前权益，返回允许的模型、档位、并发上限、优先级和权益版本。拒绝无权调用，只读。离线 JWT、宽限期和本机余额缓存均不能授权扣费 |
| `reserve(tx, accountId, ref, entitlementVersion, model, limits)` | 在账户锁内复核资格，按生效规则估价并冻结上限 H，返回 `holdId, H, priceVersion, expiresAt`。资格变化须重新准入。余额不足或无有效报价时整笔回滚，不调用厂商 |
| `renew(tx, holdId, expiresAt)` | 仅对有进展的在途请求延长有效期，受服务端总时限约束。返回生效截止时间，重复续至同一时刻不再延长，不改变金额 |
| `settle(tx, holdId, usage, provider)` | 根据冻结时锁定的规则和经验证的用量计算实扣 C，返回 `transactionId, C, releasedAmount`。同事务更新余额、对应周期用量和不可变流水，释放 H−C |
| `release(tx, holdId, reason)` | 已确认不收费，解除全部冻结，返回释放额，净扣减为零 |
| `lookup(accountId, ref)` | 按业务引用返回冻结、终态、实扣及流水 ID，供提交结果不明和每日对账使用，只读 |

`ref` 是调用种类与网关记录 ID。CLD-API 对 `(accountId, ref)` 只创建一笔冻结，保留计价规则版本、额度来源与周期。冻结从可用额度中预留 H，其他并发请求不得再用。网关创建记录、绑定输入和冻结同事务提交。结算或释放与网关终态也同事务提交。冻结仅允许从 `held` 条件更新到 `settled` 或 `released`。相同操作和参数重放返回原回执，冲突终态或用量拒绝并对账。禁止通过再次扣款修复超时。

**计量口径。** 由 CLD-API 按锁定的模型、规格、档位和计量单位计算，上限和实扣使用同一套整数换算和舍入规则。按各项用量乘单价并按计价单位折算，合计后向上取整到最小额度单位。网关只归一化用量。

| 能力 | 冻结依据 | 结算依据 |
|---|---|---|
| LLM | 服务端计算的输入上界，按缓存命中与未命中较高费率估算，另加 `max_tokens` 输出上限 | 厂商最终 usage。输入总量含缓存时拆成 `input_tokens − cached_tokens` 和 `cached_tokens`，输出单列，禁止重复计入 |
| 图片 | 请求张数上限与质量、尺寸档 | 经校验并可交付的实际张数及对应规格 |
| 视频 | 请求时长上限和分辨率等规格 | 厂商回执与交付文件核对后的实际时长，以整数毫秒按规则折算 |

输入上界取消息、工具定义序列化后的 UTF-8 字节数加厂商附加开销，不超过模型上下文窗口。图片按下文的 token 上限计入，其他非文本内容返回 400。媒体数量由模型配置指定参数名与最大值，缺省或由厂商自动决定时按最大值冻结。影响单价的参数同样由模型配置列出参数名与可接受取值（如 `resolution: 720p、1080p`），网关从校验后的请求参数读取，以 `model.spec` 传给 `reserve`。缺省或取值不在列表内返回 400，该规格未定价返回 503 `HUA_GW_PRICE_UNAVAILABLE`，都不建任务、不冻结。请求中自报的价格档不参与计价。取值须可枚举，自定义像素尺寸要先有归档规则才能开放。计价用的 `provider` 来自逻辑模型配置，与冻结后选中的渠道无关。

**对话图片。** 逻辑模型配置 `images` 后才接受图片，未配置的模型返回 400。

| 配置 | 含义 |
|---|---|
| `tokensPerImage` | 在其余限制内，厂商对一张图片最多计多少输入 token，须覆盖所有清晰度档位 |
| `maxImages` | 单次请求的张数，重复图片逐次计数 |
| `maxEdge` | 图片长边像素 |
| `maxBytes` | 单张图片解码后的字节数 |

- 只接受 user 消息中的 `{"type":"image_url","image_url":{"url":"data:image/png;base64,…"}}`，格式限 PNG、JPEG、WebP、GIF。不接受外部链接，因为调用前无法确定尺寸，内容也可能变化。`detail` 等其他字段返回 400。
- 网关从文件头读取格式与尺寸，不信任声明。张数、像素或字节超限返回 413 `INPUT_TOO_LARGE`，格式不符或无法读取返回 400，都不建记录、不冻结。
- 冻结时每张图片按 `tokensPerImage` 计，不计 base64 字节，总量仍不超过上下文窗口。
- 图片原样转发，只选能力 `inputs` 含 `image` 的渠道。
- 实际用量超过冻结上限时按本节规则进入对账，不超扣。出现这种情况说明 `tokensPerImage` 配置偏低，应调高。

调用前无法确定上界则拒绝。结算必须满足 `0 ≤ C ≤ H`。缺少可靠用量、缓存量超过输入或实扣超过上限时进入对账，不按估价直接扣款。举例，冻结 100 单位，实际 63 单位，则释放 37 单位。同一回执投递两次，余额仍只净减少 63 单位。

### 3.3 渠道选择与厂商回执

参考 mina 的 `apps/api/src/modules/ai-routing/` 中 `routing-runtime.ts`、`platform-channels.repository.ts`、`route-planner.ts`、`llm-pool.ts` 与 `failover.ts` 的入口和类型。图片、视频和 LLM 共享渠道健康状态，池中只含平台连接。

1. 按账号、设备、IP 限流，按权益在 Redis 申请带过期和续租的并发名额。高级版优先准入，等待有上限。厂商并发另受数据库租约限制。拒绝或完成时释放名额，进程异常退出由租约到期回收，Redis 不保存任务或账本。
2. 冻结后按逻辑模型筛选已启用、协议与能力匹配的渠道，映射厂商模型别名。模型权重覆盖渠道默认权重，健康渠道加权轮转，零权重仅作备用。首批 LLM 协议的 `format` 为 `openai-chat`，`upstream` 填 HTTPS 接口前缀，能力须声明 `max_output_tokens`，支持工具调用的另加 `tools: true`。故障按渠道冷却，尊重厂商的 `Retry-After`，记录成功率和耗时。
3. 发送前以条件更新取得发送权并持久化渠道 ID、版本和提交标识。只有确认未送达或厂商明确拒绝且未产生费用时才能在同一报价下换平台渠道，每个候选最多一次。内容拒绝、参数错误直接结束。超时、连接重置、语义不明的 5xx、已出流或已返回任务 ID 都禁止改投。
4. 厂商支持幂等时传稳定提交标识。参考 mina `tasks/provider-receipt.ts` 的提交状态，保存回执 ID 和用量，不保存原始响应。轮询、取消、查账固定原渠道与版本。停用只阻止新请求，在途引用结束后才回收旧配置。平台密钥信封加密，只有 gateway 进程可在内存中解密，worker 仅传任务 ID 和租约凭据。

## 4. 数据与持久化

按 [09 §5–6](../09-data-placement.md) 和 [10 §3.5](../10-cloud-architecture.md) 落在 PostgreSQL 的 `gateway` schema。拟用 drizzle 前向迁移 `gateway/001`，单事务、可重复执行，保留上一版服务兼容性。下表为关键列，主键 ID 为 UUIDv7，时间为 timestamptz，计数与额度为非负 bigint，状态为带枚举约束的 text。各表有 `created_at, updated_at`。

| 表 | 字段、约束与索引 |
|---|---|
| `gateway_llm_calls`、`gateway_tasks` 共有 | `id, account_id, device_id, channel_id, hold_id` 为 uuid，`channel_revision` 为 bigint，`model_key, submission_id, status, error_code, price_version` 为 text，`params_hash` 为 bytea，`usage` 为仅含计量维度的 jsonb，`settled_at, next_check_at, lease_until` 为时间，`lease_version` 为 bigint。`hold_id` 唯一且非空，按账号与创建时间查历史，按状态、下次检查时间和租约到期时间扫描待处理项 |
| `gateway_llm_calls` | `client_call_id uuid, provider_request_id text, input_tokens, output_tokens, cached_tokens, latency_ms`。唯一 `(account_id, client_call_id)` |
| `gateway_tasks` | `client_task_id uuid, kind text, prompt_len bigint, provider_task_id text, cancel_requested_at, output_object_keys text[]`。唯一 `(account_id, client_task_id)`，已受理的厂商任务唯一 `(channel_id, provider_task_id)` |
| `gateway_temp_objects` | `id, account_id, client_task_id, task_id` 为 uuid，上传预留时 task_id 可空。另有 `purpose, slot, object_key, mime, sha256` 为 text，`bytes, expires_at, deleted_at`。object_key 唯一，账号、任务键、用途、槽位联合唯一，按未删对象的 expires_at 清理。输入另存 `kind, model_key` 为 text、`verified_at` 为时间，三列可空，缺少时不能被任务引用（迁移 `0002`） |
| `platform_ai_channels`、`platform_ai_model_routes` | 渠道版本唯一 `(channel_id uuid, revision bigint)`，含 upstream、format、密钥密文及密钥版本、模型别名、enabled、非负权重。路由唯一 `(model_key, channel_id)`，权重非负 |
| `ai_model_capabilities`、`ai_route_protocol_stats`、`model_provider_leases` | 能力按渠道和模型唯一，统计按渠道、模型、协议聚合。厂商名额按渠道和槽位唯一，含持有者、租约版本和到期时间，到期列建索引 |

- 只保存媒体参数的摘要与提示词长度，以及核账必需的模型、用量、状态和错误码。消息、提示词和回复只在内存转发，队列不存请求体。禁记正文、原始厂商错误、密钥、令牌、预签名 URL 和请求体，包括日志、追踪与错误上报。调用元数据保留 18 个月，账务流水由 CLD-API 管理。
- 私有临时桶以 `gateway/<account_id>/<client_task_id>/<purpose>/<object_id>` 隔离。上传签名绑定对象、校验和及大小，完成后验证文件类型和摘要，禁止覆盖已绑定输入。拒绝任意外部输入 URL。未绑定上传到期清理，已绑定输入在结算或释放后 24 小时删除。
- 上传地址对应 `purpose` 为 `upload` 的对象，客户端须以 `PUT` 发送与申请一致的 `Content-Type` 和 `Content-Length`，SHA-256 已签入查询参数，无需额外请求头。提交任务时网关在冻结事务之外读取实际内容，核对大小、摘要和文件头类型，再写入 `object_key` 指向的 `input` 对象。该对象从不签发上传地址，之后的上传不影响已核对的内容，也不依赖对象存储支持校验和。清理时两个对象都要删除。
- 提交 Seedance 时，网关只为已绑定的参考视频 `input` 副本签发公网可读的 HTTPS GET 地址。签名有效期 49 小时，覆盖方舟默认的 48 小时任务窗口并预留提交时间和时钟偏差。地址只随请求发送给方舟，不延长对象保留期。图片、音频使用 data URL。
- 绑定与任务受理、冻结同事务，并把输入的 `expires_at` 设为 `infinity`，在途任务的输入不会被清理。写任务终态的事务负责改为 24 小时后。续签已过期的输入会清除核对结果，要求重新上传。
- 结果转存、校验并结算成功，标为可下载即交付，起算 72 小时，客户端离线也可回来领取。重签不得延长对象寿命。网关到期禁读，worker 调度删除，确认删除后写 `deleted_at`，清理失败重试并告警，桶生命周期兜底。未交付的残片在失败或取消后清除。
- 到期删除与 18 个月记录清理实现在 `cloud/gateway/src/cleanup.ts` 的 `GatewayCleanup`，由 worker 执行。删除期间锁住记录行，续签同一槽位要等删除结束。删除请求可能在超时或部分失败之后才到达存储，所以续签已过期的输入换用新的对象键；旧键未确认删除时另留一条不带 `kind` 的记录继续重试。worker 用单独的循环执行清理，慢存储不拖住计费巡检。到期后留余量再删，避免到期前发出的写入在删除后落盘。失败或取消任务的产物残片不等 `expires_at`。
- Host 下载后校验摘要并导入 `ctx.mediaStore`。本地 `hua.db` 的 `gen_tasks`、`usage_records` 和 Session 仍由原模块管理。网关不建本地表，不写 `cloud_outbox`。临时对象删除、账号退出或云空间到期均不改变本地作品。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| SSE `data` | 厂商开始返回内容 | 兼容的增量片段、调用 ID | Host LLM adapter |
| SSE 完成或错误 | 成功结算后发最终 usage 和 `[DONE]`，中断时尽可能发错误帧后关流 | usage 或脱敏的 `code, retryable, call_id` | Host 据调用键查账，不能重放流 |
| 媒体状态变化 | 条件更新提交后由 GET 读取 | §3.1 任务快照 | `generation-cloud` 交给本地任务服务更新 |
| 到期检查 | worker 认领轮询、对账或清理项 | 记录 ID、租约版本、到期时间 | 网关内部处理器，重复投递按状态与租约版本去重 |

不新增推送总线或 Session 事件。上表后两项以数据库状态为准。客户端沿用原有会话记录和任务事件，事件通知不能触发二次扣款。

## 6. 给模型的工具

无新增工具。网关不向模型注入账号、额度、渠道或提示词，额外上下文开销为 0 token。现有工具的审批与预算仍由 Host 管理。

## 7. 给人的 UI

网关无独立界面。CLD-CLIENT 在现有模型选择、对话和任务卡展示云端来源、等待、生成中、取消待确认、核账中、实际用量与下载状态。未登录引导登录，额度不足引导查看权益。网络中断优先查询原请求，已过期提示检查本地媒体库。任何再次付费生成都需用户明确发起。

## 8. 失败与恢复

### 8.1 执行与中断

- **LLM** 正常路径为 `held → submitting → streaming → succeeded`。开流前失败返回 HTTP 错误，开流后不能改 HTTP 状态。客户端断开或主动停止时网关请求上游停止，在限定时间内收取最终 usage。已发生且可核实的 token 按实结算，即使流中断也保留 `interrupted` 和实扣摘要。确认未产生用量则释放。末帧丢失只查账，不自动重发消息。实现在 `cloud/gateway/src/llm/stream.ts` 的 `ChatStreams`。厂商发出首个有效片段才算受理，此前失败返回 HTTP 错误。OpenAI 兼容协议断开连接会丢失用量，因此客户端离开后网关不再转发，在 `drainMs` 内继续读取，超时才断开并转 `reconciling`。只有随结束原因或在其后到达的 usage 可用于结算。
- **LLM 用量** 由 `cloud/gateway/src/llm/usage.ts` 的 `meterChat` 归一化，不估算也不修正。
  - 缓存命中兼容 `prompt_tokens_details.cached_tokens`、`prompt_cache_hit_tokens`、顶层 `cached_tokens` 等写法，多处同时出现时取最大值，未报告按 0 计。
  - 以下情况视为缺少可靠用量，转 `reconciling`，不扣费：缓存量无法识别或超过输入，`total_tokens` 与输入输出之和不符，有输出却报告零输出，有输出用量却报告零输入。思考 token 不计入 `completion_tokens` 的渠道属于第二种，接入前须先适配。
  - 确认没有输出且用量全为零时净扣减为零：客户端仍在线则按 0 结算，已离开则释放。
  - 结算事务失败时以同参重试一次。仍失败则尽力转 `reconciling`，数据库不可用时由租约到期接管。
- **媒体** 正常路径为 `held → submitting → running → transferring → succeeded`。网关在请求仍在内存时提交，异步厂商返回 ID 后由 worker 轮询，同步返回的图片可直接转存。按固定槽位写入并校验全部承诺的产物后才能结算并开放下载。转存暂时失败从原回执恢复，不能再次生成。同步响应丢失且厂商无法补取时按不可交付处理。确定失败或不可交付则释放，标为 `failed`。
- **转存与补取** `cloud/gateway/src/media/delivery.ts` 的 `GatewayMediaDelivery` 为提交和轮询提供 `transfer` 和 `delivered`。仅接收内联图片或已配置 HTTPS 来源的文件，逐份限制大小并核对类型、字节数和 SHA-256。图片按实际张数计量。Seedance 的首份文件须为 MP4，按视频轨的呈现时长折算到毫秒，与厂商回执不符或缺少回执时转对账。可选尾帧须为图片，不单独计费。
- **解码校验** 网关镜像安装 FFmpeg，本机运行网关测试也需安装。每份文件（包括断点恢复时从桶读取的文件）在独立临时目录内按已识别的格式解码完整视频轨或图片，禁用网络协议。单次解码沿用转存超时，限制为单线程、最多 8 个流、每帧最多 33554432 像素、单次分配最多 128 MiB。解码报错或没有画面时任务失败，释放冻结，不提供下载链接。取消或解码进程被中断时不标记已校验，不扣费。
- **转存断点** `output_object_keys` 固定产物顺序，写桶前先登记每个槽位的摘要。重启后按摘要复用已写对象，异步任务可由原回执补齐缺失槽位。全部回读校验后写 `verified_at`，此后即使结算中断也可直接从桶恢复。结算事务写入到期时间，只有成功任务的原账号能补取，签名时长不超过剩余保留期。
- **取消竞争** 未提交时条件更新为 `cancelled` 并释放。已提交时只写取消意图，由原渠道确认。确认取消无交付则释放。厂商不支持取消或已完成时继续查结果，可交付成功仍结算。取消与成功通过同一终态条件更新裁决，迟到回执不改账。
- **写终态** 由 `cloud/gateway/src/billing/settle.ts` 的 `GatewaySettlements` 统一执行，状态、错误码、用量、输入清理时间与 CLD-API 的结算或释放同事务提交。`succeeded` 只能结算，`failed`、`cancelled` 只能释放，`interrupted` 有可核实用量时结算，否则释放。同参重放只读返回原回执，未取得终态的一方返回 `lost` 并停止写入。CLD-API 拒绝用量时整笔回滚，记录转 `reconciling`，由租约持有者安排下次检查。以 `OUTCOME_UNKNOWN` 关闭即按未核实到期释放，冻结到期前会被拒绝。
- **重启与未知结果** 处在 `held` 且未取得发送权的过期记录可直接释放。进入 `submitting` 后丢回执、用量缺失或发送结果未知均转 `reconciling`。按原渠道、提交标识或厂商 ID 查询，能恢复则继续原流程。没有正文可重放，也不根据超时推定失败。
- **租约** worker 用条件更新认领到期项，递增租约版本，续租失败停止写入。调用网关内部的 `advance(id, leaseVersion)` 驱动轮询、取消或结算，过期持有者不得提交。
- **对账** 事务提交结果不明先读取网关记录及 `lookup`。每日核对冻结、计量与流水，查找过期冻结、孤立回执和金额差异。到期前仍无法核实的转人工并告警，到冻结截止仍无可靠凭证则释放并关闭，不自动追扣。对账与超时释放同走终态条件更新，禁止独立定时器直接解冻在途任务。正常长任务需在到期前通过 CLD-API 续期。

### 8.2 错误约定

HTTP 错误体沿用 `{ code, message, retryable, details? }`，下表代码统一加 `HUA_GW_` 前缀。details 仅含安全的请求标识、状态与操作提示。可重试只允许以原键恢复操作。

| HTTP 与错误码 | 用户可采取的操作与账务结果 |
|---|---|
| 400 `INVALID_REQUEST`、413 `INPUT_TOO_LARGE` | 修正模型、参数、幂等键或输入，不冻结 |
| 401 `AUTH_REQUIRED`、403 `NOT_ENTITLED`、402 `INSUFFICIENT_CREDITS` | 刷新登录、查看权益或补充额度。拒绝新提交，不影响已有结算 |
| 404 `NOT_FOUND`、410 `EXPIRED` | 检查账号或本机副本。过期对象不再签发链接，原用量仍可查 |
| 409 `KEY_CONFLICT`、`STREAM_NOT_REPLAYABLE` | 核对原请求或查询调用摘要，禁止静默换键重发 |
| 429 `RATE_LIMITED`、503 `ADMISSION_UNAVAILABLE` | 按 `Retry-After` 等待。Redis 故障拒绝新调用，已受理记录继续核账 |
| 503 `PRICE_UNAVAILABLE`、`NO_CHANNEL` | 暂不可用。无报价不冻结，渠道耗尽且确定未受理则释放 |
| 502 `UPSTREAM_REJECTED`、`DELIVERY_FAILED` | 确认拒绝或媒体无法交付，释放。内容或参数拒绝不可自动重试 |
| 503 `OUTCOME_UNKNOWN` | 显示核账中。LLM 按原调用键查询，媒体按 §3.1 只读查询原任务。网关已取得媒体任务 ID 时可直接返回 202 和核账状态 |

## 9. 性能预算

M4 staging 验收目标，按 [10 §8](../10-cloud-architecture.md#8-部署与容量初始规模) 双网关实例、同地域依赖、100 条并发模拟流测量。扣除上游等待与文件传输后，首帧额外延迟 p95 ≤ 300 ms，任务状态查询 p95 ≤ 150 ms。SSE 和媒体转存使用有界缓冲和背压。worker 正常运行时到期项认领延迟 p95 ≤ 10 秒。记录准入拒绝率、各渠道首帧耗时、过期冻结数、待核账时长及清理积压。重复实扣或终态账差必须立即告警。

## 10. 测试计划

| 层次 | 场景与断言 |
|---|---|
| 单元 | 用固定时钟验证权重覆盖、备用、冷却与安全换路。表驱动验证缓存拆分、零用量、舍入边界、图片数量、视频时长、上限溢出与无报价拒绝 |
| 契约与快照 | OpenAPI 校验请求、响应、SSE 成功与中断帧。fake 与真实 CLD-API 运行同一冻结、续期、结算、释放和冲突断言。脱敏快照检查无正文、密钥、签名参数或跨账号标识泄露 |
| 集成 | 临时 PostgreSQL、Redis、对象存储和模拟厂商。双实例并发同键 100 次只提交一次，异参拒绝。余额只够一次时两键竞争至多一个获准。改价、跨月、会员到期不改变已冻结报价。逐笔核对净扣减、可用余额和月用量 |
| 故障与重启 | 在冻结提交后、发出请求后、回执落库前后、转存中、结算提交后断进程。模拟厂商超时、断流无 usage、Redis 不可用、过期租约、取消与成功竞争、重复对账。断言不盲重发、不双扣、冻结最终关闭 |
| 媒体回执恢复 | 网关已冻结并提交视频任务、Host 收到 202 前退出，重启后按原账号和持久化的键取回原 ID，继续轮询至交付，冻结和厂商提交各一次。另在键落库后、请求送达前退出，重启查询返回 404，本地进入 `unknown`，冻结和提交均为零。用另一账号查已受理的键得到相同的 404 |
| 隔离与保留 | 伪造设备、跨账号读写与取消、覆盖输入、签名过期均被拒绝。推进时钟验证 24 小时、72 小时、18 个月清理及删除失败重试。检查网关、代理、worker 的日志和追踪 |
| 端到端与性能 | staging 付费测试账号无 BYOK 完成流式对话、图片和视频。提交后关客户端，重启后取回、校验并入本地库，核对 CLD-API 流水。另验 BYOK 零网关请求、云端故障不切来源和 §9 预算 |

## 11. 拆分与估时

每行可独立开 Issue，估时含本行测试。依赖列的数字指同表 `CLD-GW-` 后缀。先合入定义、fake 和契约测试，再实现服务。首批每种能力接一个已选定的厂商协议，其他协议按相同验收单独拆分。

| 子任务 | 估时（人日） | 依赖 | 交付与验收 |
|---|---:|---|---|
| CLD-GW-01 对齐权益和账务接口 | 1 | CLD-API 身份、权益与计费定义 | 固化 §3.2 的定义、fake 和契约用例，验证终态互斥及跨月报价 |
| CLD-GW-02 发布网关 HTTP 契约 | 1 | 01、M0 auth | 生成 OpenAPI、模拟响应与流帧快照。契约测试验证 CLD-CLIENT 按键只读查询，丢失 202 后能取回原任务并继续轮询，未受理和跨账号均返回 404，查询不冻结、不提交 |
| CLD-GW-03 建表和租约 | 1 | 01、云端迁移基础 | 登记 §4 数据归属，执行两次迁移，验证唯一键、条件更新与旧租约失效 |
| CLD-GW-04 接入身份与准入 | 1 | 02、CLD-API 在线鉴权、Redis | 拒绝跨账号访问，验证并发上限、优先级、限流与掉线释放 |
| CLD-GW-05 接入计价与冻结 | 1 | 03、04、CLD-API 计价与冻结实现 | 验证同键竞争、余额竞争、无报价回滚和额度上限 |
| CLD-GW-06 接入实扣与释放 | 1 | 05、CLD-API 账务实现 | 同事务写终态，核对重放、取消冲突与差额释放 |
| CLD-GW-07 管理平台渠道 | 1 | 03、平台密钥配置 | 加密加载、版本轮换、禁用后原任务仍可查，日志无密钥 |
| CLD-GW-08 实现渠道选择 | 1 | 07 | 验证能力匹配、别名、权重、冷却、厂商租约与未知结果禁止改投 |
| CLD-GW-09 转发 LLM 流 | 1 | 05、08、LLM caller | 转发增量和工具调用片段，重复请求只查状态，首帧后不重投 |
| CLD-GW-10 结算 LLM 用量 | 1 | 06、09 | 核对缓存与输出计量，断流可查账，缺失用量进入对账 |
| CLD-GW-11 接收临时输入 | 1 | 03、04、临时桶 | 预签名上传，验证内容与归属，拒绝覆盖和过期引用 |
| CLD-GW-12 提交图片任务 | 1 | 05、08、11、图片 caller | 固定渠道，保存提交标识，模拟同步图片和异步回执 |
| CLD-GW-13 提交视频任务 | 1 | 12、视频 caller | 校验时长与分辨率，保存厂商任务 ID，超时不重发 |
| CLD-GW-14 轮询与取消 | 1 | 06、12、worker 调度 | 以原渠道轮询，验证取消冲突、续租与崩溃接管 |
| CLD-GW-15 转存与交付 | 1 | 13、14 | 校验产物后结算张数或时长，断点恢复不重复生成，原账号可补取 |
| CLD-GW-16 核对异常账目 | 1 | 10、15、CLD-API 对账查询 | 覆盖未知回执、续期、超时释放、每日账差告警及重复执行 |
| CLD-GW-17 清理与脱敏 | 0.5 | 10、15 | 用固定时钟核验保留窗口、孤立对象回收和敏感字段扫描 |
| CLD-GW-18 压测与故障演练 | 1 | 16、17、staging | 双实例注入故障，输出 §9 指标和逐笔对账结果 |
| CLD-GW-19 桌面联调 | 1 | 16、17、CLD-CLIENT 云端 adapter | 跑通 §10 三类调用、离线取回、来源隔离与账单核验 |

## 12. 依赖的待定决策

[D5a 已定](../11-decisions.md#1-已定)，账号和会员制度保留，会员附带云空间，另售容量包。以下采用 [11 §2.4–2.5](../11-decisions.md) 的默认值。

| 决策 | M4 默认值 | 改变时影响 |
|---|---|---|
| D5b 档位与价格 | 免费档可不登录使用本地 BYOK 和通用 preset，默认无云端额度和云空间。专业版月付或年付，含每月 AI 额度、云空间、全部 preset、高级链及更高并发。高级版增加额度和容量并优先排队。容量包只叠加空间，额度包一次性充值 AI 额度。价格、额度、并发和体验赠送由运营配置，默认不赠送 | CLD-API 调整权益、计价规则及发放策略。网关更新准入、优先级与测试矩阵，已冻结的请求沿用原报价。容量变化不参与 AI 计费 |
| D6 厂商与地域 | 阿里云华东（上海或杭州），同地域托管 PostgreSQL、Redis、OSS 和密钥管理 | 替换部署和密钥配置，重验预签名、生命周期、网络延迟与容灾，不改变调用键和账务语义 |

### 需在评审和上线前确认

- B0 与 CLD-API 在 01 前确认共享事务接口、用量舍入和异常账务规则。本文默认不可交付媒体不收费，超期无可靠凭证由平台承担，迟到证据交人工对账。
- 按 [09 §6](../09-data-placement.md#6-跨越边界的数据流)，生产上线前由法务确认备案、内容安全与日志留存要求。若需额外留存，另行评审隔离、加密、访问控制、删除期限和隐私告知。
