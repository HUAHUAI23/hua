# Mina Audit Report (2026-06-18)

## 审计范围

本报告覆盖当前 `chat1` 工作区相对 `main` 的功能变更与本轮待提交修复。审计依据包括当前代码、`docs/architecture.md`、`docs/development-standards.md`、`docs/project-onboarding-guide.md`、`docs/setup-and-operations.md`、`docs/design/workflow-canvas-collaboration/*`、模块知识库，以及本轮实际执行的测试结果。

当前分支不是一个单点修复分支，而是一次大规模产品与平台能力迭代。主要变更面包括：

- 账号、余额、计费流水、任务预扣、退款、AI token 计费和账单筛查。
- 图片/视频任务模型配置、价格规则、任务筛查、任务输出终结和工作流执行复用。
- 工作流运行历史、节点任务历史、协作事件流、Yjs 房间与快照一致性。
- Durable chat、assistant run、LLM trace、agent chains、计划调试、线程/消息分页与 WebSocket 事件。
- Story assets、Asset Library、Projects 资源组织、资产迁移补偿与前端资源面板。
- Account center、billing panel、Asset Library UI、workflow canvas agent chat UI、i18n 文案与 API contract 更新。

当前规模事实：

- `git diff --stat main...HEAD`：322 个文件变更，约 29578 行新增、2048 行删除。
- 当前工作区叠加待提交修复后，`main...HEAD`、working tree diff 和 untracked 文件合并去重后涉及 407 个文件。
- 因此本报告采用“高风险切片 + 证据闭环”的审计策略，而不是声称逐文件逐状态形式化证明。

## 外部资料校验

审计过程中使用了当前官方或权威资料校验实现方向：

- PostgreSQL 当前文档说明 B-tree index 可按索引顺序服务 `ORDER BY`，这是本轮为 task/billing/workflow/asset cursor 分页补复合索引的依据之一：https://www.postgresql.org/docs/current/indexes-ordering.html
- PostgreSQL 当前文档说明多列索引和前导列约束，支撑按 `account_id + filter dimensions + created_at/id` 组织筛查索引：https://www.postgresql.org/docs/current/indexes-multicolumn.html
- PostgreSQL `pg_trgm` 当前文档确认 trigram 可支持更快的相似/子串文本搜索；因此 Asset Library 暂不承诺深度模糊搜索，避免在没有专用索引时扫描 JSON/metadata：https://www.postgresql.org/docs/current/pgtrgm.html
- TanStack Query v5 infinite query 文档确认增量列表应通过 `getNextPageParam` 和 `fetchNextPage` 追加页面；这与 Asset Library、chat thread、workflow run/node history 的前端加载方式一致：https://tanstack.com/query/v5/docs/framework/react/guides/infinite-queries
- OWASP Session Management Cheat Sheet 强调 HttpOnly cookie 对抗脚本读取 session；本轮移除浏览器 WebSocket subprotocol 携带 session token 与此一致：https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- MDN `Sec-WebSocket-Protocol` 文档将该 header 定义为 WebSocket 子协议协商用途；本轮保留 channel subprotocol、移除浏览器 token subprotocol 符合该语义：https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-WebSocket-Protocol
- Hono validation 文档强调 Hono validator 可与第三方 validator 组合并通过 RPC/types 共享 API 规格；本分支继续保持 contract schema + API validator + typed client 边界：https://hono.dev/docs/guides/validation
- Playwright Test `webServer` 文档支持在配置中为启动命令注入环境变量；因此 E2E 的数据库、端口和 scheduler 状态应在 Playwright 层显式隔离：https://playwright.dev/docs/test-webserver
- React 当前文档对 state structure 的指导强调避免冗余/重复状态、保持状态结构清晰；本轮把 Prompt Package UI 拆为容器、hooks、card/dialog/editor 小组件，避免在单个页面组件里混合服务端状态和 UI：https://react.dev/learn/choosing-the-state-structure
- TanStack Query 当前文档强调 query key 是缓存标识；本轮 prompt package modules/preview 的 query key 包含 `packageId`、`chainKey` 和 locale，避免不同包或语言的服务端状态串缓存：https://tanstack.com/query/latest/docs/framework/react/guides/query-keys
- Tailwind CSS 当前响应式文档仍以断点 utility 为主；本轮提示词包页面继续使用 Tailwind utility 与组件库 primitives，不引入 feature-level CSS dump：https://tailwindcss.com/docs/responsive-design
- Drizzle ORM 当前索引/约束文档支持在 schema 层声明索引和 unique index；本轮用 partial unique active index 表达一个账号最多一个 active prompt package：https://orm.drizzle.team/docs/indexes-constraints

## 已确认并修复的真实问题

### 1. 计费与筛查维度不够结构化

问题：用户后续需要按任务类型、provider、model、billing metric 筛查账单与任务，如果依赖 JSON metadata 或无界列表，会在数据增长后不可维护。

修复：

- `GET /api/billing/transactions` 支持 `sourceType`、`type`、`taskKind`、`provider`、`model`、`billingMetric` 和 cursor。
- `GET /api/tasks` 支持 `kind`、`status`、`provider`、`model` 和 cursor。
- 数据模型补充对应复合索引，常见路径包括 task kind/provider/model、AI token metric/model、billing source/type/dimensions。
- 文档明确禁止用 JSON metadata scan 做用户筛查。

结论：该问题是真实问题，已修复并测试覆盖。

### 2. AI token billing 的 provider 维度固定

问题：AI 对话 token 计费如果固定 provider 为 `mina-ai`，后续配置不同 OpenAI-compatible provider 时，trace、pricing 和 billing ledger 维度会不一致，筛查也会失真。

修复：

- `MINA_AI_PROVIDER_NAME` 贯穿模型工厂、LLM trace、pricing estimate、billing ledger 和稳定 idempotency key。
- 新增/更新 LLM trace service 测试，覆盖 provider 名称、trace 写失败仍计费、零价格跳过、正价计费失败导致 assistant run 失败。

结论：该问题是真实问题，已修复。

### 3. 任务输出成功与计费结算原子性不足

问题：任务 provider 已成功但输出终结或计费 capture 失败时，如果仍发布成功输出，会产生免费成功结果或状态不一致。

修复：

- task repository 的成功路径把 hold capture/refund、输出 `task_resources`、task succeeded 放进同一事务。
- output finalization 失败转为 `TASK_OUTPUT_FINALIZATION_FAILED`。
- completion billing 失败转为 `TASK_BILLING_FAILED`，不发布生成输出。

结论：该问题是真实问题，已修复。

### 4. Projects / Story Assets 迁移失败补偿不完整

问题：创建项目或移动 workflow 资产时，如果 story assets 已移动但后续步骤失败，错误补偿可能导致资产孤立，或二次 workflow availability 检查覆盖真实错误。

修复：

- 项目创建失败后仅在资产恢复成功时删除项目/membership。
- 如果资产恢复失败，保留项目和 membership，避免 moved assets 变成不可见孤岛。
- 避免二次 `assertWorkflowAvailable` 覆盖原始失败原因。

结论：该问题是真实问题，已修复。

### 5. 浏览器 WebSocket 认证暴露 token

问题：浏览器端从 `localStorage` 读取 session token 并塞进 `Sec-WebSocket-Protocol`，与项目约定的 HttpOnly cookie 浏览器认证冲突，也偏离 subprotocol 的语义用途。

修复：

- `apps/web/src/features/auth/ws-auth.ts` 浏览器只返回 channel subprotocol，不再携带 session token。
- 文档明确浏览器 WebSocket 使用 HttpOnly cookie；subprotocol token 仅保留给测试/非浏览器场景。

结论：该问题是真实安全问题，已修复。

### 6. Workflow node state 条件更新失败仍刷新父 run

问题：Drizzle node-state repository 在条件更新没有命中行时仍 `touchRun`，会污染 `workflow_runs.updated_at`，影响历史排序和调度 claim 语义。

修复：

- `markNodeFailed`、`markNodeRunning`、`markNodeSucceeded` 只有 `.returning()` 有行时才更新父 run。
- fake repository 补同语义测试。

结论：该问题是真实一致性问题，已修复。

### 7. Asset Library 来源项目筛选候选来自第一页资产

问题：前端“来源项目”筛选下拉原来从最近 100 个资产推导，后续旧项目可能无法选择。后端能按 `sourceProjectId` 筛，但前端没有入口，属于功能正确性和性能边界问题。

修复：

- 新增 `GET /api/assets/source-projects`，返回 bounded indexed aggregate。
- 前端 `useAssetLibraryController` 改用专用端点。
- 新增测试覆盖 105 个来源项目时旧项目不会被最近 100 个资产截断。
- 补 `asset_library_items_account_source_project_idx` 到 `account_id/status/source_project_id/updated_at`。

结论：该问题是真实问题，已修复。

### 8. Asset Library 文本搜索扫描 JSON/metadata

问题：Asset Library free-text search 扫描 `source_ref` 或 `media_objects.metadata` JSON，在数据增长后会不可控，也与文档要求的结构化字段搜索冲突。

修复：

- free-text search 保留 display name、description、structured source project id/name、media kind/MIME type、tag name/slug。
- 不扫描任意 JSON snapshot 或 media metadata。
- 文档明确后续深度搜索必须使用 indexed projection 或 search vector。

结论：该问题是真实性能与架构问题，已修复。

### 9. 新账号默认积分策略已改为 0

问题：新账号不应再默认获得 starter credits，但开发 seed 创建的 demo 用户仍需要可用积分，避免本地环境刚 seed 后无法运行付费任务。

修复：

- `DEFAULT_ACCOUNT_CREDIT_BALANCE` 保持 `0`，只用于系统中新注册账号。
- 新增 demo seed 专用余额常量，`createDefaultAccount()` 给默认 demo account `1000` credits。
- 需要运行付费任务/工作流的 API 测试显式给测试账号充值，避免再次依赖注册默认赠送。

结论：真实注册默认赠送积分已关闭，开发 seed 用户仍有本地可用积分。

### 10. Playwright E2E 默认可能污染开发数据库

问题：`test:e2e` 会注册用户、创建 workflow/media 记录。原配置默认复用本地 API/Web server，并允许 API 读取普通 `.env` 的 `MINA_DATABASE_URL`，容易把浏览器验证数据写入开发或远程运行库。

修复：

- `playwright.config.ts` 启动前要求 `MINA_E2E_DATABASE_URL`。
- API webServer 将 `MINA_E2E_DATABASE_URL` 映射到 `MINA_DATABASE_URL`，并强制 `MINA_SCHEDULER_ENABLED=false`。
- API/Web webServer 不再复用已有服务，避免误连普通开发进程。
- Playwright `testMatch` 收窄为 `workflow-canvas.spec.ts` 和 `visual-smoke.spec.ts`，避免把 `tests/` 目录中的 Bun-only spec 当浏览器测试加载。
- `apps/web/vite.config.ts` 支持 `MINA_WEB_PORT`，Playwright 的 `MINA_E2E_WEB_PORT` 会映射到 Vite web server，避免自定义端口配置失效。
- `docs/setup-and-operations.md` 记录 E2E 必须使用 disposable database。

结论：这是测试/验证环境安全问题，不是产品功能 bug，已修复配置护栏。

### 11. Workflow integration 测试 schema 漂移

问题：`drizzle-workflow-repositories.integration.test.ts` 使用手写临时表结构验证真实 PostgreSQL 并发语义，但临时 `tasks` 表缺少当前 repository 读写的 `billing_hold_id` 字段，且一个 node-task link fixture 使用了不存在的 workflow id。结果是 integration suite 一旦真正运行就失败，无法证明真实 DB 路径。

修复：

- 临时 schema 增加最小 `billing_holds` 表和 `tasks.billing_hold_id` 外键。
- concurrent node-start 测试使用 `createRun` 实际创建的 workflow id，保持 FK 语义真实。

结论：这是测试 schema 漂移，不是产品运行时代码 bug，已修复并在真实 PostgreSQL 承载库的 isolated schema 中验证通过。

### 12. Asset Library 来源项目候选接口在真实 PostgreSQL 聚合下 500

问题：快速视觉抽查 `/assets` 时发现 `GET /api/assets/source-projects` 返回 500。根因是 Drizzle raw SQL `max(asset_library_items.updated_at)` 在当前 PostgreSQL driver 路径中返回字符串，但 mapper 按 `Date` 调用 `toISOString()`。

修复：

- `DrizzleAssetLibraryRepository.listSourceProjects` 对聚合时间同时支持 `Date` 和 ISO/date 字符串，再统一输出 ISO datetime。
- 使用当前 visual audit disposable database 直接调用 repository 复现并验证返回正常。
- 新增 `asset-library.drizzle-repository.test.ts`，覆盖 driver 返回字符串聚合时间时仍能输出 contract 需要的 ISO datetime。
- 重跑 `/assets` desktop/mobile 快速截图，接口日志确认 `GET /api/assets/source-projects` 返回 200。

结论：这是真实后端类型映射 bug，已修复。

### 13. Agent Settings 页面混合纯业务逻辑与 UI 组件

问题：`agent-settings-page.tsx` 是当前新增前端最大的页面文件，达到 1246 行，且同时承载生成模型默认值推导、prompt preview 文本重组、autosave 状态和页面 JSX。默认值推导和 prompt preview 都是可独立验证的纯逻辑，放在页面组件中会降低可读性和测试覆盖，属于真实的前端组件组织/可维护性问题。

修复：

- 将生成默认值推导抽到 `features/agent-settings/domain/generation-profile-defaults.ts`。
- 将 prompt module payload、preview module 渲染和 prompt preview 重组抽到 `features/agent-settings/domain/prompt-preview.ts`。
- 为两个 domain 文件新增 Bun 单测，覆盖模型字段默认值、参数 key 镜像、prompt module 过滤、preview section 替换和 fallback 行为。
- `agent-settings-page.tsx` 缩减为 UI 与状态编排入口，从 1246 行降到 991 行。

结论：这是符合项目 frontend feature/domain 分层规则的真实可维护性问题，已修复并测试覆盖。

### 14. Workflow canvas 用户可见文案和 fallback 符号绕过 i18n/图标体系

问题：`AgentMessageNavigator` 中消息角色标签直接硬编码 `AI`、`You`、`System`，`AgentMessageBubble` 中用户长消息展开/收起按钮通过 `optionalMessage` 回退到硬编码 `Expand`、`Collapse`。同一轮前端规范扫描还发现 workflow canvas 的视频输出 fallback 在节点输出条和任务历史缩略条中显示硬编码 `V`。这些都是用户可见 UI 表达，违反 `docs/development-standards.md` Frontend Rule 15 的 locale-bound messages 要求，也不符合图标优先表达媒体类型的设计约束。

修复：

- 为 agent chat 角色标签新增 `workflow_canvas_agent_role_assistant`、`workflow_canvas_agent_role_user`、`workflow_canvas_agent_role_system` 英文和简体中文 catalog key。
- `messageRoleLabel` 改为依赖 `WebMessages`，从当前 locale catalog 读取角色标签。
- 移除 `optionalMessage` fallback，展开/收起按钮直接使用已存在的 catalog key。
- `MediaOutputStrip` 和 `NodeHistoryRail` 的视频 fallback 从硬编码 `V` 改为 `Clapperboard` 图标；按钮 accessible label 继续使用已有本地化输出选择文案。
- `AgentMessageNavigator.spec.ts` 增加简体中文 catalog 回归测试，防止角色标签重新退回硬编码。

结论：这是明确的前端 i18n 规范问题，已修复并测试覆盖。

### 15. Billing panel 直接展示后端账本 description 绕过 i18n

问题：`billing_transactions.description` 由后端任务/AI 计费链路写入英文审计短句，例如 `Image generation charge`、`Task failure refund.`、`AI assistant token usage`。账单页 `TransactionTable` 原来直接渲染 `item.description`，导致中文界面仍展示英文后端账本描述，也把审计字段错误耦合成用户文案。该问题违反 `docs/development-standards.md` Frontend Rule 15 的 locale-bound messages 要求。

修复：

- `TransactionTable` 不再渲染 raw `item.description`。
- 新增 `billingTransactionDetailLabel`，基于 `taskKind`、`billingMetric`、`sourceType` 这些结构化维度生成本地化交易明细。
- 新增 `account_billing_transaction_detail_task_metric` 英文和简体中文 catalog key，用于组合任务类型和计量维度。
- 新增 `billing-panel.spec.ts`，覆盖中文 locale 下不会泄露英文账本 description，且维度缺失时回退到本地化 source type。

结论：这是明确的前端 i18n 与展示层/数据层边界问题，已修复并测试覆盖。

### 16. Billing panel provider/model 筛查文案未说明精确匹配

问题：`GET /api/billing/transactions` 的 `provider` 和 `model` 筛查在后端使用结构化列精确等值匹配，这是为了复用 `account_id + dimensions + created_at/id` 索引，符合长账单列表性能要求。但账单页原来的 model placeholder 是 `doubao-seedream` 这种前缀示例，容易让用户误以为支持前缀或模糊搜索，照着输入会查不到完整模型 `doubao-seedream-5-0-260128` 的账单。该问题不应通过后端改模糊查询解决，否则会破坏当前筛查性能设计；正确修复是在 UI 明确精确匹配语义。

修复：

- `account_billing_filter_provider` 改为 `Provider exact match` / `Provider 精确匹配`。
- `account_billing_filter_model` 改为 `Model exact match` / `模型精确匹配`。
- model placeholder 改为完整模型示例 `doubao-seedream-5-0-260128`。
- `billing-panel.spec.ts` 增加回归测试，防止精确匹配文案和完整模型示例再次退回含糊表达。

结论：这是账单筛查 UI 语义与后端精确查询设计不一致的真实 UX 问题，已修复并测试覆盖。

### 17. Billing panel 桌面表格被账号页窄容器裁切

问题：`BillingPanel` 自身声明 `max-w-5xl`，但外层 `AccountPageShell` 固定为 `max-w-3xl`，导致桌面账单表在 1440px 视口下仍被压窄；交易表设置了 `min-w-[760px]`，父卡片又是 `overflow-hidden`，余额列表头和数值会在右侧被裁切。快速视觉验证截图复现了该问题。

修复：

- `AccountPageShell` 新增可选 `contentClassName`，默认仍保持 `max-w-3xl content-center`，不影响 Profile、Password、Storage、Settings 页面。
- `BillingPanel` 传入 `max-w-5xl content-start`，让账单汇总、筛选和明细表使用原本设计的桌面宽度。
- `TransactionTable` 外层增加 `overflow-x-auto` 容器，移动端保留表格横向滚动，避免页面级横向溢出。

结论：这是账单页真实视觉布局问题，已修复并用桌面/移动 mock Playwright 视觉脚本复验。

### 18. Agent prompt settings 只能承载单套提示词模块

问题：原 Agent Settings 的提示词模块只有账号级一套配置，无法满足“我的提示词包”中多包管理、导入导出、单包激活和未来市场化扩展。直接在旧结构上追加字段会让运行时、设置页、导出导入和未来市场功能耦合在单表单里，形成新的历史债务。

修复：

- 新增 `agent_prompt_packages` 作为账号内提示词包容器，`agent_prompt_modules` 改为 package/chain/locale 作用域；一个账号同一时间最多一个非删除 active 包。
- Runtime prompt assembly 只读取 active package；设置页可以编辑任意 package，但只有激活包影响 Agent 回复。
- 新增 package-scoped API：列表、创建、更新包信息、删除、激活、导入、导出、按包读取/替换链路模块、按包预览 assembled prompt。

### 19. 后端注册、登录、余额和对象存储缺少统一安全闭环

问题：自动化注册账号可在短时间内批量创建，登录密码爆破没有账户级临时锁定，注册/登录来源地和 IP 留痕不足；聊天生成、任务创建、头像上传、媒体上传、资产库上传和 S3 预签名生成如果各自实现余额/风险判断，容易遗漏入口。S3 presigned PUT 还存在上传 URL 已签发后，S3 侧不会按业务声明大小自动拒绝对象的问题。

修复：

- 新增 `security` 模块，集中管理 auth events、注册 IP 限流/封禁、登录失败锁定配置和 `OperationGuard`。
- `users`、`sessions`、`accounts`、`user_password_credentials` 增加状态、风险、来源 IP/地理位置、登录失败计数和锁定字段；新增 `auth_events` 与 `registration_ip_blocks`。
- 注册与登录通过 `getRequestClientContext()` 记录 UA；IP、国家/地区/城市只在 `MINA_TRUST_PROXY_HEADERS=true` 时从可信代理/CDN header 读取，避免直连请求伪造 `X-Forwarded-For` 或 `CF-Connecting-IP` 影响安全决策。`X-Forwarded-For` 按 `MINA_TRUSTED_PROXY_HOPS` 从右侧可信代理链解析客户端 IP，不信任客户端可伪造的左侧值。登录失败默认 3 次、15 分钟窗口、锁定 15 分钟，可通过 `MINA_AUTH_LOCKOUT_*` 调整或关闭。
- `OperationGuard` 统一拦截 blocked/restricted/suspicious 账户和用户，并要求 `creditBalance > 0`；已接入聊天 assistant、retry、workflow run 创建、任务创建、头像上传、媒体上传、资产库上传、S3 预签名生成和上传完成。协作 owner-pays 路径使用 actor/billable account 分离校验，问题协作者不能消耗正常 owner 的余额或对象存储；共享画布 multipart 媒体上传通过 `X-Mina-Workflow-Id` 先解析 owner 账户再读取请求体，避免误要求协作者自有余额。
- presigned media upload 要求声明正数 `byteSize`；`complete-upload` 对真实 S3 对象执行 `HEAD`，校验状态、key、过期时间、真实大小、MIME、checksum 元数据，并在完成前后重新检查余额、风险和配额，失败时删除对象并把媒体对象标记为 `failed`。
- 文档记录当前一期采用 presigned PUT + 后置 HEAD 清理，后续如果要在 S3 接收字节前强制大小范围，可切到 presigned POST 的 `content-length-range` policy。

结论：这是注册滥用、密码爆破、免费使用余额/存储和对象存储成本外溢的真实安全闭环问题，已完成一期后端修复并用 API 测试覆盖核心风险路径。
- `copy_active` 创建路径会事务化物化完整包快照：自定义模块原样复制，未编辑 scope 从代码默认模块写成包内模块；import 也通过同一个 package-with-modules repository 写路径，避免半成品导入。
- Web 端改为“我的提示词包”card grid；新建和编辑包信息都使用 `@mina/ui/components/dialog`，提示词包 card 支持描述、导入、导出、激活和删除；进入 card 后复用 per-chain module editor。
- 前端按项目规范拆分：transport 保持在 `features/agent-settings/api`，React Query keys/mutations 移到 `hooks/use-prompt-packages.ts`，card/dialog/editor 拆到 `components/prompt-packages/`，`useDebouncedAutoSave` 从页面组件抽到 hook。
- 移除 `PromptModulesSection` 兼容 alias，画布内设置弹窗直接使用 `PromptPackagesSection`，避免新架构继续背旧命名。
- 数据库迁移不在本轮生成或执行；迁移方法记录在 `docs/architecture.md`。

结论：这是提示词模块架构与产品目标不一致的真实结构问题，已按当前阶段最小功能闭环实现，并保留未来市场/skill 扩展所需的包容器边界。

## 计费现状结论

- 当前图片任务按张计费，成功后可按实际生成图片数回算，未用完的 hold 会退款。
- 当前视频任务按配置秒数/分辨率计费，不使用 provider 返回的非 duration usage 反推真实秒数；失败或取消释放 hold。
- 当前 AI 对话按 token 计费，使用 provider/model/token metric 的 pricing rule；无 token usage 或零价格不写正价账单，正价账单失败会让 assistant run 失败。
- token 规则已经在 AI 对话计费链路实现；图片/视频任务仍按任务模型定义的 usage metric 计费。
- 后续按任务模型、任务类型、provider、model、billing metric 进行筛查可以做到，且当前实现走结构化列和复合索引，不应退回 JSON scan。

## 性能结论

已确认并加固的高增长列表：

- Billing ledger：cursor by `(created_at, id)`，结构化筛查维度。
- Tasks：cursor by `(created_at, id)`，结构化筛查维度。
- Workflow runs：cursor by `(created_at, id)`，先分页再 hydrate。
- Workflow node task history：按 `(workflow_id, node_id, created_at, id)` 分页。
- Chat threads/messages：cursor 分页，前端 infinite query 增量加载。
- Asset Library cards：`GET /api/assets` cursor 增量加载；来源项目候选用 bounded aggregate。

明确不做的路径：

- 不加载 account-wide task/billing/history 后在内存筛查。
- 不用 offset pagination 承载长历史。
- 不扫描 JSON config/provider metadata/source snapshot/media metadata 做用户筛查。
- 不让浏览器把 session token 放进 URL 或 WebSocket subprotocol。

## 验证证据

本轮最后一次收敛验证通过：

- Prompt package focused verification after the package architecture migration:
  - `bun --filter @mina/contracts typecheck`
    - pass
  - `bun --filter @mina/api typecheck`
    - pass
  - `bun --filter @mina/web typecheck`
    - pass
  - `bun test apps/api/src/modules/agent/prompt-modules.routes.test.ts apps/api/src/modules/agent/agent-responder.test.ts`
    - 24 pass, 0 fail
  - `bun test apps/web/src/features/agent-settings/api/agent-settings.client.spec.ts apps/web/src/features/agent-settings/domain/prompt-preview.spec.ts`
    - 5 pass, 0 fail
  - `bun --filter @mina/i18n i18n:compile`
    - pass
  - `git diff --check`
    - pass
  - `bun run check:boundaries`
    - pass
  - `bun run check`
    - pass
    - API tests: 357 pass, 1 skip, 0 fail
    - Web/API/contracts/i18n/UI typecheck and production builds: pass
    - Web build reported the existing non-failing Vite chunk-size warning.
- `bun test apps/api/src/modules/billing/billing.service.test.ts apps/api/src/modules/pricing/pricing.service.test.ts apps/api/src/modules/tasks/tasks.service.test.ts apps/api/src/modules/tasks/tasks.drizzle-repository.test.ts apps/api/src/modules/accounts/accounts.service.test.ts apps/api/src/modules/accounts/account-management.routes.test.ts`
  - 47 pass, 0 fail
- `bun test apps/api/src/modules/chat/chat.routes.test.ts apps/api/src/modules/chat/chat.service.test.ts apps/api/src/modules/chat/chat-error-classifier.test.ts apps/api/src/modules/chat/chat-thread-title.test.ts apps/api/src/modules/agent/services/llm-trace.service.test.ts apps/api/src/modules/agent/services/agent-plans.service.test.ts apps/api/src/modules/agent/core/runtime/llm-stream.test.ts apps/api/src/modules/agent/core/runtime/protocol-completion.test.ts apps/api/src/modules/agent/agent-responder.test.ts`
  - 72 pass, 0 fail
- `bun test apps/api/src/modules/workflows/workflows.service.test.ts apps/api/src/modules/workflows/workflow-collaboration.routes.test.ts apps/api/src/modules/workflows/collaboration/workflow-yjs-room.service.test.ts apps/api/src/test/doubles/workflows/fake-workflow-run.repository.test.ts apps/web/src/features/workflow-canvas/agent-chat/api/chat-ws.spec.ts apps/web/src/features/workflow-canvas/agent-chat/domain/chat-thread-cache.spec.ts`
  - 55 pass, 0 fail
- `bun test apps/api/src/modules/assets/asset-library.drizzle-repository.test.ts apps/api/src/modules/assets/asset-library.routes.test.ts`
  - 21 pass, 0 fail
- `bun test apps/web/src/features/agent-settings/domain/generation-profile-defaults.spec.ts apps/web/src/features/agent-settings/domain/prompt-preview.spec.ts`
  - 5 pass, 0 fail
- `bun --filter @mina/i18n i18n:compile`
  - pass
- `bun test apps/web/src/features/workflow-canvas/agent-chat/components/AgentMessageNavigator.spec.ts`
  - 7 pass, 0 fail
- `bun test apps/web/src/features/account/components/billing-panel.spec.ts`
  - 3 pass, 0 fail
- `rg -n "item\\.description|description\\}</span>|Image generation charge|AI assistant token usage|Task failure refund" apps/web/src/features/account -g '*.tsx' -g '*.ts'`
  - no billing implementation matches; only `billing-panel.spec.ts` contains the deliberate English fixture used to prove raw ledger descriptions are not rendered.
- `rg -n "'V'|\"V\"|generated_video' \\? 'V'|generated_video\" \\? \"V\"" apps/web/src/features/workflow-canvas -g '*.tsx' -g '*.ts'`
  - no matches
- `bun run typecheck:api`
  - pass
- `bun run typecheck:web`
  - pass
- `git diff --check`
  - pass
- `bun run check:boundaries`
  - pass
  - verifies API modules import contracts through module subpath exports, module services/domain utilities do not import Hono or infrastructure where prohibited, and web code does not import API implementation internals.
- `bun run check`
  - pass
  - API tests: 355 pass, 1 skip, 0 fail
  - Contracts and i18n tests: pass
  - API and web production builds: pass
  - Web build only reported non-failing Vite chunk-size warnings.
  - Package-level skipped suite: `apps/api/src/modules/workflows/repositories/drizzle-workflow-repositories.integration.test.ts` requires `MINA_POSTGRES_TEST_DATABASE_URL`; the same suite is verified separately below with that variable set.
- `MINA_POSTGRES_TEST_DATABASE_URL=<current database url> bun test src/modules/workflows/repositories/drizzle-workflow-repositories.integration.test.ts` from `apps/api`
  - 8 pass, 0 fail
  - The suite created a random `mina_workflow_repo_*` schema and dropped it with cascade in `afterAll`.
- `psql <current database url without directConnection> -Atc "select schema_name from information_schema.schemata where schema_name like 'mina_workflow_repo_%'"`
  - no rows; no temporary integration schemas remained.
- `playwright.config.ts` E2E safety guard
  - pass by static inspection: `MINA_E2E_DATABASE_URL` is required before Playwright starts API/Web servers.
  - API webServer maps `MINA_E2E_DATABASE_URL` to `MINA_DATABASE_URL` and disables the scheduler.
  - Existing local servers are not reused.
- `bun run test:e2e -- --list`
  - expected safety failure without `MINA_E2E_DATABASE_URL`; this proves Playwright no longer starts against the ordinary `.env` database by default.
- `MINA_E2E_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/mina_e2e bun run test:e2e -- --list`
  - pass
  - collected 22 browser tests from `tests/workflow-canvas.spec.ts` and `tests/visual-smoke.spec.ts`.
- `MINA_E2E_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/mina_e2e MINA_E2E_API_PORT=3101 MINA_E2E_WEB_PORT=3100 bun run test:e2e -- --list`
  - pass
  - confirms custom E2E API/Web ports are accepted by the Playwright/Vite config.
- `MINA_E2E_DATABASE_URL=<disposable PostgreSQL database> MINA_E2E_API_PORT=3201 MINA_E2E_WEB_PORT=3200 bun run test:e2e`
  - 21 pass, 0 fail
  - covered workflow canvas drag/sync/reload, dock composer, multi-selection, logical groups, media slots, mobile attachment composer, collaboration, graph persistence, selection drag, and the 500-node clipping/performance fixture.
  - the disposable `mina_e2e_*` database was dropped after the run, and a follow-up `pg_database` query returned no remaining `mina_e2e_%` databases.
- `MINA_E2E_DATABASE_URL=<disposable PostgreSQL database> MINA_E2E_API_PORT=3401 MINA_E2E_WEB_PORT=3400 bun run test:e2e -- tests/visual-smoke.spec.ts`
  - 1 pass, 0 fail
  - covers `/projects`, `/assets`, `/account/billing`, `/account/agent`, `/projects/:id/story-assets`, `/canvas/:id`, plus mobile `/assets`, mobile `/account/billing`, and mobile `/canvas/:id`.
  - asserts no visible server-error text and runs a severe-overlap scan on the checked pages.
- Visual audit quick pass against isolated dev servers and a disposable visual audit database:
  - `bun /tmp/mina-visual-audit.ts` captured `/projects`, `/assets`, `/account/billing`, `/account/agent`, `/projects/:id/story-assets`, `/canvas/:id` with agent chat open, plus mobile `/assets`, mobile `/account/billing`, and mobile `/canvas/:id` dock.
  - screenshots: `/tmp/mina-visual-audit-screenshots/projects-desktop.png`, `assets-desktop.png`, `billing-desktop.png`, `agent-settings-desktop.png`, `story-assets-desktop.png`, `canvas-desktop-agent-open.png`, `assets-mobile.png`, `billing-mobile.png`, `canvas-mobile-dock.png`.
  - built-in severe-overlap scan passed for the captured pages.
  - manual review found no obvious text overflow, incoherent overlap, or server-error/loading placeholder on the final capture set.
  - final API logs for the captured pages returned 200 for projects overview, asset list/folders/source-projects/tags, billing overview/transactions, agent settings endpoints, story assets, workflow/collab/events, and chat thread/messages.
- Billing panel focused visual verification with Playwright route mocks:
  - ran against local Vite `MINA_WEB_PORT=4310 MINA_API_PORT=4311 bun run dev:web`.
  - covered zh-Hans and English `/account/billing` desktop 1440x960, mobile 390x844, type select open state, and model filter filled state.
  - screenshots after fix: `/tmp/mina-billing-visual-20260618-final/billing-en-desktop.png`, `billing-en-mobile.png`, `billing-en-desktop-type-select-open.png`, `billing-en-mobile-model-filter-filled.png`, plus zh-Hans DOM-verified captures.
  - assertions passed: no server-error text, no raw English ledger description in zh-Hans DOM, no severe overlap, no document-level horizontal overflow, table visible; final desktop table right edge stayed within the 1440px viewport.
- Local PostgreSQL server availability check
  - `pg_isready -h 127.0.0.1 -p 5432`: no response.
  - `initdb`, `postgres`, and `pg_ctl` are unavailable; only PostgreSQL client packages are installed.
  - Result: no disposable local PostgreSQL server is available in this environment; browser E2E was therefore run against a separately created disposable database on the configured PostgreSQL server.
- 后端安全闭环验证（2026-06-24）
  - `bun --filter @mina/api typecheck`: pass
  - `bun test apps/api/src/modules/security/security.routes.test.ts`: 10 pass, 0 fail
  - `bun --filter @mina/api test`: 405 pass, 1 skip, 0 fail
  - 覆盖注册来源记录、登录 session 来源记录、3 次错误密码锁定、注册 IP 限流、零余额不能生成 S3 上传签名/不能触发付费 chat、零余额不能上传资产库/头像/媒体对象、零余额不能创建任务、风险账户不能生成上传签名、complete-upload 真实大小不匹配和 checksum 不匹配时删除对象并失败。

此前分片验证也覆盖了 projects/story-assets、WebSocket auth、workflow node-state fake repository、chat trace route 等高风险修复点。

## 原始目标完成度审计

| 原始要求 | 当前证据 | 完成度判断 |
| --- | --- | --- |
| 1. 分析本次待提交代码做了哪些功能 | 本报告“审计范围”列出账号/计费/任务/工作流/agent/story assets/Asset Library/前端 UI/i18n/contract 等主要变更面；diff 规模已记录。 | 高风险功能面已覆盖；不等于 407 个文件逐个展开说明。 |
| 2. 从工程学、程序设计、设计模式角度判断是否最佳，并搜索当前资料 | 本报告“外部资料校验”引用 PostgreSQL、TanStack Query、OWASP、MDN、Hono、Playwright 等当前资料，并据此校验索引、分页、session、WebSocket 和 E2E 隔离方向。 | 已覆盖本轮主要架构决策；“最佳”只能证明为当前上下文下合理，不应表述为绝对最优。 |
| 3. 检查前端规范、Tailwind/组件架构、性能、UX/UI，后端 API/DB/安全/解耦/性能 | 已修复 billing/task/asset/workflow/chat 等高风险后端问题；完成 workflow E2E、关键页面快速视觉抽查和 `bun run check:boundaries` 架构边界检查。 | 高风险路径已闭环；未逐组件逐状态证明全部 UI 与样式质量。 |
| 4. 对齐项目既有文档与设计沉淀 | 本报告依据 `docs/architecture.md`、`docs/development-standards.md`、`docs/project-onboarding-guide.md`、`docs/setup-and-operations.md`、`docs/design/workflow-canvas-collaboration/*` 以及相关模块文档；相关文档已同步更新。 | 已对齐已发现的冲突和新增边界；仍需人工 review 评估文档叙述完整性。 |
| 5. 挖掘真实问题，区分是否真正问题，并写出如何优化/重构/修复 | “已确认并修复的真实问题”列出 17 个问题、根因、修复和结论；“明确不做的路径”列出不应走的设计方向。 | 已满足高风险问题清单闭环；没有声称所有潜在问题已穷尽。 |
| 第二步：一一修复挖掘到的问题，不留历史债务 | 17 个已确认真实问题均已修复并有测试、E2E、integration、visual quick pass 或文档证据；`bun run check` 通过。 | 已发现的问题已闭环；由于审计不是形式化穷尽，不能证明不存在未发现问题。 |

## 未完全证明的范围

以下不是已知 bug，但还不能作为“全量目标完成”的证据：

- 已执行 workflow canvas 浏览器 E2E 和关键页面快速视觉截图抽查，但未建立长期 Playwright snapshot baseline 或像素 diff CI；因此可以证明本轮关键页面没有明显布局错误，不能证明每个 UI 状态的像素级视觉回归。
- 本报告按高风险切片完成了审计和修复，未对分支中每一个新增 UI 组件逐行做可证明的视觉/交互审计。
- 外部支付 provider 尚未实现；当前 `billing_top_ups` 是支付订单边界和未来扩展点，不是可用支付接入。
- 视频“真实 provider 秒数回算”当前仍不是设计目标；如果后续 provider 返回可信 duration usage，需要新增明确的 billable duration contract 和测试。

## 最终判断

当前工作区已经从“开放式无限审计”收敛到可提交前的高风险闭环状态。已发现的真实问题均已修复并有对应测试、浏览器运行或文档证据。完整 `bun run check`、production build、真实 PostgreSQL integration、workflow canvas 浏览器 E2E 和关键页面快速视觉抽查已通过；剩余风险主要是大型 UI 面的逐组件视觉审计和长期视觉回归 baseline 未形成逐项证明。

因此，本报告支持进入最终人工 review 或补跑完整 CI，但不应把“所有文件逐项审计完成且全部风险清零”作为已证明事实。
