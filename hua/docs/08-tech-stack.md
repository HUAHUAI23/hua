# 08 · 技术选型

> 技术选型的唯一记录。分三类：**A 已对齐**（继承自 harness 或 mina，两边一致或没有争议）；**B 冲突，需要拍板**（harness 与 mina 不一致）；**C 待 spike 验证**。
> 版本号取自 2026-12-12 两个仓库的 `package.json`。B 类每一项都给出建议方案，确认后改为「已定」，并在需要时补写 ADR。
>
> **2026-12-12 已定**：B1（Hua 包内允许 Tailwind，ADR-0008）、B2（文档与剧本使用 Plate）、B4（全部走 `ctx.llm`，ADR-0009）、B5（云端放在同一个仓库的 `cloud/`，ADR-0010）。B3、B6、B7、B8 按建议方案执行，有异议请在 M0 结束前提出。

---

## A. 已对齐

| 领域 | 选型 | 来源 | 说明 |
|---|---|---|---|
| 桌面外壳 | Electron 44 + electron-builder 26 + electron-updater 6 | harness | 两个进程：主进程 + Desktop Host（RunAsNode） |
| 运行时（桌面） | Node `^24.22.3`（Electron 内置 Node 与开发环境一致） | harness | 本机当前是 v24.13.0，需要升级 |
| 包管理（桌面仓库） | pnpm 11.28.5，workspace | harness | |
| 语言 | TypeScript 6（strict），ESM | 两边一致 | harness `^6.0.3`，mina `^6.0.2` |
| 插件框架 | Cordis（vendored）+ harness 插件体系 | harness | 能力 = 服务定义 + provider + 消费者 |
| Agent 运行时 | harness Agent Loop、Session、tools、jobs、interaction、subagent、skill、preset | harness | mina 的 agent-kernel 不移植 |
| UI 框架 | React 19 | 两边一致 | harness `^19.3.1`，mina `^19.2.4` → 统一使用 harness 的版本 |
| Host ↔ Client 通信 | harness `ctx.remote`（typert）+ session 事件流 | harness | |
| 数据校验 | zod 4 | 两边一致 | harness 4.6.6，mina `^4.3.6` → 统一为 4.6.x |
| 构建 | tsc + tsdown | harness | |
| Lint | oxlint | harness | |
| 单元测试（桌面） | vitest 4 | harness | mina 的 `bun:test` 测试在移植时改为 vitest（API 基本兼容） |
| 端到端测试 | Playwright（Electron 模式） | 两边一致 | |
| 画布 | `@xyflow/react` 12 + Yjs 13 + y-protocols | mina | harness 中没有，新增 |
| 图片处理 | sharp 0.35（图片缩略图、格式转换） | harness 已有 | 图片用 sharp，视频用 ffmpeg |
| 视频处理 | ffmpeg / ffprobe（子进程） | mina | 分发方式见 C4 |
| 列表虚拟化 | TanStack Virtual 3 | harness 已有 | |
| 主键 | UUIDv7 | 新定 | |
| 云端后端 | Bun 1.4 + Hono 4 + PostgreSQL + drizzle + pino | mina | 直接沿用 mina 后端的技术栈 |

---

## B. 冲突，需要拍板

### B1 UI 样式体系 ✅ 已定：方案 ②

| | harness | mina |
|---|---|---|
| 方案 | CSS Modules + clsx + `--dsw-*` 主题 token；**规范明确禁止 Tailwind 和组件库**（`docs/web-styling.md`） | Tailwind 4 + radix-ui / base-ui + cva（类 shadcn 体系） |
| 体量 | 外壳全部是这套 | 需要移植的 UI 约 7.8 万行，全部基于 Tailwind |

| 方案 | 优点 | 缺点 |
|---|---|---|
| ① 遵守 harness：把 mina UI 改写为 CSS Modules | 风格统一；完全复用 harness 主题（明暗、macOS 毛玻璃等） | 7.8 万行 UI 的样式全部重写，M2 和 M3 预计各多出 2–4 周 |
| **② Hua 包内允许 Tailwind（建议）** | mina UI 可以基本原样移植；进度最快 | 同一个应用中有两套样式体系；需要做 token 映射，保证视觉一致 |

**建议 ②，并附带约束**：
- 只有 `hua/packages/client/*` 可以使用 Tailwind 4；harness 外壳不动；
- Tailwind 的主题变量**映射到 harness 的 `--dsw-alias-*` 语义 token**（颜色、圆角、阴影、字体），使明暗主题自动跟随；禁止在 Hua 中写颜色字面量；
- 开启 harness 的包级样式隔离（`ui-renderer` 已支持），防止 Tailwind 的 preflight 影响外壳；
- 组件优先复用 harness `ui-primitives`；`ui-primitives` 中没有的，才使用 base-ui（不使用 radix，避免两套无头组件库并存）。

### B2 文档编辑器 ✅ 已定：Plate

| harness | mina |
|---|---|
| lexical 0.49（对话输入框） | Plate 53（基于 Slate；`packages/editor`，剧本工作台的 UI 都基于它，约 2.5 万行） |

**建议**：Hua 的文档编辑器和剧本工作台**使用 Plate**（随 mina 代码一起移植）；对话输入框继续使用 harness 的 lexical。两个编辑器各管各的范围，桌面端对 bundle 体积不敏感。

### B3 前端数据层（按建议执行）

| harness | mina |
|---|---|
| 自有 store 原语（`client/store`）+ zustand 4.5 | TanStack Query 5 + zustand 5 + immer |

**建议**：
- 服务端状态（Host 数据）：**TanStack Query 5**，用 `ctx.remote` 作为 queryFn，用领域事件触发失效（mina 的画布代码已经按这种方式编写）；
- 画布：Y.Doc 镜像是唯一的数据来源，不放进任何 store；
- 本地 UI 状态：React state 优先，确实需要时使用 zustand 5（Hua 包自己的依赖，与 harness 的 4.5 互不影响）。

### B4 LLM 调用层 ✅ 已定：全部走 `ctx.llm`

| harness | mina |
|---|---|
| `ctx.llm` + adapter（`llm-pi-ai` 等），调用写入 Session、统一的流式词汇 | Vercel AI SDK 6（`ai` + `@ai-sdk/openai-compatible`），在 agent 模块中有 14 个文件使用 |

**建议：桌面端不引入 AI SDK，所有 LLM 调用都走 `ctx.llm`**。
- 理由：BYOK 连接、用量统计、取消、重试、可观测性都集中在一处；Agent 的调用必须写入 Session。
- 移植方法：B7 编写一个兼容层，用 `ctx.llm` 实现 mina 的 `streamChainText` 签名，链的代码基本不需要修改。
- 云端网关是纯代理，同样不需要 AI SDK。

### B5 云端代码放在哪里、如何共享代码 ✅ 已定：同一个仓库

| 事实 | 影响 |
|---|---|
| 桌面使用 Node + pnpm；云端（来自 mina）使用 Bun + bun workspace | 两边要共享 `contracts` 和厂商 caller（`api-formats`） |
| 需要移植的 mina 模块中很少使用 Bun 专有 API（tasks、ai-routing、media 等模块为 0 处；agent、series 等模块各 1–2 处） | 共享代码保持运行时中立是可行的 |

| 方案 | 说明 |
|---|---|
| **① 同一个仓库（建议）** | 云端放在 fork 仓库的 `cloud/` 目录中，由 pnpm 管理依赖，**运行时仍然是 Bun**（Bun 可以直接运行 pnpm 安装的依赖）；共享包直接通过 workspace 引用；独立部署 |
| ② 独立仓库 | 共享包需要发布到私有 npm 源，或者使用 git submodule；版本同步成本高 |

**建议 ①**，并规定：共享包（`@hua/contracts`、`@hua/ids`、`@hua/provider-callers`）**禁止使用 Node 或 Bun 专有 API**，需要网络和文件能力时通过参数注入。



### B6 国际化（按建议执行）

| harness | mina |
|---|---|
| 类型化字典 + `t`；`verify-client-ui-i18n` 检查硬编码文案 | paraglide-js（编译式） |

**建议**：Hua 的 UI 使用 **harness 的字典体系**（与外壳一致，切换语言时整个应用同步）；用一个转换脚本把 mina 的 paraglide 消息转换为 harness 字典格式。提示词的语言处理（locale → 语言名）属于链的逻辑，保持不变。

### B7 工具参数 schema（按建议执行）

| harness | mina |
|---|---|
| 工具参数使用 harness 自己的 `ParameterSchemaSpec`（PTC 模式的类型生成依赖它） | 工具参数使用 zod |

**建议**：工具参数使用 **harness `ParameterSchemaSpec`**（否则无法享受 harness 的参数校验、PTC 类型生成和 schema 投影）；领域数据（contracts）使用 zod；服务边界上用 zod 做校验。移植 mina 工具时，参数定义需要改写，这部分工作量不大（mina 的 production 包约 2,500 行）。

### B8 图标（按建议执行）

| harness | mina |
|---|---|
| `ui-primitives` 自带图标 | lucide-react |

**建议**：外壳不动；Hua 包允许使用 lucide-react（图标数量多，mina 代码可以直接移植），颜色与尺寸跟随主题 token。

---

## C. 待 spike 验证

| # | 问题 | 倾向 | 验证 | 负责 |
|---|---|---|---|---|
| C1 | 本地 SQLite 的查询层 | ✅ 已定（S3）：`node:sqlite` + **Kysely 0.29.9**，Kysely 只编译 SQL，由 `@hua/db` 用 `DatabaseSync` 同步执行（drizzle 0.45.4 没有 `node-sqlite` 驱动，`sqlite-proxy` 的事务只能是 Promise）；见 [spikes/S3](spikes/S3-sqlite.md) | S3 | B2 |
| C2 | Yjs 同步通道 | 优先走 harness connection；不行就单独开 WebSocket 路由 | S1 | B4 + B5 |
| C3 | 画布为主的布局 | 先尝试 `ctx.slots.inject('main')`；不行就替换 `ui-layout` | S1 | B5 |
| C4 | ffmpeg 分发 | ✅ 已定（S4）：随安装包分发固定版本的 LGPL shared 构建（`extraResources/ffmpeg/<platform>-<arch>/`），由 `ctx.ffmpeg` 的 Config 显式给出路径，不回退到系统 PATH；见 [spikes/S4](spikes/S4-ffmpeg.md) | S4 | B1 |
| C5 | 钥匙串实现 | Host 通过 IPC 请求主进程使用 `safeStorage`（不需要原生模块） | M2 初 | B1 |
| C6 | Tailwind 4 在 harness client 构建链中的接入（tsdown 的 client preset、包级样式隔离） | 前提是 B1 选择方案 ② | M0 末（与 S1 一起） | B5 |
| C7 | 恢复 Session 并唤醒 Agent 的 harness API | ✅ 已定（S5）：`ctx.sessionController.resolveAgent()` 恢复，idle 用 `followup()`、运行中用 `inject()`；任务完成通知以 `gen_tasks` 加投递收据为事实来源；见 [spikes/S5](spikes/S5-session-wake.md) | M1 初 | B6 |

---

## 对其他文档的影响（已于 2026-12-12 同步修改）

| 决定 | 需要修改的文档 |
|---|---|
| B1 样式方案 ② | `06-engineering-standards.md` §2.4；`engineering/B5` §5.7 与 §7 |
| B4 不引入 AI SDK | `engineering/B7` §5.4（兼容层）、§7 |
| B5 云端放在同一个仓库 | `01-architecture.md` §2（增加 `cloud/`）、`engineering/B8` §3 |
| B7 工具参数使用 ParameterSchemaSpec | `engineering/B6` §5.2 |
