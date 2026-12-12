# B8 · 云端服务

## 1. 定位与能力要求

> 技术架构与数据库设计的权威文档是 [10 云端技术架构](../10-cloud-architecture.md)，数据边界见 [09 数据归属](../09-data-placement.md)；本文负责工程块的范围、交付与验收。

**定位**：Hua 唯一的服务端。负责「人是谁、付了多少钱、能用什么」，以及「替不想配置密钥的用户调用 AI」。同时下发模型目录、提示词包和更新策略。创作数据以本地为准；订阅了云空间的用户，其创作数据会备份到云端（M6，ADR-0012）。不做分享与协作。

**能力要求**：后端服务（Bun + Hono + PostgreSQL + Drizzle，与 mina 后端相同）、认证与安全、支付与计费、高并发代理网关、运维与监控。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| 账号与认证（短信、密码、设备登录） | 本地数据（B2） |
| 订阅、会员、试用、邀请；容量包等增值项；权益签发 | 客户端的权益判断逻辑（本块的桌面端插件负责缓存与查询，功能开关由各块读取） |
| 支付（支付宝等）、额度、冻结与结算、流水 | |
| 云端 AI 网关：OpenAI 兼容的 LLM 代理 + 统一的媒体任务 API；平台渠道池 | 客户端调用网关的 adapter（B3 按本块的 API 规范实现） |
| 模型目录、价格、提示词包的下发（带版本与签名） | 提示词的内容（B7） |
| 更新策略 API 与发布清单 | 安装包的构建与签名（B1） |
| 运营后台（用户、订单、渠道、目录、提示词包） | |
| 遥测接收（用户同意后） | |
| 桌面端插件：`@hua/account`、`@hua/entitlement` | |

## 3. 交付物

| 交付物 | 位置 | 里程碑 |
|---|---|---|
| OpenAPI 规范（auth、entitlement、gateway、catalog、update-policy） | `cloud/openapi/` | M2 中期（先于实现） |
| 云端服务 | fork 仓库的 `cloud/` 目录（从 mina 后端裁剪；pnpm 管理依赖，运行时为 Bun，独立部署；ADR-0010） | M4 |
| AI 网关 | 同一个仓库中独立部署的服务 | M4 |
| 运营后台 | 从 mina admin 裁剪 | M4 |
| `@hua/account` | 登录、资料、token 管理（桌面端 Host 插件） | M4 |
| `@hua/entitlement` | 权益缓存与查询：`ctx.entitlements.has(feature)`、`quota(kind)` | M4 |
| 会员与增值项模型 | 会员档位的 features（含云空间容量）、`addon_products`、`account_addons`；容量包可以在 M4 先建模型，M6 开售 | M4 |
| 云空间服务端 `cloud/space` | 见 §5.6 | M6 |
| 账号与订阅页面 | 由 B5 实现，B8 提供 Remote API | M4 |

## 4. 架构

```text
桌面端 ──HTTPS──▶ API 服务（Hono）
                    ├─ auth：短信 / 密码登录；设备登录（浏览器授权 → hua:// 回调）；access + refresh token
                    ├─ entitlement：plans、订阅状态 → 签发权益 JWT（ed25519，短有效期）
                    ├─ billing：额度余额、冻结、结算、流水（不可变）
                    ├─ payments：支付渠道（支付宝当面付等）、支付事件日志
                    ├─ catalog：模型目录、价格、提示词包（版本化、签名）
                    └─ client：更新策略、发布清单、遥测接收
桌面端 ──HTTPS──▶ AI 网关
                    ├─ /v1/chat/completions（OpenAI 兼容，流式）
                    ├─ /v1/media/tasks（提交、查询、取消）
                    ├─ 鉴权 → 权益与额度检查 → 冻结额度 → 渠道池选连接 → 调用厂商 → 结算
                    └─ 平台密钥只存在于这里
PostgreSQL · 对象存储（网关临时桶、发布桶、云空间桶）· 监控与告警
```

## 5. 关键设计

### 5.1 认证

- 桌面端登录：在系统浏览器中打开授权页（短信或密码），授权后通过 `hua://auth/callback` 回到应用（类似 OAuth 设备流 + PKCE）；客户端不内嵌密码输入框。
- access token 短期有效（例如 1 小时），refresh token 长期有效，保存在系统钥匙串中（B1 的 `ctx.credentials`）；refresh token 可以轮换、可以吊销，支持「登出所有设备」。
- 风控沿用 mina 的 `security` 模块：登录失败锁定、注册频率限制、可信代理头解析。

### 5.2 权益

- 权益 JWT 的内容：`sub`、`plan`、`features[]`、`quotas`（每月额度快照）、`exp`（例如 24 小时）、`grace_until`（离线宽限期，例如 7 天）；使用 ed25519 签名，客户端内置公钥，可以离线校验。
- 客户端只把权益用于**体验上的开关**（显示哪些功能、哪些 preset 可用）；**真正有价值的东西都在服务端校验**：云端额度、云端执行的高级链、云空间容量（会员附带 + 容量包，上传时由 space 服务校验）。
- 计划与功能的对应关系在服务端配置，修改后无需发版。

### 5.3 计费（移植 mina）

- 额度余额、不可变流水；云端 AI 调用的流程：**估价 → 冻结（hold）→ 调用 → 按实际用量结算（settle）或释放**。冻结与流水在一个账户锁事务中写入。
- **幂等**：桌面端为每个任务传入幂等键（B3 的任务 id），网关据此避免重复扣费；重复提交返回同一个任务。
- 流水中按任务类型、模型、来源等维度拆列存储，方便对账与统计（mina 的做法）。

### 5.4 AI 网关

- **LLM**：OpenAI 兼容接口（流式），桌面端的 `@hua/llm-cloud` adapter 直接对接；网关按模型路由到平台渠道池。
- **媒体任务**：`POST /v1/media/tasks`（模型、参数、输入媒体）→ 返回网关任务 id；`GET /v1/media/tasks/:id` 查询状态；`DELETE` 取消。输入媒体使用预签名上传（大文件）或内联（小图片）；输出提供短期有效的下载地址，桌面端拿到后立即下载（B3 的规则）。
- **渠道池**：移植 mina 的 ai-routing（同一模型的多个平台连接、权重分流、故障切换、熔断）。
- **限流**：按账号、按模型的并发与速率上限；异常用量告警。

### 5.5 下发

- 模型目录与价格：版本号单调递增；客户端启动时和定时检查，增量获取；带签名，防止篡改。
- 提示词包：同样版本化、签名；高级提示词如果决定留在云端（D5），就不下发，只在云端执行。
- 更新策略：`GET /v1/client/update-policy?platform&arch&version&channel` → 是否有更新、是否强制、发布说明（替换 harness 写死的 DeepSeek 端点）。

### 5.6 云空间服务端（M6）

`cloud/space`：实体推送与拉取（按 rev 幂等、server_seq 游标）、画布 Yjs 更新追加与压缩、媒体预签名分片上传（账号内按 sha256 去重、容量校验）、会话片段、恢复接口、到期只读与删除。设计见 [10 §3.8、§4.6–4.8](../10-cloud-architecture.md)。客户端备份引擎由 B2 负责。

## 6. 对外接口

| 提供 | 消费方 |
|---|---|
| OpenAPI 规范（M2 中期冻结） | B3（云端 adapter）、B1（更新策略）、B5（账号页） |
| `ctx.huaAccount`、`ctx.entitlements`（桌面端插件） | 全部（功能开关）、B5 |
| 云端执行高级链的接口 | B7 |

| 依赖 | 来自 |
|---|---|
| `ctx.credentials`（保存 refresh token） | B1 |
| 商业模型（D5）：计划、价格、功能 | 产品负责人 |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `apps/api/src/modules/accounts`、`security` | 2,448 + 623 | 账号、会话、风控：移植；增加设备登录 |
| `apps/api/src/modules/growth` | 3,492 | 会员、权益、试用、邀请：移植；增加权益 JWT |
| `apps/api/src/modules/payments` | 1,853 | 支付内核与支付宝：移植 |
| `apps/api/src/modules/billing`、`pricing` | 1,797 + 545 | 额度、冻结、结算、流水、价格：移植 |
| `apps/api/src/modules/ai-routing`、`ai-upstreams`、`tasks/api-formats` | 2,324 + 141 + 2,744 | 网关的渠道池与厂商调用：移植（与 B3 共享 caller 代码，可以抽成共享包） |
| `apps/api/src/modules/admin`、`system-settings` | — | 运营后台：按需裁剪 |
| `docs/sms-authentication.md`、`design/payments`、`membership-and-referral`、`account-center-design.md` | — | 设计依据 |

**代码共享**（ADR-0010）：`@hua/contracts`、`@hua/ids`、`@hua/provider-callers`（厂商 caller，桌面端 BYOK 与网关共用）通过 workspace 直接引用；**这些共享包禁止使用 Node 或 Bun 专有 API**，网络与文件能力通过参数注入。`provider-callers` 由 B3 维护，B8 引用。

## 8. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0–M1 | 熟悉 mina 后端；确定裁剪清单 |
| M2 | OpenAPI 规范冻结；账号与认证；权益签发；桌面端 `account` 与 `entitlement` 插件 |
| M3 | 计费；支付；AI 网关（LLM + 媒体）；目录与提示词下发；更新策略 |
| M4 | 运营后台；监控与告警；压测；上线 |

## 9. 验收标准

- 平台密钥永远不会出现在客户端（有审计）；
- 同一幂等键重复提交，只扣一次费（有测试）；冻结与结算在任何失败路径下都能对平（每日对账任务）；
- 权益 JWT 离线校验通过；过期加宽限期之后，云端功能正确降级；
- 网关在目标并发下 p99 增加的延迟 < 100ms（不含厂商耗时）；
- 支付回调幂等，重复回调不会重复入账。

## 10. 风险

| 风险 | 应对 |
|---|---|
| 商业模型未定（D5） | 计划与功能做成服务端配置，先实现机制 |
| 网关成为单点 | 无状态部署，多实例；厂商故障时切换渠道 |
| 支付合规 | 沿用 mina 已经上线验证过的支付流程 |
