# 短信登录、注册与接口防护

实现日期：2026-09-10。使用阿里云官方 TypeScript SDK：`@alicloud/dysmsapi20170525` 4.6.0、`@alicloud/captcha20230305` 1.1.4。项目继续使用 Bun、Hono 与 PostgreSQL；限流和验证码状态由数据库共享，无需新增 Redis。

## 启用与登录策略

先升级现有数据库，再启用短信入口。升级保留已有账号、密码、会话和项目数据，新增手机号唯一索引与验证码、限流表，并允许手机号账号没有邮箱。

```bash
bun install
bun run --cwd apps/api db:upgrade:sms-auth
bun run --cwd apps/api db:upgrade:auth-control
```

升级命令可重复执行。新建数据库也可沿用现有 `db:push` 流程。容器镜像中包含升级脚本，部署时在 API 启动前执行；应用不会在启动时擅自升级数据库。

服务端环境变量的默认策略保留原有密码登录和注册。`.env.example` 只包含空凭据和默认值；实际凭据存入被 Git 忽略的 `.env` 或部署环境。

| 配置 | 默认 | 作用 |
| --- | --- | --- |
| `MINA_REGISTRATION_ENABLED` | `true` | 全部公开注册的总开关，关闭后已有账号仍可登录 |
| `MINA_AUTH_PASSWORD_LOGIN_ENABLED` | `true` | 用户名/邮箱密码登录 |
| `MINA_AUTH_SMS_LOGIN_ENABLED` | `false` | 手机号验证码登录 |
| `MINA_AUTH_PASSWORD_REGISTRATION_ENABLED` | `true` | 用户名、邮箱、密码注册 |
| `MINA_AUTH_SMS_REGISTRATION_ENABLED` | `false` | 手机号验证码注册，不要求邮箱或密码 |

例如，允许两种登录，但注册必须验证手机号：

```dotenv
MINA_REGISTRATION_ENABLED=true
MINA_AUTH_PASSWORD_LOGIN_ENABLED=true
MINA_AUTH_SMS_LOGIN_ENABLED=true
MINA_AUTH_PASSWORD_REGISTRATION_ENABLED=false
MINA_AUTH_SMS_REGISTRATION_ENABLED=true
```

只允许短信登录及注册时，再将 `MINA_AUTH_PASSWORD_LOGIN_ENABLED=false`。至少保留一种登录方式；某种注册方式要求对应登录方式开启，配置不一致会在启动时失败。环境变量修改后重启 API；后台尚未保存策略时使用环境默认值。后台保存后以数据库策略为准，修改立即生效，无需重启。前端读取 `/api/auth/config` 自动显示允许的入口，直接调用被关闭的接口也会被拒绝。

旧账号先在账号资料页绑定手机号，需要原密码、有效登录会话和短信验证码。绑定保留原账号 ID 与数据；不会根据用户填写的邮箱或用户名合并账号。此入口只支持首次绑定，不支持绕过旧手机号验证进行换绑。关闭密码登录前，应先完成现有用户和管理员的绑定。

个人资料（`/account/profile`）和设置（`/account/settings`）均提供“手机号登录”卡片。未绑定时点击“绑定手机号”，验证原密码与手机短信；获取验证码沿用已配置的人机验证。弹窗支持密码显隐、发送倒计时和验证码过期提示，修改手机号会清除旧验证状态，关闭后清除密码且保留重发冷却。绑定成功后同步会话与个人资料缓存，展示脱敏手机号和已绑定状态；之后使用短信登录仍进入同一账号。短信登录关闭或配置读取失败时，入口显示相应状态，不能发起绑定。

## 阿里云配置

```dotenv
ALIYUN_SMS_ACCESS_KEY_ID=
ALIYUN_SMS_ACCESS_KEY_SECRET=
ALIYUN_SMS_SIGN_NAME=
ALIYUN_SMS_TEMPLATE_CODE=
MINA_SMS_CODE_SECRET=
```

使用已审核的签名与验证码模板，模板变量名为 `code`。`MINA_SMS_CODE_SECRET` 是独立的验证码 HMAC 密钥，至少 32 个字符，可用 `openssl rand -hex 32` 生成；所有 API 实例必须使用同一个值。更换此值会使尚未使用的短信验证码和 ALTCHA 挑战失效。云凭据和验证码密钥不会通过公开配置接口返回，也不打入前端包。

当前只支持中国大陆手机号，接受 `138…`、`86138…`、`+86138…`，统一为 `+86` 格式保存、查询和限流。登录不会自动注册；完成手机号验证后，未注册用户会收到引导注册的提示。发送接口对账号是否存在使用相同协议，以免成为手机号账号探测接口。

短信发送使用 HTTPS、5 秒连接超时、10 秒读取超时，不自动重试。只有供应商明确返回 `OK` 后验证码才可用；超时或业务失败不会返回供应商原始异常、签名请求或验证码。发送失败时保留限流额度，因为超时的请求可能已经发送并计费。

遇到 `503 / SMS_SEND_FAILED`，查看 API 日志中的 `event=sms_send_failed`：`stage=provider_send` 表示供应商调用失败，`activate_challenge` 表示发送后的验证码落库失败，`delete_challenge` 表示失败后的记录清理异常。日志只记录阶段、挑战编号以及可用的 `errorCode`、`providerRequestId` 和 HTTP 状态，不记录供应商原始错误消息、手机号、验证码或密钥。阿里云的 `SignatureNotFound`（查询签名）或 `isv.SMS_SIGNATURE_ILLEGAL`（发送）应先检查签名是否属于当前云账号、是否审核通过、名称是否有多余引号或空格。

## 默认防护

认证限流在开发和生产环境均执行。限额可在管理员后台调整，环境变量作为初始默认值。

| 维度 | 默认限制 |
| --- | --- |
| 验证码 | 安全随机生成 6 位数字、300 秒有效、最多 5 次错误尝试、成功即删除 |
| 同一手机号 | 60 秒重发间隔、每小时 5 次、每 24 小时 10 次 |
| 同一 IP 短信发送 | 每小时 20 次、每 24 小时 100 次 |
| 所有手机号合计 | 每 24 小时最多 1000 次 |
| 短信发送请求入口 | 每 IP 每 10 分钟 20 次，先于人机验证请求执行 |
| 验证码校验 | 每 IP 每 10 分钟 30 次、每手机号每 10 分钟 15 次 |
| 所有认证 POST 请求 | 每 IP 每分钟 120 次，在 JSON 校验前执行 |
| 密码尝试 | 每 IP 每 15 分钟 50 次、每标识符每 15 分钟 10 次，继续保留原有密码锁定机制 |
| 注册 IP 限制 | 最近 60 分钟最多 3 次进入注册检查的尝试，第 4 次触发 24 小时注册封禁 |
| 密码错误锁定 | 15 分钟内连续 3 次错误后锁定 15 分钟 |

手机号冷却和发送额度由登录、注册、绑定共同使用。验证码分别绑定用途；绑定手机号还绑定当前用户，不能跨用途或跨账号复用。重新发送会替换相同用途的旧验证码。数据库只保存验证码的 HMAC，不保存明文验证码；验证码正确校验、扣减尝试次数和消费操作在数据库事务与行锁中执行。计数器使用原子 upsert，多实例和并发请求不能突破同一计数器。

短信及认证请求计数器的额度窗口从该维度首次请求计时，过期后重新开始，不是按自然日零点刷新。较早维度已经消耗的额度不会因较晚维度拒绝而退回，这是保守的防刷策略。过期状态在发送流程中定期清理；即使清理尚未执行，过期校验仍然有效。这些计数器限流返回 HTTP 429、`Retry-After` 响应头和 `error.params.retryAfterSeconds`；前端显示重发倒计时。

注册 IP 限制沿用安全模块，根据 `auth_events` 中最近 60 分钟的 `register_attempt` 统计，并在 `registration_ip_blocks` 中保存封禁到期时间；返回 429 和 `blockedUntil`。短信注册先验证手机号验证码，再进入这项检查。密码错误锁定使用独立凭据状态，返回 423。已有额度和注册封禁会持续到各自过期时间。

可通过 `.env.example` 中的 `MINA_SMS_*_LIMIT`、`MINA_SMS_CODE_*`、`MINA_SMS_RESEND_SECONDS` 调整发送阈值、有效期与错误次数。短信登录是独立的登录方式，不等同于密码加短信的双因素认证。

## IP 与反向代理

默认 `MINA_TRUST_PROXY_HEADERS=false`，读取 Bun 连接的真实对端 IP，忽略请求中的伪造代理头。无法取得 IP 时使用共享的未知来源额度，不跳过限流。IPv6 地址会规范化，IPv4 映射的 IPv6 地址归一为 IPv4。

在可信代理后部署时，设置 `MINA_TRUST_PROXY_HEADERS=true` 和正确的 `MINA_TRUSTED_PROXY_HOPS`。必须限制 API 只能从该代理访问，并让代理移除或覆盖外部传入的来源头。单个 Nginx 代理使用 `1`；CDN 加 Nginx 通常为 `2`，以实际拓扑及 XFF 写法为准。

XFF 不包含直接连接的代理自身地址：`伪造前缀, 真实客户端` 在一层代理配置下选择最右项。XFF 存在时优先于 `CF-Connecting-IP` 和 `X-Real-IP`，过短或非法链回退到对端 IP。这修正了此前多减一跳的算法；升级时核对原有代理层数配置。

## 管理员后台与解封

入口：**管理后台 → 短信与认证**（`/admin/auth`）。支持查看全站当前窗口用量、上限与恢复时间，调整登录/注册开关、短信有效期与各发送额度、注册 IP 阈值、密码错误锁定，以及安全验证方式。最低重发间隔为 60 秒，不提供关闭所有入口限流的快捷开关。

保存要求填写原因，使用 revision 防止两位管理员覆盖彼此的修改；配置与审计记录在同一事务提交。请求实时读取 PostgreSQL 中的 `auth_settings`，多实例共享、重启保留。云密钥和 `MINA_SMS_CODE_SECRET` 不可在后台读取或修改。关闭密码登录前，当前管理员必须先绑定手机号。

**用户管理 → 用户详情 → 登录与短信限制** 展示手机号、发送计数、校验计数、密码锁定、恢复时间及注册/最近登录 IP。手机号、密码可以分别重置；IP 解封会同时清理该 IP 的认证/短信/校验请求计数和注册封禁，影响同一网络的其他使用者，操作前会明确提示并要求原因。未注册成功的访客可在短信与认证页输入完整 IP 查询、解封。账号本身的封禁/解封仍使用用户管理已有的状态操作。

解除某个维度不会清空全站额度，也不会跳过安全验证。IP 解封会写入 `registration_ip_blocks.reset_at`，注册统计只统计该时间之后的尝试，避免被旧记录立即重新封禁；原始 `auth_events` 保留。自动限流仍可能因新的请求再次触发。已存在的验证码有效期/错误次数和计数窗口到期时间不会因修改策略被回溯改写；新请求按新上限判定。降低上限不会降低已记录的使用次数。

新增 `auth_settings`：全站单行 `id=global`，`policy` JSON（仅公开策略、不含密钥）、`revision`、`updated_by_user_id`、`updated_at`。原有 `registration_ip_blocks` 新增可空 `reset_at`。两个升级操作都可重复执行，当前开发库已完成增量升级。

## 短信安全验证

已接入 **ALTCHA 3.2.2 + altcha-lib 2.5.0** 的 V2 挑战协议。短信开启时默认使用 ALTCHA，无需开通额外云产品；它通过计算挑战提高自动化请求成本，不证明操作者是真人，不等同于云端行为识别。

`MINA_AUTH_CAPTCHA_PROVIDER` 可设 `altcha`、`aliyun`、`off`。未指定时兼容旧的 `MINA_SMS_CAPTCHA_ENABLED=true`（选择阿里云），否则短信启用时选择 ALTCHA。后台保存后的选择优先于环境默认值。

ALTCHA 在浏览器点击“获取验证码”后展示安全验证，求解完成将原始证明传至短信接口。API 校验签名、固定算法/计算参数、5 分钟有效期、短信用途和来源 IP，并用共享数据库原子占用签名标识防止重复使用；改 Base64 编码也不能绕过。挑战签名和解答签名使用从 `MINA_SMS_CODE_SECRET` 按不同上下文派生的两个 HMAC 密钥；服务端不需要重新执行穷举计算。获取挑战本身每 IP 每 10 分钟最多 30 次。前端模块、Web Worker 与语言包随本项目部署，不依赖第三方脚本 CDN。

### 阿里云验证码

支持阿里云验证码 2.0 的 Web/H5 **V3 架构**。它是独立云产品，需要开通、配置场景和域名并授权相应 RAM 权限；仅有短信签名与模板不能替代这些配置。

```dotenv
MINA_AUTH_CAPTCHA_PROVIDER=aliyun
ALIYUN_CAPTCHA_ACCESS_KEY_ID=
ALIYUN_CAPTCHA_ACCESS_KEY_SECRET=
ALIYUN_CAPTCHA_SCENE_ID=
ALIYUN_CAPTCHA_PREFIX=
ALIYUN_CAPTCHA_REGION=cn
```

前端动态加载官方脚本，成功回调只负责把 `captchaVerifyParam` 传到 API；API 使用官方 SDK 调用 `VerifyIntelligentCaptcha`，并传入服务端配置的场景 ID，必须确认验证结果为真后才允许发短信。令牌也受本地数据库单次使用约束。上海区域配置为 `cn`，新加坡为 `sgp`，前后端区域一致。

本项目对短信付费接口采用验证异常时拒绝发送的策略，即使云端校验超时也不会跳过已启用的人机验证。未开启此功能时，数据库的全部限流、验证码尝试限制和发送总额度仍生效。公网运营建议开启人机验证，并在阿里云控制台设置短信发送限额、告警和防盗刷策略，配合入口代理/WAF 的连接与请求速率保护。

## 接口

| 接口 | 用途 |
| --- | --- |
| `GET /api/auth/captcha/challenge` | ALTCHA 新挑战；不缓存，按来源 IP 限流 |
| `GET /api/auth/config` | 公开的登录/注册开关及人机验证公开参数 |
| `POST /api/auth/sms/code` | `phone`、`purpose: login/register`、可选 `captchaVerifyParam`；返回挑战 ID、有效期和重发间隔 |
| `POST /api/auth/sms/login` | `phone`、`challengeId`、`code`；返回现有会话协议与 HttpOnly Cookie |
| `POST /api/auth/sms/register` | 同上，可选 `displayName`；只创建通过手机号验证的新账号 |
| `GET /api/auth/methods` | 已登录账号是否设置密码 |
| `POST /api/auth/phone/code` | 已登录；`phone`、`currentPassword`、可选人机验证令牌 |
| `POST /api/auth/phone/bind` | 已登录；`phone`、`currentPassword`、`challengeId`、`code`；仅首次绑定 |

管理员接口均要求管理员权限，设置和限制信息返回 `Cache-Control: no-store`：

| 接口 | 用途 |
| --- | --- |
| `GET /api/admin/auth/settings` | 当前策略、全站用量、可用供应商与审计摘要 |
| `PUT /api/admin/auth/settings` | `{ policy, revision, reason }` 保存策略 |
| `GET /api/admin/auth/users/:userId` | 用户手机号、密码限制及相关 IP |
| `POST /api/admin/auth/users/:userId/reset` | `{ scope: "phone" / "password", reason }` 分别重置 |
| `GET /api/admin/auth/ip?ip=...` | 精确查询 IPv4/IPv6 计数与注册封禁 |
| `POST /api/admin/auth/ip/reset` | `{ ip, reason }` 重置 IP 限制 |

## 研究依据与验证

主流方案核对了 ALTCHA、Cloudflare Turnstile 和阿里云验证码。Turnstile 需要站点与密钥，服务端必须 Siteverify，令牌有效 300 秒且单次使用；本次没有其站点配置，因此实现无需外部配置的 ALTCHA，同时保留阿里云方案。

- [ALTCHA 官方服务端集成](https://altcha.org/docs/integration/server/)与[官方 TypeScript 库](https://github.com/altcha-org/altcha-lib)：签名验证、短期挑战、服务端状态防重放。已用 Context7 查询，并按安装版本的类型与源码实现。
- [Cloudflare Turnstile 服务端验证](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)：云端方案的强制服务端校验、有效期和单次使用约束。
- [shadcn 登录布局](https://ui.shadcn.com/blocks/login)、[Clerk 登录与注册方式](https://clerk.com/docs/guides/configure/auth-strategies/sign-up-sign-in-options)：参考明确标题、可见字段标签、清晰的方法切换与重发反馈。本项目保留自己的会话协议。

- [阿里云 SendSms API](https://help.aliyun.com/zh/sms/developer-reference/api-dysmsapi-2017-05-25-sendsms)：签名、模板及发送结果协议。
- [阿里云验证码防盗刷](https://help.aliyun.com/zh/sms/user-guide/verification-code-scams-and-message-flooding-1)：业务侧 IP、手机号维度限流，以及平台侧防护。
- [阿里云验证码 V3 前端接入](https://help.aliyun.com/en/captcha/captcha2-0/user-guide/new-architecture-for-web-and-h5-client-access)、[服务端验证](https://help.aliyun.com/zh/captcha/captcha2-0/user-guide/server-access)：前端令牌需要服务端验签、场景与区域匹配。
- [OWASP OTP 处理建议](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)：短有效期、安全随机数、错误次数限制、单次使用、不记录明文。

Context7 用于核对官方 SDK、Hono 连接信息和 Drizzle 文档；安装后的 SDK 类型用于校准具体版本调用。SDK 的旧传递依赖带有不同版本 Node 类型声明，根包将 `@types/node` 统一为项目已有的 `25.5.0`，避免破坏 Bun/TypeScript 类型检查。

自动化验证包含服务与接口测试、真实 PostgreSQL 的并发计数/验证码消费和可重复升级测试，以及登录页的策略组合、验证码倒计时和人机验证令牌传递测试。测试使用假短信发送器，没有向真实手机号发送短信，也不将测试通过视为云端签名、模板或 RAM 权限已获验证。

验证覆盖现有短信注册、登录、账号绑定与管理员封禁回归；新增 ALTCHA 真实求解/签名校验、IP 绑定、过期和重放拒绝，真实 PostgreSQL 并发配置保存、运行中修改额度、按维度解封以及注册统计重置测试。浏览器测试覆盖桌面与手机布局、真实 ALTCHA Web Worker 求解、后台额度修改和带原因的 IP 解封。测试使用假短信发送器，不发送真实短信。

本次校验：API 全量回归 1014 项通过（62 项按环境跳过），前端单元测试 485 项通过，浏览器流程 9 项通过；新增 PostgreSQL 集成测试单独启用后 7 项通过。API/Web 类型检查与构建、API 模块边界与 Docker 工作区检查通过。开发配置实读确认：密码登录和短信登录均开放，密码注册关闭，短信注册开放，ALTCHA 已启用。
