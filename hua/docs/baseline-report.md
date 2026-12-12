# F1 工具链与桌面基线

记录于 2026-12-12。Hua 基于 `base/dsh-0.2.3-alpha.4` 硬分叉。本次 Linux 验证使用接入 Hua 工作区前的代码、Ubuntu 24.04 x64、Node 24.22.3、pnpm 11.28.5、Electron 44.11.5。已核验 Electron RunAsNode 实际使用 Node 24.22.3。

| 平台 | 安装 | 构建 | 测试 | 桌面启动 |
| --- | --- | --- | --- | --- |
| Linux x64 | `pnpm install --frozen-lockfile` 通过，4.39 秒 | F2 合入后的 `dev:desktop` 中，`build:artifacts` 八项通过，106.88 秒；Desktop 与欢迎页构建通过 | F1b 三个聚焦测试文件 23 项通过；M0 全量测试仍有 F1 报告的未复现失败 | `xvfb-run -a pnpm run dev:desktop` 在 202.32 秒时打开可见窗口；Linux primary runtime 与 Office 文档冒烟通过，Host inspector 端口 3129 启动 |
| macOS | 待执行 | 待执行 | 待执行 | 由 GitHub 托管 runner 验证 |
| Windows x64 | 待执行 | 待执行 | 待执行 | 由 GitHub 托管 runner 验证 |

F1 初始 Linux 桌面尝试在第一个窗口打开前报 `unsupported target linux-x64`。F1b 加入仅供开发启动使用的 Linux x64 目标后，Electron 使用启用的 Chromium 沙箱启动并显示窗口。当前 checkout 的 Electron `chrome-sandbox` 需要属主 `root:root`、权限 `4755`；本机通过设置该安装文件属性恢复沙箱启动。

全量测试中，`scripts/ci-workflow.spec.ts` 记录 94 项中 83 项失败。该套件检查的多份 harness 官方 workflow 文件未进入硬分叉快照。桌面 rollout、SQLite、超时等其他失败仍需逐项复现，当前没有完整测试统计。按 [开发指南](dev-setup.md) 在同一条命令内加载角色环境，并在共用机器限制构建和测试并发后复测。

F1b 本地启动没有加载有效的模型 profile，因此未执行对话验收。F3 增加 Hua profile 和 mock 后复测对话。F6 接入 PR 级 Linux 冒烟与 macOS、Windows 托管 runner；产品负责人安装夜间包进行人工视觉验收。
