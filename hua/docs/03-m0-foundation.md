# 03 · M0 地基（第 1–2 周）

> 目标：两周后，任何工程师都能拉取 `main`，一条命令启动 Hua 品牌的桌面端；新增一个 Hua 插件有样板可抄；CI 守住质量；文档与协作流程开始运转。
> 验收清单见 [05 §M0](05-definition-of-done.md#m0)。

---

## 0. 原则

- **基线必须原样提交**：第一个提交是未经任何修改的 harness 快照，之后所有修改都可以 diff 出来。所以在基线提交之前，**不要往 harness 目录里写任何文件**（包括本文档集，它们在 F8 才迁入）。
- **先跑通，再修改**：每一步都以「构建、测试、启动通过」为前提，坏了就立即回退。
- **spike 只回答问题**：spike 的产出是一页结论文档 + 可丢弃的代码，不直接合入 `main`。

## 1. 任务列表

| ID | 任务 | 负责 | 估时 | 依赖 |
|---|---|---|---|---|
| F0 | 决策闭环（D2–D5） | 负责人 + 你 | W1 | — |
| F0.5 | 开工前：建立仓库基线（已完成本地部分）、迁入文档、放入 `.github/` 规范、推送到 GitHub | 负责人 | 1 天 | 你创建仓库 |
| F1 | 工具链与基线 | E1 | 1.5 天 | F0.5 |
| F2 | `hua/` 工作区接入 | E1 | 2 天 | F1 |
| F3 | hua profile 与 bundle | E1 | 1.5 天 | F2 |
| F4 | 桌面壳品牌化（含 `verify-brand`） | E1 | 3 天 | F3 |
| F5 | 第一轮瘦身 | E2 | 1 天 | F2 |
| F6 | CI | E1 | 2 天 | F2 |
| F7 | 基础库与插件样板 | 负责人、E2、E4 | 4 天 | F2 |
| F8 | 文档、规范与协作设施 | 负责人 | 2 天 | F1 |
| S1 | Spike：画布作为 main 面板 + Yjs 同步 + Tailwind 接入 | E3（负责人协助） | 5 天 | F2 |
| S2 | Spike：Host 媒体 HTTP 路由（Range） | E2 | 1.5 天 | F2 |
| S3 | Spike：SQLite 选型（node:sqlite + ORM 或查询构建器） | E2 | 1.5 天 | F1 |
| S4 | Spike：ffmpeg 分发方式 | E4 | 1 天 | — |
| S5 | Spike：恢复 Session 并唤醒 Agent 的 API | E4 | 1 天 | F3 |
| LOOP-0 | **M0 小闭环**（2026-12-13 产品负责人要求）：画布与云端各打通一条最小链路，见 §3 | B0 验收 | — | 下列三项 |
| CNV-M0 | 画布最小切片：CNV-1 + CNV-2 中的增改节点 + CNV-3 同步通道 + UI-CANVAS-1 外壳（能显示与拖动文本节点） | E3 | — | F7a、F7b |
| TOOL-M0 | `canvas_add_nodes`（先支持文本节点），Agent 修改带 Agent 标记 | E4 | — | F7d、CNV-M0 |
| CLD-0 | 云端最小服务与桌面登录：`cloud/api` 身份模块 + 浏览器授权登录 + 桌面端 `@hua/account` 最小版 | E1 | — | F4、F6 |

M0 负载（人日）：E1 ≈ 9（F1–F4、F6、`verify-brand`）；E2 ≈ 9（S2、S3、F5、F7b、F7c、MED 规格、规格）；E3 ≈ 10（S1、F7a、规格、读 mina 画布代码）；E4 ≈ 8（F7d、S4、S5、规格）；负责人（B0）只负责方向、工程走向与验收：F0.5、F8、评审与合并，不承担实现任务（2026-12-13 产品负责人决定）。F2 完成之前（约第 4 天），E2–E4 先读文档与 mina 代码，并在基线分支上做不依赖 `hua/` 工作区的 spike。

## 1.5 M0 小闭环（LOOP-0）

产品负责人要求画布与云端尽快开工，M0 以一个可演示的小闭环收尾（2026-12-13）。不加人手，在 E1–E4 内安排：

| 步骤 | 演示 | 负责 |
|---|---|---|
| 1 | 启动 Hua（Hua 品牌），主区域是画布，右侧是对话 | E1（F4）、E3 |
| 2 | 在对话中说「在画布上放一个写着『你好 Hua』的文本节点」：Agent 调用 `canvas_add_nodes`，节点出现并带 Agent 标记；人可以拖动和编辑 | E4、E3 |
| 3 | 退出并重启应用，节点仍在（SQLite 持久化） | E3 |
| 4 | 在设置中登录：系统浏览器打开授权页，用测试账号登录并授权设备（10 §4.1 的 PKCE 流程），桌面端显示账号与会员档位（M0 固定为 free） | E1 |
| 5 | 断开网络后，本地画布与对话照常工作；云端状态显示为离线 | E1、E3 |

**云端最小服务（CLD-0）的范围**：
- `cloud/api`：Bun + Hono + Drizzle（ADR-0010），从 `reference/mina/apps/api` 裁剪出身份模块（用户、设备、会话），只做 `POST /v1/auth/device`、`/v1/auth/token`、`/v1/auth/refresh`、`GET /v1/me` 和一个最小的授权网页。
- 接口先写进 `cloud/openapi/`（需要 B0 批准），再实现。
- 只在开发环境运行：服务跑在开发机上，连接已就绪的开发 PostgreSQL 与 Redis（连接串从 `~/.config/hua/E1.env` 读取，不进仓库）。公网部署等 D6 云厂商确定后再做。
- 桌面端 `@hua/account` 最小版：登录、显示账号、退出；refresh token 存入钥匙串（ADR-0006）；云端地址是 Config。
- 订阅、支付、网关、权益都不在 M0 范围内，按 M4 计划进行。

**顺序**：E1 先完成 F6、F4，再做 CLD-0，之后做 M1 的 MED-1；E3 的 CNV-M0 就是 M1 画布工作的前半段；E4 在 F7d 合并后做 TOOL-M0。

## 2. 任务细节

### F1 工具链与基线

1. 统一 Node 版本到 `^24.22.3`（当前机器上是 v24.13.0，**不满足要求**）；pnpm 使用 `11.28.5`（与 `packageManager` 字段一致）。在 `hua/docs/dev-setup.md` 中写明，并加入 `.nvmrc` / `.node-version`。
2. 基线已由 F0.5 建立：仓库第一个提交是 harness 0.2.3-alpha.4 快照原样，标签 `base/dsh-0.2.3-alpha.4`（硬分叉，ADR-0014）。
3. `pnpm install` → `pnpm run build` → `pnpm run test` → `pnpm run dev:desktop`，分别在 macOS、Windows、Linux 上执行，记录耗时与失败项。
4. 在基线上完成工具链统一与三平台验证，不修改基线提交本身。
5. 按 [12 GitHub 协作规范](12-github-conventions.md) 配置 `main` 的保护规则、`.github/`（提交模板、PR 模板、工程师登记、签名、审查规则、检查流水线）。
6. 产出：`hua/docs/baseline-report.md`（每个平台的执行结果、已知失败、耗时）。

**完成标准**：三个平台都能 `dev:desktop` 启动，并通过 API key 完成一次对话。

### F2 `hua/` 工作区接入

harness 的构建只扫描 `vendor/*` 和 `packages/*/*`（`tsdown.config.ts`、`.oxlintrc.json`、`tsconfig.base.json`），需要把 `hua/packages/*/*` 接进来：

1. `pnpm-workspace.yaml` 增加 `hua/packages/*/*`、`hua/bundle/*`。
2. `tsconfig.base.json` 增加 `@hua/*` → `./hua/packages/*/*/src` 的路径映射；新增 `hua/tsconfig.host.json` 和 `hua/tsconfig.client.json` 两个聚合配置，并引用到根配置。
3. `tsdown.config.ts` 的 glob 增加 `hua/packages/*/*/package.json`。
4. lint 配置覆盖 `hua/**`。
5. harness 的覆盖率门槛与 README 契约等检查**不作用于** `hua/`（`hua/` 有自己的检查，见 [06](06-engineering-standards.md#ci)）。

**完成标准**：一个空的 `@hua/hello`（Host 插件）和 `@hua/ui-hello`（Client 插件）能被 `build:artifacts` 构建，被 `typecheck` 检查。如果顶层目录方案受阻，按 [ADR-0002](adr/0002-hua-code-location.md) 的后备方案改为 `packages/hua-*`。

### F3 hua profile 与 bundle

1. 新建 `hua/bundle/hua-base`：以 harness 的 base + web-app bundle 为起点，
   - **停用**：`dsh-deepseek-account`、`dsh-deepseek-auth`、`dsh-llm-deepseek-account`、`dsh-remote-config`、`dsh-session-telemetry-otel`、`dsh-client-product-analytics`、`dsh-host-product-telemetry-otel`；
   - **保留**：`dsh-llm-deepseek-api-key`、`llm-pi-ai`（OpenAI 兼容等多种协议，作为 BYOK 的 LLM 来源）；
   - **插入**：`@hua/hello`（验证装配正确）。
2. 桌面端改为使用 `hua` profile（`$HUA_HOME/profiles/hua`）。
3. 用 `dsh --profile hua --dump-config` 检查最终的配置树，并保存为 `hua/docs/profile-tree.txt`，便于 review。

**完成标准**：桌面端以 hua profile 启动；`HUA_MODEL_MODE=mock` 时通过 BYOK 路径（`llm-pi-ai` 指向本地 `dsh-llm-mock-server`）完成一次对话；配置树中不再有上述 7 个插件。真实 API key 的对话由产品负责人在灰度阶段验证（15 §1.3）。完整的 BYOK 欢迎页在 F4 中完成。

### F4 桌面壳品牌化

| 项 | 位置 | 处理 |
|---|---|---|
| 产品名、appId、协议名 `dsh://` → `hua://` | `electron-builder.config.mjs`、`src/main.ts` 等 | 改为 D3 确定的值（未确定前用临时值） |
| 数据目录 `DSH_HOME` / `~/.dsh` | `src/paths.ts` 等 | 改为 `HUA_HOME` / `~/.hua`；Windows 默认 `%APPDATA%/Hua`，Harness 运行时数据写入 Hua 目录下的 `dsh/` |
| 界面文案（79 处「DeepSeek Harness」） | locale 文件、`src/` | 全部替换 |
| 图标、托盘图标 | `hua/brand/assets/` | 使用 M0 临时图标 |
| 自动更新、强制更新 | `brand.json`、`mandatory-update-policy.ts`（`/v1/client/update-policy`） | M0 先**关闭**，M5 接入自己的服务器 |
| 账号后端、内嵌平台页 | `account-backend.ts`、`platform-view.ts` | M0 关闭；M4 换成 Hua 账号 |
| 欢迎页 | 目前要求 DeepSeek 账号或官方 API key | 改为「配置任意模型密钥即可开始」 |
| 崩溃上报、遥测 | `crash-report.ts`、`operation-report*` | M0 关闭 |
| 管理 dsh 命令菜单 | `command-installation.ts` | M0 隐藏 |

新增检查 `hua/scripts/verify-brand.ts`：用户可见的 locale 文件和 `apps/desktop/src` 中不得出现 `DeepSeek`（允许名单：版权声明、第三方许可证、内部包名）。

**完成标准**：启动后看不到任何 DeepSeek 品牌；`~/.dsh` 不会被读写；`verify-brand` 通过。

### F5 第一轮瘦身

1. 删除桌面依赖闭包之外的 78 个包（清单由 `hua/scripts/closure.mjs` 生成并提交），以及 `python/`、`website/`、`apps/plugin-market-generator`；`apps/desktop-publisher` 在 M5 重新评估。
2. 每删一组就执行 `build` + `test`，失败就恢复该组并记录原因。
3. 闭包内的 59 个实验包暂时保留（base bundle 在用），F3 之后再逐个评估。

**完成标准**：构建、测试通过；`hua/docs/trim-log.md` 记录了删除了什么、为什么删、以及保留项的原因。

### F6 CI

| 检查 | 触发 | 说明 |
|---|---|---|
| install + typecheck + lint | 每个 PR | harness 与 hua 全量 |
| 单元测试 | 每个 PR | harness 现有测试 + hua 测试 |
| `hua/scripts/verify-*` | 每个 PR | 品牌、依赖方向、迁移只能前进、Session 事件登记 |
| build:artifacts + build:check | 每个 PR | |
| Session 快照回放 | 每个 PR | harness 的 `test:snapshot`（无需 key） |
| 未签名桌面包（mac arm64 / x64、win x64） | 每夜 + 手动 | 产物保留 14 天，供测试人员下载 |

关闭的 harness 检查（文档字数预算、双语配对、website、对 hua 的 100% 覆盖率等）列在 `hua/docs/ci-gates.md` 中，并逐条写明原因。

**完成标准**：`main` 分支受保护（要求 CI 通过 + 1 名 reviewer）；夜间构建产物可以下载并安装运行。

### F7 基础库与插件样板

| 产出 | 负责 | 内容 |
|---|---|---|
| `@hua/ids` | E3 | UUIDv7、品牌化 id 类型（`CanvasId`、`MediaObjectId`、`GenTaskId`…） |
| `@hua/contracts` | E3 | 跨模块共享的 zod schema：画布节点与边、PlanGraph、`@ref` 语法、任务状态。**直接从 mina `packages/contracts` 移植**（按需裁剪，去掉 PG 与多租户相关字段） |
| `@hua/db` | E2 | 基于 S3 的结论：连接、WAL、事务、按模块注册迁移、测试用临时库 |
| `@hua/test-support` | E1 | 临时 `HUA_HOME`、Host 装配辅助、各服务的 fake 注册方式 |
| **样板：一个完整的能力** | E4 | `@hua/sample-notes`（定义 + provider + 工具 + Remote Controller + Client 面板 + 工具卡片 + 测试 + README）。这是后续每个模块的模板，M1 结束后删除 |

**完成标准**：样板的端到端测试通过——Agent 调用 `notes_add`，面板上出现该条目；在面板上删除，Agent 再读取时看不到。

### F8 文档、规范与协作设施

1. 把本目录迁入 `hua/docs/`（基线提交之后）。
2. 编写 `hua/AGENTS.md`（同时供人和 AI 编程助手阅读）：从 [06](06-engineering-standards.md) 提炼出的一屏规则 + 链接。
3. 配置 `CODEOWNERS`、PR 模板、Issue 模板（缺陷 / 任务 / spike），建立看板（[04](04-collaboration.md)）。
4. 把 ADR-0001 至 0006 的状态改为「已接受」。

### S1 Spike：画布作为 main 面板 + Yjs 同步

需要回答的问题：

1. 能否用 `ctx.slots.inject('main', …)` 注册画布面板，同时把对话放到右栏或可停靠面板？如果不能，`ui-layout` 需要做哪些修改？
2. Yjs 的 sync 与 update 消息走 harness 的 connection 或 remote 通道是否可行（二进制、顺序、背压、重连）？如果不可行，在 Host 的 webserver 上单独开 WebSocket 路由，需要怎样复用 Desktop 的认证？
3. 1000 个节点时，React Flow 与 Yjs 同步的帧率和内存表现如何？

**产出**：`hua/docs/spikes/S1-canvas.md`，给出结论、推荐方案和风险，并据此确定 ADR-0003 的细节。

### S2 / S3 / S4

| Spike | 需要回答的问题 | 产出 |
|---|---|---|
| S2 媒体路由 | Host webserver 如何注册 `/hua/media/*`；Range 请求；认证（Desktop 凭据）；500MB 视频的拖动播放表现 | `spikes/S2-media-route.md` |
| S3 SQLite | `node:sqlite` 在 Electron RunAsNode 下是否可用；drizzle 与 kysely 对 `node:sqlite` 的支持情况；WAL 下并发读写的表现；迁移方案 | `spikes/S3-sqlite.md` + `@hua/db` 选型 |
| S4 ffmpeg | 随包分发（LGPL 构建，体积）还是首次使用时下载；签名与公证的影响；抽帧和尾帧的性能 | `spikes/S4-ffmpeg.md` |
