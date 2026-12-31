# 10 · 云端技术架构

> 2026-12-31 起 hua 自己的云端停止增加功能，代码保留。账号、会员、支付和平台 AI 以后由 mina 提供，见 [与 mina 的生态整合](design/mina-integration.md)。

> 定稿：2026-12-12（部署所在的云厂商与地域待定，见 §8）。云端的职责只有三件事：**身份与钱**、**替用户调用 AI**、**下发平台内容**，外加付费的**云空间**（创作数据的持续备份与恢复）。不做协作与分享。
> 技术栈沿用 mina 后端（Bun + Hono + PostgreSQL + drizzle），代码放在 fork 仓库的 `cloud/` 目录（ADR-0010）。数据边界见 [09](09-data-placement.md)。

---

## 1. 服务拓扑

```text
                         ┌───────────── CDN ─────────────┐
                         │ 安装包、更新清单、目录与提示词包（签名静态文件） │
                         └────────────────────────────────┘
桌面端 ──HTTPS──▶ 负载均衡 / WAF
                    ├──▶ api（Hono，无状态，多实例）
                    │     auth · account · entitlement · billing · payments · catalog · client · admin-api
                    ├──▶ space（Hono，无状态，多实例）
                    │     云空间：结构化数据推送与拉取、画布更新、媒体预签名上传与下载、恢复
                    ├──▶ gateway（Hono，无状态，多实例）
                    │     /v1/chat/completions（SSE 流式）· /v1/media/tasks
                    └──▶ admin-web（运营后台，内网或 VPN 访问）

worker（单独进程，可多实例，任务通过数据库租约认领）
   ├─ 媒体任务轮询与结算（不依赖客户端在线）
   ├─ 冻结额度的超时释放、每日对账
   ├─ 支付状态补偿查询、订阅续期与到期
   ├─ 临时对象清理、数据保留清理
   └─ 云空间：画布更新压缩、每日快照、容量统计、到期只读与删除、孤立媒体回收

PostgreSQL（托管，主库 + 时间点恢复；后续增加只读副本）
Redis（限流、网关并发准入、短期缓存、分布式锁）
对象存储（S3 兼容：网关临时桶、发布桶、**云空间桶**）
可观测性：pino 结构化日志 → 日志服务；OpenTelemetry 指标与链路追踪 → 监控与告警
```

| 服务 | 职责 | 扩展方式 | 来源 |
|---|---|---|---|
| `cloud/api` | 认证、账号、设备、权益、计费查询、支付、目录、更新策略、运营 API | 无状态，水平扩展 | 裁剪自 mina `apps/api` |
| `cloud/gateway` | LLM 代理、媒体任务、额度冻结与结算、渠道池 | 无状态，水平扩展；并发准入由 Redis 控制 | 新建，复用 mina ai-routing 与 `@hua/provider-callers` |
| `cloud/space` | 云空间：增量推送与拉取、媒体预签名、恢复、容量校验 | 无状态，水平扩展；媒体字节不经过服务，客户端直传对象存储 | 新建；画布存储复用 mina 的 Yjs 追加日志与压缩 |
| `cloud/worker` | 定时与后台任务 | 多实例，通过数据库租约避免重复执行 | mina 的 BackgroundTaskScheduler（Croner） |
| `cloud/admin` | 运营后台前端 | 静态部署 | 裁剪自 mina web 中的 admin 部分 |

api、gateway、space 分开部署：网关的流量模式（长连接 SSE、大文件中转、厂商故障）与普通 API 完全不同，分开之后可以独立扩容，故障也互不影响。两者共用同一个数据库和同一套代码包。

## 2. 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 运行时 | Bun 1.4 | 与 mina 一致；以单文件可执行程序或容器部署（mina 已有 `docs/deployment/binary.md`） |
| Web 框架 | Hono 4 + `@hono/standard-validator` | 请求与响应用 zod 定义，并据此生成 OpenAPI |
| 数据库 | PostgreSQL 16+（托管） | 单库多 schema（见 §3） |
| ORM 与迁移 | drizzle-orm + drizzle-kit | 迁移只能前进；沿用 mina 的升级脚本方式（可重复执行、单事务） |
| 缓存与限流 | Redis 7（托管） | 限流、准入、锁、短期缓存；**不存放任何必须持久的数据** |
| 对象存储 | S3 兼容 | 临时桶设置生命周期规则自动过期 |
| 定时任务 | Croner（worker 进程内） | |
| 日志 | pino | 结构化 JSON；禁止记录密钥、提示词正文、手机号明文 |
| 密钥管理 | 平台密钥使用信封加密（keyring，支持轮换；沿用 mina 的 `SECRET_ENCRYPTION_KEYS`） | 后续可以接入云厂商的 KMS |
| 短信、支付 | 沿用 mina 已接入的短信服务与支付宝 | |
| 测试 | `bun test`（服务）、vitest（共享包）、临时 PostgreSQL 集成测试 | |

## 3. 数据库设计

单个 PostgreSQL 数据库，按领域分 schema。**各 schema 的表只能由所属模块读写**；跨领域的数据通过服务接口获取，不跨 schema join（报表除外，报表走只读副本）。

### 3.1 `identity`：身份与设备

| 表 | 关键字段 | 来源 |
|---|---|---|
| `users` | id, phone_hash, phone_encrypted, display_name, avatar_ref, status, created_at | mina `users` |
| `accounts` | id, owner_user_id, kind(personal / team), created_at | mina `accounts` |
| `user_password_credentials` | user_id, password_hash(argon2id), failed_count, locked_until | mina |
| `sms_challenges` | id, phone_hash, code_hash, purpose, attempts, expires_at | mina |
| `devices` **新增** | id, user_id, platform, arch, client_version, name, first_seen_at, last_seen_at, revoked_at | |
| `auth_sessions` | id, user_id, device_id, refresh_token_hash, rotated_from, expires_at, revoked_at | mina `sessions`，改为 refresh token 轮换 |
| `device_authorizations` **新增** | id, device_code_hash, user_code, pkce_challenge, status, user_id, expires_at | 浏览器授权登录 |
| `auth_events`、`auth_rate_limits`、`registration_ip_blocks` | 风控与审计 | mina `security` |

### 3.2 `growth`：订阅与权益

| 表 | 关键字段 | 来源 |
|---|---|---|
| `membership_plans`、`membership_tiers` | 计划、档位、价格、**features_json**、**monthly_credits** | mina |
| `membership_periods` | account_id, tier_id, starts_at, ends_at, source(order / trial / grant / voucher) | mina |
| `membership_orders` | 订单 | mina |
| `membership_grant_batches`、`…_items` | 批量赠送 | mina |
| `voucher_batches`、`voucher_codes`、`voucher_redemptions` | 兑换码 | mina |
| `invite_codes` | 邀请 | mina |
| `membership_tiers.features_json` 中的云空间额度 | 例如 `{"space_quota_bytes": 21474836480}`；改档位配置无需发版 | |
| `addon_products` **新增** | id, kind(storage_pack), bytes, period_days, price, status | 单独售卖的容量包（以后其他增值项也用这张表） |
| `account_addons` **新增** | id, account_id, product_id, bytes, starts_at, ends_at, source(order / grant / voucher), order_id | 用户持有的容量包；订单走 `membership_orders` 同一套支付流程 |
| `entitlement_signing_keys` **新增** | kid, public_key, private_key_encrypted, active_from, retired_at | 权益 JWT 签名密钥（支持轮换） |
| `entitlement_states` **新增** | account_id, version, period_id, space_quota_bytes, next_change_at | 最近一次已通知的权益，用于容量变化事件的版本号和到期重算 |

### 3.3 `billing`：额度与流水

| 表 | 关键字段 | 来源 |
|---|---|---|
| `credit_balances` | account_id, balance, version（乐观锁） | mina `accounts` 中的余额字段，拆为单独的表 |
| `billing_holds` | id, account_id, gateway_task_id / llm_call_id, amount, status(held / settled / released), expires_at | mina |
| `billing_transactions` | 不可变流水：id, account_id, type, amount, balance_after, task_kind, provider, model, metric, ref_id, created_at | mina（按维度拆列） |
| `billing_top_ups` | 充值 | mina |
| `pricing_rules` | model_key, metric, tier, unit_price, effective_from | mina |
| `account_quota_usage` | 按月的额度用量 | mina |

### 3.4 `payments`：支付

| 表 | 关键字段 | 来源 |
|---|---|---|
| `payment_methods` | 支付渠道配置（密钥加密保存） | mina |
| `payments` | id, subject(`membership_order:<id>` 等), amount, status, lease, provider_trade_no | mina |
| `payment_events` | 追加日志（回调、查询结果） | mina |

### 3.5 `gateway`：AI 网关

| 表 | 关键字段 | 来源 |
|---|---|---|
| `platform_ai_channels` | 平台连接（密钥加密保存）、upstream、format、weight、enabled | mina |
| `platform_ai_model_routes` | 模型 → 连接的分流比例 | mina |
| `ai_model_capabilities`、`ai_route_protocol_stats`、`model_provider_leases` | 能力、协议统计、厂商并发租约 | mina |
| `gateway_tasks` **新增** | id, account_id, device_id, client_task_id（幂等键，与 account_id 组成唯一约束）, model_key, params_hash, prompt_len, channel_id, provider_task_id, status, hold_id, output_object_keys, error_code, created_at, settled_at | 媒体任务；**不保存提示词正文** |
| `gateway_llm_calls` **新增** | id, account_id, device_id, model_key, channel_id, input_tokens, output_tokens, cached_tokens, latency_ms, status, hold_id, created_at | LLM 调用计量；**不保存消息正文** |
| `gateway_temp_objects` **新增** | object_key, purpose(input / output), task_id, expires_at, deleted_at | 临时对象的清理依据（对象存储的生命周期规则作为兜底） |

### 3.6 `catalog`：平台内容

| 表 | 关键字段 |
|---|---|
| `catalog_releases` | version（单调递增）、kind(models / pricing / prompts / templates)、manifest_json、signature、object_key、published_at |
| `prompt_pack_versions` | pack_key, version, tier(basic / advanced), content_encrypted（高级包不下发）, published_at |
| `client_releases` | version, platform, arch, channel(stable / beta), mandatory, min_supported, notes, artifact_keys, published_at |

### 3.7 `ops`：运营与系统

`platform_settings`、`system_settings`、`admin_audit_events`（运营操作审计）、`feedback_reports`（用户反馈，含用户同意附带的日志）、`telemetry_daily`（遥测的日聚合；原始事件进入日志服务，不入库）。

### 3.8 `space`：云空间

只有订阅了云空间的账号才有数据。结构化数据与画布更新存 PostgreSQL，媒体与会话存对象存储。

| 表 | 关键字段 | 说明 |
|---|---|---|
| `spaces` | account_id（唯一）, quota_bytes, used_bytes, status(active / read_only / pending_delete / deleted), read_only_until, delete_at | 每个账号一个 |
| `space_devices` | space_id, device_id, last_push_at, last_pull_cursor | 每台电脑的推送与拉取进度 |
| `space_projects` | space_id, project_id, title, cover_media_sha256, size_bytes, updated_at, deleted_at | 恢复页的项目列表 |
| `space_entities` | space_id, entity_type, entity_id, project_id, rev, payload(jsonb), updated_at, deleted_at, origin_device_id, server_seq | 结构化数据的最新版本；`server_seq` 是全局递增的拉取游标 |
| `space_entity_history` | 同上 + recorded_at | 文档类实体的历史版本（保留 30 天或按档位） |
| `space_canvas_updates` | space_id, canvas_id, seq, update(bytea), device_id, created_at | 画布 Yjs 增量更新，追加写入 |
| `space_canvas_snapshots` | space_id, canvas_id, state(bytea), state_vector(bytea), last_seq, kind(compacted / daily), created_at | 压缩快照与每日快照（用于恢复到较早状态） |
| `space_media_objects` | space_id, sha256, size, mime, object_key, status(pending / uploaded), ref_count, unreferenced_since | 账号内按 sha256 去重；只计入 `uploaded` |
| `space_session_segments` | space_id, session_id, project_id, seq, object_key, size | Agent 会话按片段（压缩的 JSONL）存对象存储 |

对象存储路径：`space/<space_id>/media/<sha256>`、`space/<space_id>/sessions/<session_id>/<seq>.jsonl.gz`。**只在同一账号内去重，不跨账号去重**（避免他人通过「秒传」探测某个文件是否存在于平台上）。

### 3.9 数据库规范

- 主键使用 UUIDv7；金额使用整数（最小额度单位），不用浮点数；
- 敏感字段：手机号同时保存哈希（用于查询）和密文（用于展示与发送短信）；密钥类字段使用信封加密；
- 状态迁移使用条件更新；额度变动在账户锁事务中完成；
- 云空间的数据按账号隔离：所有查询都带 `space_id` 条件，对象 key 带空间前缀；
- 保留策略由 worker 执行：`auth_events` 12 个月，`gateway_*` 18 个月，`payment_events` 按财务要求长期保留，临时对象见 [09 §6](09-data-placement.md)；
- 备份：开启托管数据库的时间点恢复（至少 7 天）+ 每日快照（保留 30 天）；每季度做一次恢复演练。

## 4. 关键流程

### 4.1 桌面端登录（浏览器授权 + PKCE）

```text
桌面端：POST /v1/auth/device { pkce_challenge } → { device_code, user_code, verify_url }
桌面端：用系统浏览器打开 verify_url?user_code=…
用户：在网页上用短信或密码登录 → 确认授权该设备
网页：跳转 hua://auth/callback?code=…
桌面端：POST /v1/auth/token { code, pkce_verifier, device_info } → { access_token(1h), refresh_token(90d) }
桌面端：refresh_token 存入钥匙串；之后用 POST /v1/auth/refresh 轮换（旧 token 立即失效）
```

### 4.2 权益

`GET /v1/entitlements` → 返回 ed25519 签名的 JWT：`{ sub, account_id, plan, features[], quotas{…, space_quota_bytes}, iat, exp(24h), grace_until(+7d), kid }`。`space_quota_bytes` = 会员档位附带容量 + 有效容量包之和；会员或容量包变化时重新计算并写入 `spaces.quota_bytes`。客户端只用它展示，**上传时由 space 服务按 `spaces.quota_bytes` 校验**。客户端内置公钥（支持多个 `kid`，用于轮换），离线校验。

### 4.3 云端媒体任务

```text
桌面端 POST /v1/media/tasks { client_task_id, model, params, inputs[] }（大文件先通过预签名 URL 上传到临时桶）
  gateway：鉴权 → 按 (account_id, client_task_id) 幂等 → 估价 → 冻结额度（billing_holds）
         → 渠道池选择连接 → 调用厂商 → gateway_tasks(running)
worker：轮询厂商 → 完成 → 把结果转存到临时桶 → 按实际用量结算（或者在失败时释放冻结）
桌面端 GET /v1/media/tasks/:id → succeeded + 短期下载链接 → 下载到本地 mediaStore
```

结算由 worker 完成，**不依赖客户端在线**：用户关掉应用，扣费依然准确，结果在临时桶中保留 72 小时，等客户端回来取。

### 4.4 云端 LLM 调用

`POST /v1/chat/completions`（OpenAI 兼容，SSE 流式）：鉴权 → 并发准入（Redis）→ 按 `max_tokens` 预估并冻结额度 → 转发给厂商（渠道池，失败时切换）→ 流结束后按实际 token 结算 → 写入 `gateway_llm_calls`。消息正文只在内存中转发，不落盘。

### 4.5 平台内容下发

发布：运营在后台发布新版本 → 校验制品并上传到发布桶 → 分配发布号、生成 manifest 并签名 → 写入 `catalog_releases`，提交后客户端可见。
客户端：启动时和每 6 小时请求一次 `GET /v1/catalog/latest?kinds=…&since=<version>` → 获取到新版本时从 CDN 下载 → 校验签名 → 替换本地缓存。


### 4.6 云空间：备份

```text
本地：写入需要备份的表 → 同一事务写 cloud_outbox
本地：备份引擎（Host 内后台任务）批量读取 outbox
  ├─ 结构化数据：POST /v1/space/entities:push  { device_id, items[{type,id,rev,payload,deleted_at}] }
  │     服务端：按 (entity, rev) 幂等写入；rev 更旧的被忽略并返回当前版本
  ├─ 画布：POST /v1/space/canvases/:id/updates  { from_seq, updates[] }（Yjs 二进制，批量）
  ├─ 媒体：POST /v1/space/media:prepare { sha256[], sizes[] }
  │     服务端：已存在的直接返回；超出容量的拒绝；其余返回预签名的分片上传 URL
  │     本地：直传对象存储（断点续传）→ POST /v1/space/media:commit
  └─ 会话：按片段上传到预签名 URL
本地：服务端确认后删除 outbox 记录；失败指数退避；断网时积压，恢复后补传
```

- 上传在后台进行，限速，不影响生成任务的下载；用户可以暂停备份。
- 推送顺序：结构化数据与画布优先，媒体其次，会话最后——保证作品结构最先安全。

### 4.7 云空间：恢复

```text
新安装 → 登录 → GET /v1/space/projects → 用户选择要恢复的项目
  → GET /v1/space/entities:pull?project_id&cursor=…（分页）→ 写入本地 hua.db
  → GET /v1/space/canvases/:id/state（最新快照 + 之后的更新）→ 写入本地 canvas 表
  → 媒体：打开项目时按需 GET /v1/space/media/:sha256（预签名下载）；或选择「全部下载」
  → 会话：按需下载片段
```

同一账号在第二台电脑上恢复后，两台电脑都持续推送；另一台通过 `entities:pull` 的游标拉取变化。冲突规则：画布由 Yjs 合并；结构化实体按 `rev` 与 `updated_at`「后写者胜」；文档类实体不合并，冲突时保留两个版本，由用户选择。

### 4.8 云空间：压缩、快照与回收（worker）

- 画布更新超过 N 条时合并为快照；每天保留一个每日快照（按档位保留天数）；
- 每小时统计 `used_bytes`；
- 孤立媒体（`ref_count = 0`）30 天后删除对象并释放容量；
- 到期：status → read_only（90 天）→ pending_delete（通知）→ 删除对象与表数据。

## 5. API 约定

- REST + JSON，路径带版本前缀 `/v1`；用 zod 定义请求与响应，由此生成 OpenAPI，放在 `cloud/openapi/`；桌面端的客户端代码由 OpenAPI 生成（或直接复用 zod schema）。
- 认证：`Authorization: Bearer <access_token>`；每个请求都携带客户端信息头（平台、版本、设备 id）。
- 幂等：所有会花钱或会产生订单的 POST 都必须带 `Idempotency-Key`。
- 错误：`{ code: 'HUA_<DOMAIN>_<REASON>', message, retryable, details? }`，与桌面端的错误码规范一致。
- 限流：按账号、按设备、按 IP 三个维度；返回 `429` + `Retry-After`。

## 6. 安全

| 项 | 措施 |
|---|---|
| 平台密钥 | 信封加密存储；只在 gateway 进程内存中解密；永不出现在日志与响应中 |
| 账号安全 | 登录失败锁定、短信频率限制、图形验证码（沿用 mina `security`） |
| 传输 | 全站 HTTPS；HSTS |
| 后台 | 只允许内网或 VPN 访问；操作写入审计；角色权限 |
| 滥用 | 网关的并发与速率限制；异常用量告警；额度不足时直接拒绝 |
| 依赖与镜像 | 依赖扫描、镜像签名；最小权限的数据库账号（每个服务一个） |

## 7. 环境与发布

| 环境 | 用途 | 数据 |
|---|---|---|
| dev | 开发联调（可以本地 docker compose 启动 PG、Redis、MinIO） | 测试数据 |
| staging | 发布前验证；夜间桌面构建默认连接 staging | 脱敏数据 |
| prod | 生产 | 真实数据 |

- CI：按路径触发（`cloud/**` 变化时才运行云端流水线）；构建容器镜像 → 部署到 staging → 冒烟测试 → 人工批准后部署到 prod。
- 数据库迁移在部署前单独执行，并且必须向后兼容上一个版本的代码（先加字段，再改代码，最后删字段）。

## 8. 部署与容量（初始规模）

| 资源 | 初始规格（预估，支撑约 1 万活跃用户） |
|---|---|
| api | 2 个实例（2 核 4G） |
| gateway | 2 个实例（2 核 4G），按并发连接数扩容 |
| space | 2 个实例（2 核 4G）；媒体不经过服务 |
| worker | 1–2 个实例 |
| PostgreSQL | 托管，4 核 16G，开启时间点恢复 |
| Redis | 托管，2G |
| 对象存储 + CDN | 按量 |

**待定（需要你决策）**：云厂商与地域。用户与支付（支付宝、短信）都在国内的话，建议使用国内云厂商的国内地域；需要完成 ICP 备案，并确认生成式 AI 服务的备案与内容安全要求（见 [09 §6](09-data-placement.md)）。

**云空间的成本**：主要是对象存储容量与**下行流量**（恢复时下载媒体）。定价时按云厂商报价核算单 GB 月成本与单次全量恢复的流量成本；容量包价格至少覆盖「存储成本 + 每年一次全量恢复的流量成本」。媒体上传与下载走预签名直连对象存储，服务本身几乎不消耗带宽。

## 9. 从 mina 后端裁剪

| 保留并移植 | 删除 |
|---|---|
| accounts、security、growth、payments、billing、pricing、ai-routing、ai-upstreams、ai-credentials（只保留平台渠道部分）、system-settings、admin（裁剪）、调度器 | chat、agent、agent-kernel、workflows、tasks 的执行部分（改为 gateway）、media（改为临时桶）、story-assets、series、screenwriting、free-chat、collaboration、community、market、knowledge、product-help、user-activity、workspace-promotions |

mina 的 187 张表中，云端保留约 40 张（市场、协作相关的表不要；mina 的创作内容表不迁移，云空间使用新的通用 `space` schema），另外新增约 20 张（云空间约 9 张，设备、设备授权、权益签名密钥、网关任务与调用、临时对象、目录与版本、反馈）。
