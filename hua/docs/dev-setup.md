# Hua 开发环境

## 工具链

开发环境固定使用 Node 24.22.3、pnpm 11.28.5。仓库根目录的 `.nvmrc` 与 `.node-version` 记录同一版本，`package.json` 的 `packageManager` 固定 pnpm。Electron 44.11.5 内置 Node 24.22.3，已在 Linux RunAsNode 下核验。

macOS、Linux 可使用 nvm 安装。共用开发机由 E1 维护默认版本；新开终端或会话需要重新加载 nvm，才能切换到新版本。

```bash
nvm install
nvm use
npm install --global pnpm@11.28.5
node --version
pnpm --version
```

Windows 使用 Node 24.22.3 的官方安装器或已安装的版本管理器，然后在 PowerShell 中运行 `npm install --global pnpm@11.28.5`。安装 Git 和适用于本机架构的 C++ 构建工具，后者供桌面原生模块使用。

## 隔离开发数据

在自己的克隆根目录执行以下命令。E1–E4 使用各自角色，共用开发机的数据与端口规则见 [15 开发环境](15-dev-environment.md)。

```bash
source hua/scripts/engineer-env.sh E1
```

Windows PowerShell 可在当前终端设置等价的隔离变量。以下示例使用 E1 的端口段，其他角色按 15 中的分配调整。

```powershell
$env:HUA_ROLE = 'E1'
$env:HUA_HOME = Join-Path $env:USERPROFILE '.hua-dev/E1'
$env:DSH_HOME = Join-Path $env:HUA_HOME 'dsh'
$env:DSH_DESKTOP_USER_DATA_DIR = Join-Path $env:HUA_HOME 'electron-user-data'
$env:DSH_DESKTOP_MAIN_INSPECT_PORT = '3127'
$env:DSH_DESKTOP_RENDERER_DEBUG_PORT = '3128'
$env:DSH_DESKTOP_HOST_INSPECT_PORT = '3129'
$env:HUA_MODEL_MODE = 'mock'
```

个人配置放在仓库外的角色环境文件，共用开发机使用 `~/pro/hua-mina/.hua-env/E1.env`，其他机器使用 `~/.config/hua/E1.env`。变量清单见 [env.example](env.example)。文件权限设为 600。

## 安装、构建与测试

```bash
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm install --frozen-lockfile
source hua/scripts/engineer-env.sh E1 >/dev/null && DSH_GATE_CONCURRENCY=2 pnpm run build
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm run test --maxWorkers=4
source hua/scripts/engineer-env.sh E1 >/dev/null && DSH_GATE_CONCURRENCY=2 pnpm run dev:desktop
```

上面的命令逐条加载角色环境，适用于每次执行都会新开 shell 的 AI 编程会话。共用开发机限制构建并发为 2、测试 worker 为 4。

Linux 无显示器时使用 `source hua/scripts/engineer-env.sh E1 >/dev/null && DSH_GATE_CONCURRENCY=2 xvfb-run -a pnpm run dev:desktop`。Linux 主机限制非特权 user namespace 时，Chromium 依赖 SUID 沙箱助手。若 Electron 报助手配置错误，由管理员将本机可信 Electron 安装中的 `chrome-sandbox` 设为 `root:root`、权限 `4755`。日常复用已构建产物可执行 `source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm run start:desktop`。`dev:desktop` 会先构建，首次需要下载 Electron 与桌面运行时。

开发阶段使用 mock。`HUA_MODEL_MODE=mock` 是 Hua 插件的装配约定，当前 harness 基线尚未提供 Hua mock profile，基线设置该变量本身不会生成模型响应。真实对话验收由产品负责人在灰度阶段完成。

当前验证结果、失败项与三平台覆盖情况见 [基线报告](baseline-report.md)。F2 接入与 F3 profile 完成后，将在本文补充 Hua 插件开发与启动步骤。

## 平台验收

F6 工作流接入后，每个 PR 会在 Linux runner 上运行检查和 xvfb 下的 Electron 冒烟测试。macOS、Windows 使用 GitHub 托管 runner，在手动触发、每晚定时和桌面打包相关 PR 上执行打包与冒烟，具体触发范围见 [15 开发环境](15-dev-environment.md)。产品负责人安装夜间未签名产物，进行人工交互与视觉验收。
