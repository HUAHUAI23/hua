# CLD-0 Cloud API

CLD-0 runs a Bun + Hono API backed by PostgreSQL and Redis. It supports device authorization with PKCE, account login in the system browser, rotating refresh tokens, session logout, and `GET /v1/me`.

## Local development

Load the E1 environment before every build, test, or server command.

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api db:migrate
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api db:seed-test-user
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api dev
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api test
```

The role file at `~/.config/hua/E1.env` supplies `HUA_CLOUD_ENV=development`, `HUA_CLOUD_DATABASE_URL`, `HUA_CLOUD_REDIS_URL`, `HUA_CLOUD_JWT_SECRET`, `HUA_CLOUD_PUBLIC_URL`, and the optional `HUA_CLOUD_API_HOST` / `HUA_CLOUD_API_PORT`. Never put connection URLs, passwords, or signing secrets in the repository or command output. The test-account seeder requires `HUA_CLOUD_TEST_USERNAME` and `HUA_CLOUD_TEST_PASSWORD`, creates one free personal account, and fails if that account already exists.

`HUA_CLOUD_PUBLIC_URL` must use HTTPS, except for a loopback address during local development. The browser login accepts the test account created by the seeder and returns to the app through `hua://auth/callback`.

## 浏览器授权

启用短信后，发送表单通过浏览器校验才会锁定提交。失败页可重新发送，返回登录页也可重试。登录页的 CSP 仅允许与发送脚本摘要匹配的脚本。安装 Playwright 对应的 Chromium 后，`bun test test/sms-submit.test.ts` 验证慢发送期间重复点击和回车只产生一次请求，并检查验证码可输入。

设备核对页的拒绝按钮向同源 `/auth/deny` 提交设备码。拒绝会让本次待确认的设备码立即过期，保留网页登录状态，提示用户返回桌面端，不发出桌面回调。

## Database

Apply the forward-only Drizzle migration before starting the API. Auth codes and refresh tokens are stored as SHA-256 digests. Device codes expire after ten minutes, callback codes expire after two minutes and can be consumed once, access tokens last one hour, and refresh tokens rotate with a 90-day lifetime.

`POST /v1/auth/logout` revokes the session identified by a refresh token. It returns `204` when the session was revoked or is already absent. Desktop clients delete local tokens before making this best-effort request.

## 运营持久化

从 0003 起，业务事务通过 `src/ops/commands.ts` 的 `putSetting` 以预期版本追加配置（初版传 "0"）。`executeOnce` 接受已认证主体、操作、键和已校验的完整 JSON 参数，包含路径参数。两类订单共用 createOrder，在回调内核价、写单并返回订单 ID。按返回的引用加载原对象，处理中返回 202 和查询 ID。异常必须传出事务。渠道调用放在提交之后。

`createAdminApp` 仅供内网或 VPN 监听器挂载。调用方根据可信连接设置 `internal`，提供按 Bearer 摘要查询的运营身份目录和已就绪的领域处理器。公网入口不挂载。finance 可配置和补查，publisher 可发布，operator 可执行两者。PUT 的领域处理器负责校验预期版本，POST 的处理器按引用读取原结果。成功与审计同事务提交，拒绝及回滚后另记审计。审计仅保留操作者、操作、目标摘要、结果状态、版本及配置字段名。

领域变更在来源事务内调用 `enqueueEvent`。入队与消费统一使用小写 event_id，同一 UUID 的大小写差异不影响重放，其他载荷字段必须一致。`cloud/worker/src/domain-events.ts` 的 `createEventWorker` 按配置的租期、重试间隔（毫秒）和尝试上限生成单次轮询函数。每次领取待消费事件计一次尝试，包括实例中断。消费者用传入事务写入，确认事件时一并提交。外部系统按 event_id 去重，版本跳跃时重读账号状态。

业务尝试耗尽后，worker 先提交 `alert_pending`，再在事务外调用 `alert(eventId)`。告警失败按重试间隔补发，进程中断后由其他实例在租约过期后接管。补发不再调用业务消费者，也不增加业务尝试次数。告警成功并以当前租约确认后，事件转为 `failed`，运营按事件 ID 排查。发送成功到确认之间可能中断，告警接收方必须按 event_id 去重。

## 商品与周期

0005 需要 PostgreSQL 的 `btree_gist` 扩展，迁移角色需能创建它或由管理员预装。会员商品每个版本独立保存档位权益。会员周期引用档位版本，容量包引用加购商品版本，两者保留发放快照并按来源防重。订单来源用 `source = 'order'`，`source_id` 与 `order_id` 相同。会员周期按账号互斥，前一周期结束时可立即续期，容量包允许重叠。

内网通过 `createAdminApp(db, lookup, { putProduct })` 挂载 `PUT /v1/admin/products/{id}`。三类商品共用 `ops.platform_settings` 的 `products/{id}` 版本序列。每版记录上下架状态及会员或容量包版本的 UUID 引用，额度包直接保存商品配置。配置、版本和成功审计在同一事务内追加。预期版本过旧、超前或并发竞争失败时返回 409 `HUA_ADMIN_VERSION_CONFLICT`。

桌面端无需登录即可通过 `GET /v1/membership/plans` 按商品键分页，只返回最新版本仍上架的商品。按连接 IP 每 60 秒最多读取 60 次，匿名与登录请求共用计数，超过后返回 429 和 `Retry-After`。会话有效时附带当前档位和本页可续费商品，响应禁止缓存。详见 [公开价格契约](../openapi/README.md#cld-api-07b)。

下单事务在幂等重放检查之后调用 `productForOrder(tx, id, version)` 读取商品快照。版本不符时返回 `HUA_PRICING_CHANGED`，需要用户重新确认。

## 价格规则

迁移 0006 需要 PostgreSQL 的 `btree_gist` 扩展。内网监听器把 `src/pricing/admin.ts` 的 `putPricingRule` 传给 `createAdminApp`。每个规则键从 `expected_version: "0"` 开始，改价时传上次返回的版本。写入会保留旧版，当前版按模型、渠道、任务、档位、计量项限制窗口不重叠。

窗口含起点、不含终点，`ends_at` 为 null 表示长期生效。起止时间必须能用整毫秒表示。例如，`.001000Z` 有效，`.000500Z` 会使接口返回 400 并保留原规则。排期切换请用不同规则键和首尾相接的窗口，更新同一键会立即替换整条配置。

`POST /v1/pricing/estimate` 使用认证资料的当前档位。按任务和档位优先选择生效的精确模型渠道，其次选择显式 `default`，同级渠道不唯一或缺计量项时返回 422。LLM 上限传含缓存的输入量和最大输出量，按较高输入费率预估。实际结算用 `charge` 从总输入中扣除缓存命中，再按冻结快照分别计费。明细按最大余数分配合计向上取整后的额度。

网关在账号锁内使用 `new PostgresPricing(tx).quote(...)` 复核 `priceVersion`，保存返回的规则快照。报价版本覆盖整套配置和已生效的窗口切换，与单条规则的运营版本分开。报价最长有效 60 秒，期间改价仍需重新确认。估价不创建冻结或流水。
