# 模块规格：CLD-API 云端账号、交易、权益与平台内容

- 负责人：E5（模块），E2-codex（本规格，Issue #605）
- 评审人：E6-slot、B0（方向批准）
- 状态：评审中
- 里程碑：M4，付费用户免配置使用云端模型，每笔额度变动可核对
- 相关：[02 模块拆分](../02-module-breakdown.md)、[01 目标架构](../01-architecture.md)、[09 数据归属](../09-data-placement.md)、[10 云端架构](../10-cloud-architecture.md)、[11 决策清单](../11-decisions.md)、[ADR-0006](../adr/0006-byok-keychain-no-fallback.md)、[CLD-0 桌面账号](CLD-0-ACCOUNT.md)

## 1. 职责与边界

CLD-API 在 M0 设备登录之上维护个人账号、会员周期、加购、支付宝与微信支付交易、云端额度账本、价格规则，签发权益并发布平台内容。用户付款后即使退出桌面端，服务端也能确认收款、发放权益、结算已发起的调用。验收时从订单能追到支付与发放记录，从每次网关调用能追到唯一冻结及其结局。

| 协作方 | 分工 |
|---|---|
| CLD-CLIENT | Host 发起登录、下单、查询与验签，展示缓存。每种能力显式选择 BYOK 或 cloud，按创建时的连接轮询、取消。失败直接报告，两个来源间禁止自动切换。BYOK 密钥和刷新令牌只存系统钥匙串，访问令牌只在 Host 内存中。 |
| CLD-GW | 校验在线身份和能力、控制并发、选渠道、保管平台模型密钥、转发请求、计量。网关及其 worker 调用本模块定价和账本接口，只有账本能改余额。CLD-API 不接收用户提示词、回复、媒体或 BYOK 密钥。 |
| CLD-SPACE（M6） | 消费容量变化，自行更新并核验 `spaces.quota_bytes`，处理备份、恢复、超额和只读期。M4 可计算容量，云空间可用前关闭单卖容量包的生产入口。 |
| 运营与发布 | 本模块提供受限的配置、查单、审计和发布 API。后台前端、安装包构建与 CDN 运维由相应部署方负责。 |

按 09 §5，创作数据以本地为准。登录、购买、欠费、注销都不修改本地作品，不触发作品上传。云端账号只持有身份、交易、权益、计量和平台内容。云空间单独开通，不引入 mina 的工作区、协作、创作实体或任务执行器。

## 2. 包与角色

| 包或进程 | 角色 | 入口与消费者 |
|---|---|---|
| `cloud/openapi/` | 对外契约 | 保留 [auth.yaml](../../../cloud/openapi/auth.yaml)，新增请求与响应由 Zod 生成 OpenAPI，供桌面端与运营端使用 |
| `cloud/api` | Bun + Hono 无状态服务，按领域提供实现 | HTTPS 路由和内部服务接口，复用 M0 身份服务，无桌面 Cordis ctx 键 |
| `cloud/worker` | 后台消费者 | 数据库租约领取到期、补单、发放、对账任务，多实例共享相同领域方法 |
| `cloud/gateway`、`cloud/space` | 内部消费者 | 只调用定义公开的操作。共享类型保持运行时中立，禁止消费者直接读写其他领域的表 |

### mina 裁剪依据

下表路径相对 [reference/mina/apps/api/src/modules](../../../reference/mina/apps/api/src/modules)。列出后续实现可取用的入口与类型，本规格没有移植代码。

| 模块 | 参考文件 | 保留与调整 |
|---|---|---|
| accounts | `accounts.routes.ts`、`accounts.repository.ts` | 保留短信挑战、注册与凭据分离，接入已有浏览器授权，去掉代登录和桌面 Cookie 会话 |
| growth | `growth.routes.ts`、`membership-entitlement.ts`、`membership-periods.ts` | 复用当前档位、有效周期、续期计算与账号锁语义，另算容量与额度。兑换、邀请及批量赠送保留来源标识，暂不开放运营活动入口 |
| payments | `payments.routes.ts`、`payment-gateway.ts`、`payment-subjects.ts`、`payments.repository.ts` | 沿用渠道查单、交易事实、租约和事务内 paid/closed 处理。支付宝与微信支付两个渠道都上线（产品负责人 12-21），分别移植 mina `gateways/alipay`、`gateways/wechat` |
| billing | `billing.routes.ts`、`credit-top-up.routes.ts`、`billing.repository.ts` | 保留充值、按业务键冻结和流水查询，余额独立于账号表，统一使用 10 §3.3 的 settled 终态 |
| pricing | `pricing.repository.ts`、`token-charge.ts` | 按模型、渠道、任务和计量项匹配，拆分输入输出 token。去掉内置价格表，由运营发布版本 |

## 3. 服务接口

### 3.1 桌面与浏览器

下表桌面路径省略 `/v1`。沿用 M0 的 `X-Client-Platform`、`X-Client-Version`、`X-Hua-Device-Id`。除登录流程、公开发布信息外，桌面请求必须携带 Bearer access token。服务端校验会话、设备和账号状态，从认证结果取账号，按账号过滤所有资源。GET 只读、可重试、免费。除明确说明的付款、入账与结算外，其余操作均不收取用户费用。列表以不透明 cursor 和 limit 分页，返回 items、next_cursor。时间用 UTC，金额为人民币分，额度为独立的整数最小单位，容量为字节。

| 方法 | 输入与前置条件 | 成功结果与副作用 |
|---|---|---|
| `POST /auth/device`、`/auth/token` | PKCE challenge → 浏览器登录并确认设备 → `hua://auth/callback?code=…` → code、verifier、device_info | 新建尝试返回 device_code、user_code、verify_url、expires_in。一次性兑换 1 小时访问令牌和 90 天刷新令牌，重复兑换拒绝 |
| `POST /auth/refresh`、`/auth/logout` | refresh_token | 前者轮换，旧值立即失效。后者幂等吊销会话，返回 204。保留 M0 清除钥匙串后尽力退出语义 |
| `GET /me`、`GET /devices`、`POST /devices/{id}/revoke` | 本人会话 | 保留 user、account、membership.tier，列出设备摘要与最后活跃时间，撤销本人设备幂等使其会话失效 |
| `GET /membership` | 当前账号 | 当前档位、起止、有效加购及下一发放日 |
| `GET /membership/plans` | 无需登录（产品负责人 12-21：未登录可看会员价格）；带有效令牌时，额外标出当前档位与可续费项 | 可售项含 product_id、kind、版本、周期、权益、分价与币种。只返回已上架的公开商品，不含账号信息；按 IP 限流，可走 CDN 短缓存 |
| `POST /orders` | product_id、商品版本、method_id、幂等键。服务端核价，版本过旧要求重新确认 | 返回 order_id、应付分、币种、状态、有效期和可用时的 checkout。创建待付单，只有用户在所选渠道（支付宝或微信支付）确认才会付款 |
| `GET /orders`、`GET /orders/{id}`、`POST /orders/{id}/cancel` | 列表可按状态筛选，取消带幂等键 | 返回本人订单、支付及发放状态。未付单登记关单请求，重复取消返回当前结果。已付单不能用取消退款，返回原订单 |
| `GET /entitlements` | 当前账号 | 返回签名 JWT。重复读取不发放额度，见 §3.3 |
| `GET /billing/overview`、`GET /billing/transactions` | 流水可按起止时间、模型、类型筛选 | 返回余额、冻结、可用额、当月用量，或逐笔时间、类型、计量项、数量、变动额、结余和业务引用 |
| `POST /pricing/estimate` | 模型、任务类型、预计用量与影响单价的参数 `spec`，档位由服务端解析 | 返回分项、总额度、规则版本、有效截止及决定单价的 `spec`。无副作用，不冻结，价格变化后需重新估算 |
| `GET /catalog/latest?kinds=…&since=…`、`GET /client/latest?platform=…&arch=…&channel=…` | 公开，各类版本见 §3.4 | 返回签名发布清单列表，或匹配的客户端版本、最低支持版本、强制标志、说明与制品链接 |

浏览器保留 M0 的 `/auth/authorize` 与 `/auth/login`。新增 `POST /auth/sms/code`（手机、用途、图形验证 → challenge_id、过期时间）和 `POST /auth/sms/verify`（挑战、验证码、user_code → 已验证的网页身份）。注册须明确确认，原子创建个人账号。短信按用途限次、单次消费，重复发送受冷却限制。网页仍需本人确认设备。上述身份操作均不扣用户额度。

所有产生订单或花钱的 POST 必须带 `Idempotency-Key`。按账号、操作和键保存请求摘要与结果引用，同键同参先于价格与状态检查返回原业务对象（处理中返回 202 与查询标识），异参返回 409。缺键拒绝，网络超时不得换键重下。渠道通知使用渠道事件号和商户单号防重。

### 3.2 支付、定价与账本

订单详情与列表返回以下三组状态，列表的 `status` 筛选只接受订单状态。桌面端遇到无法识别的状态时显示可本地化的「未知状态」，保留查单入口，不据此发起支付或判定发放成功。

| 字段 | 取值与含义 |
|---|---|
| `status` | `pending` 待付，`cancel_requested` 已请求取消、待渠道确认，`paid` 已付，`cancelled` 用户取消后确认关单，`closed` 过期等其他原因确认关单 |
| `payment_status` | `unpaid` 未确认付款，`paid` 已确认付款，`closed` 渠道已确认关闭 |
| `grant_status` | `pending` 尚未发放，`granted` 已发放，`failed` 发放失败。已取消或已关闭的未付单不再等待发放 |

`POST /v1/payments/notify/alipay` 与 `POST /v1/payments/notify/wechat` 接收渠道原始通知，按渠道验签，核对商户、应用、商户单号、渠道交易号、币种和实付分。通过后与主动查单共用同一处理器。只在事务提交后按渠道协议确认，重复成功通知直接确认。客户端跳转结果不能作为发放依据。

1. 会员下单时在账号锁内检查档位，同一账号最多保留一笔未决会员订单，避免同时购买不同档位。先持久化订单商品快照与唯一商户单号，再在事务外调用渠道。创建结果未知时按原单号查单。会员、容量包走 membership_order，额度包走 credit_top_up。
2. 对已确认付款，在同一个 PostgreSQL 事务中由各领域方法锁定账号、核对订单和支付状态、写支付事件、标记已付，并按来源唯一键创建周期、加购或额度入账。任何一步失败整体回滚，worker 重查。关闭请求和过期都要等渠道确认，已付款优先处理，矛盾终态隔离对账。关单时渠道把刚到的付款退回的，订单按关闭处理，不发放。
3. 每日按商户单号比对渠道收款、订单、发放，再按账号核对流水与余额。差异留审计并告警，禁止直接覆盖账本。

下列操作限已认证的内部服务使用，账号取自已验证会话或持久化任务。调用方不能传入应扣金额。冻结前检查在线权限、规则版本及可用额，媒体任务和 LLM 调用各自使用稳定的调用 ID。

| 操作 | 输入 → 输出 | 幂等性及费用 |
|---|---|---|
| `quote` | 模型、渠道、任务、规格、档位、计量上限 → 规则快照与最高额度 | 只读。按生效窗口、精确模型优先于显式 default、规格、档位和计量项匹配。缺项或同优先级冲突拒绝调用 |
| `reserve` | 账号、调用类型与 ID、报价版本、用量上限 → hold_id、冻结额、到期时间 | 账号锁内复算，唯一调用键只冻结一次。可用额 = 余额 − 所有 held 之和，余额不变。冻结成功才可请求厂商 |
| `settle` | hold_id、最终可信计量、厂商引用 → 实扣、释放差额、流水 ID | 仅 held → settled。按冻结时规则扣实际额，释放剩余，余额、流水、月用量同事务提交 |
| `release` | hold_id、确认未计费的失败或取消，或对账超期仍无可靠用量凭证 → released、释放额 | 仅 held → released，释放全部，不扣款。终态重复请求返回原结果，异参或竞争终态拒绝 |
| `grant` | 账号、已付充值单或周期与月份 → 入账流水、余额 | 按来源唯一，金额从已核实商品快照读取。无额外支付 |

各项用量按规则定义的单位数与整数单价计算，以精确分数累加，合计后向上取整到最小额度单位。冻结上限与实扣共用这一算法。LLM 区分输入、输出，单列缓存命中时从普通输入中剔除，输出上限取 max_tokens。媒体按规则计张、秒或次。实耗超过冻结上限或计量缺失时保留冻结并告警核查，不自动超扣。断流以网关最终计量为准。冻结到期先查调用状态，运行中续租，已结束再结算或释放，未知结果进入待核查队列。到冻结截止仍无可靠用量凭证时，对账方以 `expired_unverified` 释放，费用由平台承担，不追扣。worker 的冻结巡检（`HoldPatrol`）不是上述对账方：它经网关实现的 `CallCheck` 查状态，只续租运行中的调用，状态未知时保持冻结、记入 `review_reason` 并告警。按截止时间释放由网关对账（CLD-GW-16）随调用终态一起写入。

**按规格定价。** 图片和视频规则可带 `spec`，写明影响单价的参数及取值，如 `{"resolution": "1080p"}` 或 `{"quality": "high", "size": "4K"}`，数字与布尔值写成字符串。没有 `spec` 的规则适用于该模型的全部规格，迁移前的规则都属于这一类。

- 选价时先取精确模型，没有才取 `default`。所选层级中只要有带 `spec` 的生效规则，就必须命中其中一条，否则返回 `HUA_PRICING_MISSING`，不回退到无 `spec` 的规则、其他规格或 `default`。
- 同一模型、渠道、档位和计量项在重叠窗口内的 `spec` 必须使用相同的参数名，避免一次请求命中两个价格。违反时写入返回 `HUA_PRICING_CONFLICT`。
- 请求多传的参数不影响选价。`estimate` 返回实际决定单价的 `spec`，供报价与审批展示。
- 报价版本区分规格，低规格的版本不能用于冻结高规格。冻结记录保存 `spec` 与规则快照，结算只用快照。
- 运营为已有模型分规格时，各规格的规则应使用同一个未来的 `starts_at`。第一条生效后，尚未定价的规格立即被拒绝。

### 3.3 权益与月度发放

按服务端时间选择 `[starts_at, ends_at)` 内的有效会员周期，无有效周期为 free。首次购买立即生效，同档续费从原到期日衔接。跨档规则按 §12 处理，拒绝时在创建支付前返回 409 HUA_ORDER_TIER_CONFLICT。按购买锚点逐自然月发放，短月取月末，下月仍用原锚点，年付不一次发全年额度。即时生效的首月随支付事务入账，后续由 worker 按周期和月序号补齐。续费尚未生效时不预发。容量包独立计时，额度包一次入账，两者都不改变会员档位。

`GET /v1/entitlements` 返回 `{ token }`。Ed25519 签名 JWT 使用 kid 选择密钥，载荷含 `sub, account_id, plan, features[], quotas, iat, exp, grace_until, kid`。quotas 包含月额度、并发上限和 `space_quota_bytes`（当前档位容量 + 全部生效容量包之和）。余额另查账本。有效期 24 小时，之后 7 天宽限只用于已验签的本地权益，过期后回到免费能力。上线、支付完成或账号切换时重取。在线付费操作按服务端实时状态裁决，不接受缓存 JWT 作为扣费或上传授权。

私钥加密存储。先随客户端分发新公钥，再启用新 kid，旧公钥覆盖已签令牌及宽限期。拒绝未知 kid、签名损坏、账号不匹配的令牌。会员或加购变化时重新计算容量，M6 通过 §5 通知空间服务；后者在上传前核对最新容量，全部到期按 09 §9 只读 90 天。

### 3.4 平台发布与运营

运营接口仅在内网或 VPN 开放，逐项校验角色，记录操作者、版本、操作结果和脱敏差异。配置写入按预期版本条件更新，冲突返回 409。发布、补查使用幂等键，均不主动扣款。

| 方法 | 输入 → 结果 |
|---|---|
| `PUT /v1/admin/products/{id}`、`/pricing-rules/{id}` | 商品权益、周期、分价及上下架状态，或匹配维度、单位、额度单价、生效窗口 → 新配置版本。禁止覆盖历史订单与冻结快照 |
| `PUT /v1/admin/payment-methods/{id}`、`POST /v1/admin/payments/{id}/sync` | 渠道配置和密钥引用 → 脱敏状态。按支付 ID 补查 → 复用 §3.2 处理后的状态 |
| `POST /v1/admin/catalog/releases`、`/client/releases` | 内容种类与制品引用，或平台、架构、通道、版本、更新策略和制品引用 → 校验、签名并发布后的版本 |

models、pricing、prompts、templates 使用全局递增发布号。每份清单包含 kind、version、不可变下载地址、长度、SHA-256、发布时间、kid 与签名。先校验内容并上传发布桶，再在同一事务内分配发布号、签名并提交可见记录，使发布号按可见顺序递增。回退内容须发布更高版本。客户端启动及每 6 小时按固定 kinds 集合查询，返回各类大于 since 的最新版，未变化返回空列表。全部验签、校验摘要并替换成功才推进该集合游标。失败沿用上一有效版本，展示价不参与结算。

仅基础提示词包可进入公开制品。高级包正文加密保存在云端，网关经内部接口 `resolvePrompt(account, pack_key, version)` 检查实时权益后在内存中使用，只读且不单独计费。禁止把高级正文写进 CDN、公开清单、日志或错误响应。

## 4. 数据与持久化

沿用 [0001_identity](../../../cloud/api/drizzle/0001_identity.sql)。拟从 0002 起依次增加 identity 扩展、growth、billing、payments、catalog 与 ops 迁移。每版单事务、按迁移记录防重，只向前兼容升级。先加可空列、回填验证、切换读取，旧版本退出后再收紧约束。仅手机号注册在旧版邮箱必填的读取方全部升级后开放。所有新实体实现前按 09 §5 核对登记。无新增本地表或 Session 格式。

PostgreSQL 主键默认 UUIDv7，外部引用为 uuid，时间为 timestamptz，状态为带约束的 text，金额、额度、字节、版本为 bigint，跨 JSON 边界用十进制字符串表示这些大整数。表按 10 §3 分 schema，各自领域方法读写，跨域通过同一事务调用，禁止业务跨 schema 联表。

| 领域与表 | 字段、索引与约束 |
|---|---|
| identity.users、accounts、devices、auth_sessions | 保留 M0 邮箱密码账号与设备绑定，新增唯一 phone_hash、phone_encrypted、status。短信用户允许邮箱为空，至少一种登录标识。accounts.owner_user_id 唯一，原 membership_tier 仅作展示兼容，/me 从 growth 取有效档位 |
| identity.sms_challenges、auth_events、auth_rate_limits、registration_ip_blocks | phone_hash、purpose、code_hash、attempts 整数、expires_at、consumed_at，按手机摘要与用途索引。失败锁定、频率限制和封禁按主体及失效时间检索 |
| growth.membership_tiers、membership_plans、addon_products | 稳定商品键与版本联合唯一，features_json 为 jsonb，monthly_credits、bytes、周期月数、price_minor、status。付费商品必须有已配置的正价 |
| growth.membership_orders、billing.billing_top_ups | account_id、product_id、snapshot jsonb、amount_minor、status、幂等键与请求摘要。按账号与创建时间索引，订单键在账号内唯一。未决会员订单按账号建部分唯一索引。额度包商品配置保存在 ops.platform_settings |
| growth.membership_periods、account_addons | account_id、tier_id 或 product_id、source、order_id、起止、权益快照。会员周期另记月度发放进度 granted_months、下次处理时间 grant_due_at、失败次数与错误码。来源与来源 ID（订单使用 order_id）联合唯一，结束晚于开始，按账号与有效期索引。会员周期互斥，加购可重叠。按账号和下一变化时间索引，worker 到点触发重算 |
| growth.entitlement_signing_keys | kid 唯一、public_key、private_key_encrypted、加密密钥版本 key_version、active_from、retired_at。active_from 为空表示公钥已生成、尚未启用。签发时只允许一把活动密钥 |
| growth.entitlement_states | 每账号一行，保存最近一次已通知的 version、当前会员周期、容量和 next_change_at。按 next_change_at 索引，worker 据此找到需要重算的账号。重算失败记 sync_retry_at、次数与错误码 |
| payments.payment_methods、payments、payment_events | 渠道配置密文。支付含 subject、account_id、amount_minor、currency、status、expires_at、lease_token、lease_until。商户单号、业务单各唯一，渠道与交易号联合唯一。事件只追加，按渠道与事件 ID 去重，无事件号按交易事实摘要去重 |
| billing.credit_balances、billing_holds | 每账号一行 balance、version，余额非负。冻结含账号、调用类型与 ID、amount、规则快照 jsonb、status、expires_at。调用键唯一，按状态和到期时间扫描。终态另存 outcome jsonb（结算用量与厂商引用，或释放原因）和 closed_at，供重试比对与对账 |
| billing.billing_transactions、account_quota_usage | 流水只追加，账号、类型、业务引用联合唯一，记录带符号变动、balance_after、模型、渠道、计量明细与时间。按账号、时间和 ID 分页。月用量按账号、月份、计量项唯一，月份取冻结创建时的 UTC 月份，跨月结算不改变归属 |
| billing.pricing_rules | model_key、provider、task_kind、metric、tier、spec jsonb（影响单价的参数，空对象表示全部规格）、单位数、单价、起止、版本。匹配维度与生效时间联合索引，同一维度窗口不能重叠 |
| catalog.catalog_releases、prompt_pack_versions、client_releases | 发布号唯一，按 kind 与版本索引，存 manifest_json、signature、object_key。包键与版本唯一，分 basic、advanced。客户端按平台、架构、通道与版本唯一 |
| ops.platform_settings、admin_audit_events、domain_events、idempotency_keys | 版本化运营设置 jsonb，审计按操作者和时间索引。需异步投递的领域变更在来源事务内记事件 ID、账号、版本、重试时间与租约，按未完成状态扫描。操作键表以主体、操作、键联合唯一，存摘要与结果引用，跨两类订单统一防重 |

发布桶只放平台公开制品。Redis 只存限流、准入和短期缓存。日志不记录手机号明文、令牌、密钥、支付原文或创作正文。认证审计保留 12 个月，网关调用元数据由网关保留 18 个月，支付事件按财务要求长期留存。账号注销时撤销会话、清理账号与云空间数据，隔离须保留的交易记录。客户端仅按 09 §5.1 缓存权益、目录和展示余额，不备份凭据。

## 5. 事件

以下为云端领域事件，不进入 harness Session。事务提交后消费，异步投递至少一次，消费者按 event_id 去重。状态类通知带账号版本，旧版本忽略，发现缺口重新读取权威状态。支付发放和扣费在原事务完成，通知丢失不能影响账本。

| 事件 | 时机与载荷（均含 event_id、发生时间） | 消费者 |
|---|---|---|
| `identity.device_revoked` | 撤销后，user_id、device_id | 网关清理认证缓存，后续请求检查会话 |
| `payments.changed` | 渠道确认后，order_id、payment_id、status | 对账 worker、运营查单 |
| `growth.entitlements_changed` | 周期生效、到期、加购变化，account_id、版本、容量、下一变化时间 | 权益缓存失效，M6 空间服务按版本更新容量 |
| `billing.changed` | 入账、冻结、结算、释放后，account_id、版本、ref_id、类型 | 余额缓存、对账 worker |
| `catalog.published` | 发布记录可见后，kind、version | 目录缓存刷新。桌面通过 §3.4 拉取 |

## 6. 给模型的工具

无新增工具、卡片或上下文，额外 token 开销为零。模型不能下单、替用户支付或读取凭据。桌面端已有花费审批通过服务取得估价，网关独立核价。

## 7. 给人的 UI

本模块提供浏览器授权页和接口，账号设置与交易展示归 CLD-CLIENT。授权页显示设备短码、登录方式、确认与拒绝，过期提示回桌面重试。短信发送中禁用重复操作。桌面交互示意如下。

```text
设置 / 账号    [登录] → 浏览器确认 → 当前档位 · 到期时间    [设备管理] [退出]
会员与加购     可售商品 · 周期 · 权益 · 应付金额            [支付宝] [微信支付]
订单详情       待支付 [取消] → 确认中 [刷新] → 已发放 / 已关闭
额度与流水     可用 · 已冻结 · 本月用量                    [按时间或模型筛选]
```

无流水显示空状态。加载时保留上次数据并标注更新时间，离线标记缓存、停用支付，查单超时显示原订单号与重查入口。支付成功后刷新权益与余额，失败时仅重读，避免引导重复支付。

## 8. 失败与恢复

新增 JSON 错误沿用 `{ code, message, retryable, details? }`。details 只含安全的字段名、资源引用或重试提示，渠道通知按渠道协议应答。按账号、设备、IP 限流。客户端只对可重试错误退避重试，写操作复用业务键。

| 状态与错误码 | 恢复动作 |
|---|---|
| 401 `HUA_AUTH_REFRESH_INVALID`、403 `HUA_ACCOUNT_REVOKED` | 轮换旧值不可重放，响应丢失且旧值失效时重新登录。设备被撤销则停止云端操作 |
| 429 `HUA_AUTH_RATE_LIMITED` | 返回 Retry-After，提示稍后再试，短信挑战超限重新申请 |
| 409 `HUA_ORDER_KEY_CONFLICT`、`HUA_PRICING_CHANGED` | 前者按原单查结果，后者重新展示价格并等用户确认 |
| 409 `HUA_ORDER_PENDING`、404 `HUA_ORDER_NOT_FOUND` | 前者表示已有未决会员订单，打开原单继续支付或取消。后者不区分订单不存在与属于其他账号 |
| 503 `HUA_PAYMENT_UNAVAILABLE`、409 `HUA_PAYMENT_MISMATCH` | 已建单显示确认中，worker 查原单。金额或身份不符拒绝发放，隔离并告警 |
| 403 `HUA_ENTITLEMENT_REQUIRED`、409 `HUA_BILLING_INSUFFICIENT` | 调用前拒绝，提示刷新权益或充值。禁止改走 BYOK |
| 422 `HUA_PRICING_MISSING`、409 `HUA_BILLING_HOLD_CONFLICT` | 缺价禁止按零价放行。冲突按原引用读账，保留原终态，差异交对账 |
| 503 `HUA_ENTITLEMENT_SIGNING_UNAVAILABLE`、`HUA_CATALOG_UNAVAILABLE` | 禁止返回未签名内容，保留仍有效的本地缓存并提示重试 |

worker 重启扫描过期租约、未决支付、到期冻结和漏发月份，条件更新必须带当前租约令牌。重复失败记录最后错误码、下次重试时间，达到配置上限告警，运营按原引用补查。数据库不可用时停止收费与发放，不依赖 Redis 重建资金状态。监控未决订单年龄、超时冻结数、漏发月数、账差、签发与发布失败数。

## 9. 性能预算

按 10 §8 初始双实例规模，拟在 staging 用一万账号、每秒 50 个混合请求持续 10 分钟验收。服务端 p95 目标为权益、余额、目录读取 200 ms 内，单页 50 条流水 300 ms 内，冻结或结算事务 150 ms 内。另报渠道往返和 CDN 下载时间，持锁期间禁止网络请求。模拟重启后 5 分钟内重新领取已过租约的任务，账差和重复扣费均为零。

## 10. 测试计划

| 层次 | 必测场景与判据 |
|---|---|
| 单元 | 固定时钟验证月末、闰年、续期边界、年付逐月发放和容量叠加。价格窗口、缓存 token、向上取整、缺规则、超限及大整数往返 |
| 契约与快照 | 共享类型用 vitest，服务用 bun test。固定 OpenAPI、脱敏错误和签名清单样例。M0 Host 跑设备授权、刷新、退出、/me；fake 与真实账本跑同一组冻结与终态断言 |
| PostgreSQL 集成 | 临时库分别从空库和带 M0 账号的 0001 升级，再执行迁移无变化。验证跨账号读写拒绝、双设备并发冻结、重复键异参、结算与释放竞争、事务中断全部回滚 |
| 支付与重启 | 模拟伪造通知、错商户、错金额、回调先于下单响应、重复通知、取消与付款竞争、丢回调、worker 双实例抢租约。关桌面后重启服务，查单与月发放各只入账一次 |
| 权益与发布 | 新旧 kid 轮换、错账号、到期与宽限边界、容量到期乱序通知、篡改制品、旧版本重放、部分下载失败。扫描公开包和日志，确保无高级正文、令牌或密钥 |
| M4 端到端 | staging 测试账号分别经支付宝沙箱和微信支付沙箱购买会员、加购、充值，免配模型密钥完成一次流式调用及媒体任务。关闭客户端后结算，重开核对订单、权益、余额和流水。失败不切换来源，原有本地创作可继续 |

CI（`.github/workflows/hua-cloud-api.yml`）在 PR 改动云端代码、其依赖的工作区包或锁文件时运行 `cloud/api` 与 `cloud/gateway` 的类型检查、OpenAPI 一致性检查和全部 `bun test`，结果计入汇总检查 `ci`，每次合并到 main 后也运行。它使用固定版本的 bun 和只在本次 job 内存在的 PostgreSQL 16 与 Redis 7，任何用例被跳过都算失败。新增外部依赖的测试要在该工作流中提供依赖，依赖了新的工作区包时要同步 `hua-pr-checks.yml` 的 `cloud-changes` 路径和工作流的构建步骤。

账本验收样例（测试单位）：入账 100，冻结 70 后可用 30，并发再冻结 40 应拒绝。实扣 45 后余额和可用额均为 55，重复结算保持 55。再冻结 20 并确认未计费后释放，余额仍为 55。逐笔核对期初余额加流水净额等于期末余额。

## 11. 拆分与估时

每行可独立建 Issue，编号前缀统一为 `CLD-API-`，依赖栏数字引用本表。估时含对应测试，单位为人日。先合入契约、fake 和契约测试，网关、客户端与空间服务可据此并行开发。

| ID | 交付与验收 | 人日 | 依赖 |
|---|---|---:|---|
| 01 | 账号、商品、订单与权益 OpenAPI 和 fake，M0 样例兼容 | 1 | 本规格批准、M0 auth |
| 02 | 定价、账本、目录、运营接口与领域事件定义，fake 覆盖同键重放 | 1 | 01 |
| 03 | identity 增量迁移及设备列表、撤销，会话立即失效 | 0.5 | 01 |
| 04 | 短信挑战、限流和注册，模拟发送验证单次消费 | 1 | 03 |
| 05 | 浏览器短信登录与设备确认，密码登录回归 | 0.5 | 04 |
| 06 | ops 迁移、运营鉴权审计、幂等键、事件投递和租约，双实例防重 | 1 | 02 |
| 07 | growth 商品与周期迁移、商品配置与查询，版本冲突拒绝 | 1 | 06 |
| 08 | 会员续期、加购叠加、到期计算与 /me，月末边界通过 | 1 | 07 |
| 09 | 权益签发、轮换和容量变化事件，验签及错账号用例通过 | 1 | 08 |
| 10 | billing 账本迁移、账号锁与 grant，重复发放只入账一次 | 1 | 02 |
| 11 | 价格规则迁移、运营配置与估价，验证分项舍入及历史版本 | 1 | 06 |
| 12 | reserve 复算与原子冻结，并发不可透支 | 0.5 | 10、11 |
| 13 | settle、release 与月用量，竞争只产生一个终态 | 1 | 12 |
| 14 | 余额和流水分页，跨账号不可见，流水可重算余额 | 0.5 | 13 |
| 15 | 支付迁移、渠道配置及支付宝适配，模拟下单、验签、查单和关闭 | 1 | 06 |
| 15b | 微信支付适配（移植 mina `gateways/wechat`），模拟下单、验签与解密通知、查单和关闭，与支付宝共用支付事务 | 1 | 15 |
| 16 | 会员、加购、充值建单与状态查询，重复请求复用原单 | 1 | 07、10、15 |
| 17 | 通知与主动查单共用支付事务，三类商品各发放一次 | 1 | 08、16 |
| 18 | 取消、过期关单与缺通知补查，重启恢复并验证迟到付款 | 1 | 17 |
| 19 | 年付逐月发放、续期和会员、容量包到期 worker，跨月停机后补齐 | 0.5 | 17 |
| 20 | 冻结巡检与网关状态对接，未知状态不误释放 | 0.5 | 13、CLD-GW 状态契约 |
| 21 | 日对账与告警，注入支付、发放、账本差异均能定位 | 1 | 14、18、19、20 |
| 22 | catalog 迁移、签名上传与增量查询，失败版本不可见 | 1 | 06、11 |
| 23 | 基础包发布与高级包内部读取，公开制品无高级正文 | 0.5 | 09、22 |
| 24 | 客户端更新策略发布和查询，平台与通道隔离 | 0.5 | 22 |
| 25 | staging 短信联调、轮换与重启演练；支付宝、微信支付先用假渠道跑通全部代码，并交付联调手册（配置项、回调地址、逐步核对清单），真实渠道由产品负责人最后联调，不阻塞其他任务 | 1 | 05、09、15b、18、19、测试资质 |
| 26 | M4 免配置付费闭环联调，核对 §10 账本与内容更新 | 1 | 21、23、24、25、CLD-GW、CLD-CLIENT |
| 27 | staging 压测与故障恢复，记录 §9 各项结果 | 0.5 | 26 |

## 12. 依赖的待定决策

D5a 已定，登录与会员并存，云空间随会员提供，容量包可独立购买和叠加。以下按 [11 §2.4–2.5](../11-decisions.md) 默认值编写，供 B0 评审。

| 决策 | 当前默认值 | 改变时影响 |
|---|---|---|
| D5b 档位 | 免费支持免登录 BYOK 和通用 preset，无内含云额度或空间。专业版月付或年付，含每月额度、空间、全部 preset、高级链与更高并发。高级版同周期，更多额度与空间、优先队列。容量包按月或年叠加，额度包一次充值 | 调整商品、features、quotas、发放与网关准入映射，更新客户端展示、契约样例和到期测试。已有订单仍按快照履约 |
| D5b 价格与赠送 | 商品价、模型计量价、容量和月额度均由运营配置。测试环境使用占位配置，生产缺价不售。目标毛利、具体价格及体验赠额待定，默认不开注册赠送 | 运营改版并重发目录即可调价。启用赠送需增加注册来源唯一键、风控及对账用例 |
| D6 云厂商与地域 | 阿里云华东，上海或杭州。托管 PostgreSQL、Redis、OSS 与 CDN、短信和 KMS | 变更服务端点、密钥引用、发布桶、短信适配、回调域名、部署与恢复演练，重新核算流量成本。桌面协议和本地数据归属不变 |

本规格建议 M4 先支持同档手动续费，跨档购买在折抵政策确定前拒绝并提示到期换档。已发额度按余额结转，若需区分月赠到期与充值长期有效，须在账本实现前确定分批扣减和冻结跨期顺序。生产开放另依赖商户与短信资质、域名备案及 09 §6 所列内容安全和留存要求的确认。
