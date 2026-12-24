# 06 · 工程规范（hua/ 代码）

> `hua/` 中的代码遵守本文。`packages/` 中的上游代码继续遵守 harness 根目录的 `AGENTS.md`。
> 本文刻意比 harness 的规范少：保留防止出错的规则，去掉主要服务于开源维护的规则。

---

## 1. 继承自 harness、必须遵守的规则

| 规则 | 说明 |
|---|---|
| 注册即副作用 | 所有注册都通过 `ctx.effect()` / `ctx.on()` 或注册方法返回的 disposer 完成；插件卸载时资源自动释放 |
| waterfall 监听器必须调用 `next()` | 例如 `tools/pre-execute`、`agent/pre-step`；不调用就会截断整条链 |
| 模型可见即已记录 | 新的模型可见输入必须有 Session 事件 |
| 插件优先，不改 loop | 新行为挂在已有的扩展点上 |
| 依赖服务定义，而不是 provider | 消费者只 import 定义包 |
| 跨边界的 id 使用品牌类型 | `CanvasId` 等来自 `@hua/ids`，不直接使用 `string` |
| 在边界处做运行时校验 | 模型或工具传入的 JSON、数据库读出的 JSON、网络响应、文件内容都要校验；同进程内有类型保证的调用不重复校验 |
| 错误使用 `HarnessError` | 带稳定 `code`；空 `catch` 必须写明原因 |
| 显式解析默认值 | 默认值在 `resolve(request) → Spec` 这一步确定，不在执行过程中隐式 `?? default` |
| 可调参数放进 Config | 部署时可能变化的值放在插件的 `Config` 中，由 cordis.yml 配置 |
| ESM，本地导入带 `.ts` 后缀 | 与 harness 一致 |
| strict TypeScript | 不新增 `as unknown`；`any` 必须写明原因 |

## 2. Hua 新增的规则

### 2.1 数据库

- 每个模块管理自己的表，表名加模块前缀（`canvas_*`、`gen_task_*`）；**不跨模块 join**，也不直接读写其他模块的表。
- 迁移只能前进：使用 `(module, version)` 单调递增的版本号，不修改已经发布的迁移。
- 主键使用 UUIDv7；每张业务表都有 `created_at`、`updated_at`，需要软删除的表加 `deleted_at`。
- 写操作必须在事务中执行；长时间操作（网络、ffmpeg）不能占着事务。
- 大字段（提示词历史、链的原始输出）超过 64KB 时，存为媒体或文件，表中只保存引用。

### 2.2 任务与幂等

- 任何会花钱或产生外部副作用的操作都必须带 `idempotencyKey`。工具调用使用 `<sessionId>:<callId>`，UI 操作使用客户端生成的 UUID。
- 状态迁移使用条件更新（`WHERE status = ?`），防止重复提交。
- 长时间运行的任务必须能从数据库状态完整恢复，不依赖内存中的 Promise。

### 2.3 工具设计

- **一个工具对应一个用户能理解的动作**；工具名使用 `<domain>_<verb>` 格式。
- 每个工具声明 `sideEffect: read | draft | spend`（Hua 的工具元数据，由 `@hua/policy` 读取）。
- `spend` 类工具必须实现 `estimate`；通过 `ctx.jobs` 返回 job，不阻塞当前回合。
- 返回给模型的结果要简洁：返回 id 和摘要，详情让模型用读取类工具按需获取；UI 需要的数据放进 `presentationMeta`。
- 工具的描述文案写清楚：什么时候用、前置条件、会产生什么、要花多少钱。

### 2.4 UI

- 客户端插件通过 slot 贡献 UI（`main` 面板、右栏 tab、`tool.call.toolview` 卡片等），不修改上游组件。
- **样式**（ADR-0008）：`hua/packages/client/*` 使用 Tailwind 4；主题变量映射到 harness 的 `--dsw-alias-*` 语义 token，禁止写颜色字面量；开启包级样式隔离；组件优先复用 harness `ui-primitives`，没有的才使用 base-ui（不使用 radix）；图标可以使用 lucide-react。
- **数据**：Host 数据使用 TanStack Query 5（`ctx.remote` 作为 queryFn，领域事件触发失效）；画布只使用 Y.Doc 镜像；本地 UI 状态优先使用 React state，必要时使用 zustand 5。
- **编辑器**：文档与剧本使用 Plate；对话输入框保留 harness 的 lexical。
- 通过 `ctx.remote` 调用 Host；不在 Renderer 中保存业务状态（画布的 Y.Doc 镜像除外）。
- 每个读取 `ctx.remote.<命名空间>` 的界面插件都要在所在作用域声明 `remote.<命名空间>`（`inject` 导出或 `ctx.inject([...])`），否则运行时读取报错；`hua/scripts/verify-client-remotes.ts` 会检查。Remote 调用的实参个数须与声明一致，可选参数不用时传 `undefined`；生成的 Client 类型会拒绝省略。
- 媒体一律使用 `mediaStore.urlFor()` 返回的 URL，不传输 base64。
- 文案走 harness 的 i18n 字典（zh、en）；英文使用 sentence case。

### 2.5 日志与可观测性

- 使用 harness 的 logger；日志中不得出现密钥、完整的提示词包、用户媒体的路径以外的个人信息。
- 每次外部 AI 调用都在本地记录一条用量（模型、连接来源、耗时、结果、计费单位），供用量页面与问题排查使用。

## 3. 测试策略

| 层 | 工具 | 要求 |
|---|---|---|
| 单元测试 | vitest | 纯逻辑（编译器、ModelSpec 校验、状态机）覆盖率目标 90%；其余代码不设硬性门槛 |
| 契约测试 | vitest | 每个 Service Definition 有一套契约测试，fake 和真实 provider 都要通过 |
| Host 集成测试 | vitest + `@hua/test-support` | 临时 `HUA_HOME` + 真实 SQLite + mock HTTP 的模型厂商 |
| 重启测试 | 同上 | 持久化模块必须有（[05 §2](05-definition-of-done.md#2-模块级)） |
| Session 快照测试 | harness `test:snapshot` 机制 | 每个工具至少一条，覆盖模型看到的内容与卡片渲染 |
| UI 端到端 | Playwright（Electron） | 每个里程碑的演示脚本自动化（M1 开始） |
| 真实 API | 手动或夜间任务 | 需要密钥；每个 adapter 每周至少跑一次 |

模型厂商的 mock：每个 adapter 提供一个录制、回放的 HTTP fixture，CI 中不访问真实厂商。

<a id="ci"></a>
## 4. CI 检查

保留：typecheck、lint、单元测试、build:artifacts + build:check、Session 快照回放、`hua/scripts/verify-*`（品牌、依赖方向、迁移只能前进、Session 事件登记）。PR 快速检查在构建前验证桌面运行时闭包中每个包的 `files` 覆盖其 `exports` / `main` 的 `lib` 文件。

不作用于 `hua/` 的 harness 检查：每个文件 100% 覆盖率、README 契约与字数预算、双语配对、导出 JSDoc 完整性、website 构建。上游 `packages/` 中保留的包，在 M1 结束前再评估哪些 harness 检查需要继续保留。

## 5. 命名速查

| 对象 | 规则 | 示例 |
|---|---|---|
| 包 | `@hua/<name>`，消费者加 `tool-` 或 `ui-` 前缀 | `@hua/canvas`、`@hua/tool-canvas`、`@hua/ui-canvas` |
| ctx 键 | camelCase | `ctx.genTasks` |
| 事件 | `hua/<domain>/<event>` | `hua/task/updated` |
| 工具 | `<domain>_<verb>` | `canvas_add_nodes` |
| 错误码 | `HUA_<DOMAIN>_<REASON>` | `HUA_GEN_CONNECTION_MISSING` |
| 表 | `<module>_<entity>`（复数） | `gen_tasks` |
| 分支 | `<任务ID>/<简述>` | `CNV/apply-ops` |
