# B1 · 平台与桌面工程

## 1. 定位与能力要求

**定位**：让 Hua 成为一个可以构建、运行、测试、发布和升级的桌面产品。B1 不做业务功能，但所有块都跑在 B1 搭的轨道上。

**能力要求**：Electron（主进程、preload、打包、签名、公证、自动更新）、Node 与 pnpm monorepo、TypeScript 构建工具（tsc、tsdown）、CI（GitHub Actions 或同类）、跨平台（macOS、Windows）问题排查。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| 基线维护：硬分叉基线（ADR-0014）、依赖与 Electron / Node 升级、必要时人工移植官方安全修复 | 业务服务（B2–B7） |
| `hua/` 接入构建、类型检查、lint、测试 | 云端更新服务器的服务端（B8 提供接口，B1 负责客户端与发布流水线） |
| `hua` profile 与 `hua-base` bundle、功能开关 | |
| 桌面壳品牌化、数据目录、欢迎页（BYOK 引导页的外壳） | 欢迎页中模型配置表单的内容（B3 + B5） |
| CI、夜间构建、发布流水线、签名与公证 | |
| 自动更新客户端、强制更新策略客户端 | |
| `ctx.credentials` 钥匙串 provider | |
| `ctx.ffmpeg`（二进制分发、路径解析、版本校验） | 用 ffmpeg 做什么（B2） |
| 崩溃上报、日志收集（用户同意后） | |
| 端到端测试框架（Playwright + Electron）、演示脚本自动化 | 各块自己的单元测试和集成测试 |
| 瘦身（删除不需要的上游包）、开发环境文档 | |

## 3. 交付的包与文件

| 产出 | 位置 |
|---|---|
| 构建接入配置 | `pnpm-workspace.yaml`、`tsconfig.base.json`、`tsdown.config.ts`、`.oxlintrc.json`（基线文件） |
| 品牌配置的单一来源 | `hua/brand/brand.json` + `hua/brand/assets/`（图标、托盘图标、安装器图片） |
| profile 与 bundle | `hua/profiles/hua/`、`hua/bundle/hua-base/` |
| 钥匙串凭据 | `@hua/credentials-keychain` |
| ffmpeg | `@hua/ffmpeg`（`ctx.ffmpeg`） |
| 端到端测试 | `hua/e2e/`（Playwright 配置、Electron 启动夹具、演示脚本） |
| Hua 检查脚本 | `hua/scripts/verify-brand.ts`、`verify-deps.ts`、`verify-migrations.ts`、`closure.mjs` |
| CI | `.github/workflows/hua-*.yml` |

## 4. 架构

```text
hua/brand/brand.json ──┬──▶ electron-builder 配置（productName、appId、协议、图标）
                          ├──▶ apps/desktop/src（窗口标题、菜单、托盘、关于面板）
                          └──▶ locale 字典中的 {product} 占位符

Electron 主进程 ──(私有 Node IPC)──▶ Desktop Host（RunAsNode）
   ├─ safeStorage 加解密            ◀── @hua/credentials-keychain（Host 侧 provider，经 IPC 请求主进程）
   ├─ electron-updater（自有 CDN）  ◀── B8 更新策略 API
   └─ 崩溃上报（用户同意后开启）

$HUA_HOME/profiles/hua ── hua-base bundle ──▶ harness 插件（去掉 DeepSeek 专属插件）+ @hua/* 插件
```

## 5. 关键设计

### 5.1 让基线代码的改动面最小

- **品牌集中在一个文件**：上游代码中散落的产品名、appId、协议、目录名，统一改为从 `brand.json` 读取（一次性改动）。以后改名只需要改一个文件。
- **能替换的不修改**：账号、遥测、远程配置等插件，在 bundle 中停用并用 Hua 插件替换；只有 Electron 壳内部写死的端点（例如强制更新策略、账号后端、内嵌平台页）才改源码。
- **不同步上游**（ADR-0014）：改动面最小的目的是保持架构稳定、便于理解；查看全部改动用 `git diff base/dsh-0.2.3-alpha.4 main`。官方仓库只作参考，严重安全问题人工移植。

### 5.2 profile 与功能开关

- `hua-base/cordis.patch.yml` = harness base + web-app 中保留的插件 + Hua 插件。
- **未完成的功能**用 `disabled: true` 关闭，可以通过开发者 overlay（`--patch dev.yml`）打开，不需要长期保留分支。
- 每次发版生成 `--dump-config` 输出并存档，作为该版本的插件清单。

### 5.3 数据目录与多实例

- `HUA_HOME` 默认 `~/.hua`（Windows 下使用 `%APPDATA%\Hua`），绝不读写 `~/.dsh`，以免与已安装的 DeepSeek Harness 冲突。
- 沿用 harness 的单实例锁（按 `userData` 目录区分的进程锁）：第二个实例只负责唤起已有窗口。

### 5.4 钥匙串凭据 provider

- Host 运行在 Electron RunAsNode 子进程中，**无法直接调用 `safeStorage`**（它只能在主进程中使用）。
- 方案 A（推荐）：Host 侧 provider 通过已有的私有 Node IPC，请求主进程使用 `safeStorage` 加密和解密；密文存放在 `$HUA_HOME/credentials.enc`。不需要原生模块。
- 方案 B：在 Host 中使用原生钥匙串库。需要处理原生模块的 ABI、签名与公证，作为后备方案。
- 对上实现 harness 的 `ctx.credentials` 服务定义，替换 `credentials-local`；UI 只能拿到掩码后的预览，永远拿不到明文。

### 5.5 ffmpeg

- S4 决定分发方式：随包分发 LGPL 构建（动态链接，体积约 30–80MB），或者首次使用时下载并校验 sha256。
- `ctx.ffmpeg` 提供：`resolve(): { ffmpeg, ffprobe, version }`、`run(args, { signal, timeoutMs, niceness })`（通过 harness 的 `ctx.subprocess` 启动，支持取消，限制线程数，降低进程优先级）。
- macOS 公证要求所有随包的可执行文件都经过签名，ffmpeg 二进制也要签名。

### 5.6 更新

- M0 通过 `brand.json` 关闭自动更新与强制更新。
- 客户端：electron-updater 使用 generic provider，指向自有 CDN；支持 stable 和 beta 两个渠道。
- 强制更新策略：调用 B8 的 `GET /v1/client/update-policy`（替换上游写死的端点）。
- 退出与更新前的「有任务在跑」确认框，沿用 harness 已有的实现；B3 的 genTasks 需要把运行中的任务上报给它（接口：harness 的 `workspace/session-activity` 或等价机制，M2 确定）。

### 5.7 CI 与质量检查

| 流水线 | 内容 | 时长目标 |
|---|---|---|
| PR | install（带缓存）、typecheck、lint、单元测试、`build:artifacts` + `build:check`、Session 快照回放、`hua/scripts/verify-*` | < 15 分钟 |
| 夜间 | 以上全部 + 未签名安装包（mac arm64 / x64、win x64）+ 端到端演示脚本 | < 60 分钟 |
| 发布 | 签名、公证、上传 CDN、生成更新清单 | — |

Hua 检查脚本：
- `verify-brand`：用户可见的文案和 `apps/desktop/src` 中不得出现 DeepSeek（白名单：版权声明、许可证、内部包名）；
- `verify-deps`：执行 [01 §3](../01-architecture.md#3-分层与依赖规则) 的依赖方向规则；
- `verify-migrations`：已经发布的迁移不得修改，版本号单调递增。

### 5.8 端到端测试框架

- Playwright 的 `_electron.launch` 启动打包后的应用；每个用例使用独立的临时 `HUA_HOME`。
- 模型厂商通过本地 mock 服务器回放录制好的响应（B3 提供 fixture 格式），CI 中不访问外网。
- 提供夹具：`withApp()`、`configureByok()`、`openCanvas()`、`chat(text)`、`waitForNode()`。

## 6. 对外接口

| 提供 | 消费方 |
|---|---|
| hua profile 装配方式：新插件如何加入 bundle、如何设置默认关闭 | 全部 |
| `ctx.credentials`（钥匙串实现） | B3（BYOK 密钥）、B8（刷新 token） |
| `ctx.ffmpeg` | B2 |
| 端到端测试夹具 | 全部（编写演示脚本） |
| CI 与夜间构建产物 | 全部 |

| 依赖 | 来自 |
|---|---|
| 产品名、appId、证书、域名（D3、D4） | 产品负责人 |
| 更新策略 API | B8 |

## 7. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0 | F1–F6（[03](../03-m0-foundation.md)）：基线、构建接入、profile、品牌化、瘦身、CI；S4 ffmpeg 结论 |
| M1 | 端到端测试框架 + 「画一只猫」演示脚本自动化；第二轮瘦身评估（实验包） |
| M2 | 钥匙串 provider；`ctx.ffmpeg`；夜间安装包可供内部试用；「三镜头」演示脚本自动化 |
| M3 | 崩溃上报；更新策略接入 B8（开发阶段只提示新版本，不自动安装） |
| 公开发布前 | 签名、公证、自动更新（D4：开发阶段不签名） |
| M5 | 发布流水线、beta 渠道、安装器打磨 |

## 8. 验收标准

- 新机器上按 `dev-setup.md` 操作，30 分钟内启动开发版；
- `main` 的 PR 流水线 < 15 分钟，稳定通过（不稳定测试每周清零）；
- 核心层（cordis、core、session）的每处改动都有对应的 ADR；
- 安装包中没有 DeepSeek 品牌，`verify-brand` 通过；
- 密钥明文不出现在磁盘、日志和 Renderer 中（有专门的测试检查）；
- 签名后的安装包在干净的 macOS 和 Windows 上不触发系统的安全警告。

## 9. 风险

| 风险 | 应对 |
|---|---|
| harness 构建体系复杂，`hua/` 接入可能踩坑 | ADR-0002 的后备方案：改为放在 `packages/hua-*` |
| 签名与公证流程耗时 | 公开发布前 6 周申请证书（D4），先在 beta 渠道上演练 |
| 不同步上游后，依赖与 Electron、Node 的升级全靠自己 | 每季度做一次依赖升级；安全公告由 E1 跟踪 |
