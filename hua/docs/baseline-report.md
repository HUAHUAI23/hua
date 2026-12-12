# F1 工具链与桌面基线

记录于 2026-12-12。Hua 基于 `base/dsh-0.2.3-alpha.4` 硬分叉。本次 Linux 验证使用接入 Hua 工作区前的代码、Ubuntu 24.04 x64、Node 24.22.3、pnpm 11.28.5、Electron 44.11.5。已核验 Electron RunAsNode 实际使用 Node 24.22.3。

| 平台 | 安装 | 构建 | 测试 | 桌面启动 |
| --- | --- | --- | --- | --- |
| Linux x64 | `pnpm install --frozen-lockfile` 通过，4.39 秒 | `build:artifacts` 八项通过。两次完整 `build` 被中断，完整结果待验证 | 全量执行被中断，期间已有失败，见下文 | `xvfb-run -a pnpm run dev:desktop` 用时 138.43 秒，退出码 1。构建产物和欢迎页生成后报 `unsupported target linux-x64` |
| macOS | 待执行 | 待执行 | 待执行 | 由 GitHub 托管 runner 验证 |
| Windows x64 | 待执行 | 待执行 | 待执行 | 由 GitHub 托管 runner 验证 |

Linux 桌面重试中，原生模块、Host Typert、Host 编译、Host 打包、桌面打包、Client 编译、Client 打包、Web 构建依次记录为通过，用时分别为 1.90、34.63、2.74、24.98、7.93、2.03、29.76、11.99 秒。桌面入口在第一个窗口打开前退出，尚未验证交互和对话。

全量测试中，`scripts/ci-workflow.spec.ts` 记录 94 项中 83 项失败。该套件检查的多份 harness 官方 workflow 文件未进入硬分叉快照。桌面 rollout、SQLite、超时等其他失败仍需逐项复现，当前没有完整测试统计。按 [开发指南](dev-setup.md) 在同一条命令内加载角色环境，并在共用机器限制构建和测试并发后复测。

macOS 和 Windows 的执行时机见 [开发环境 §1.4](15-dev-environment.md)。产品负责人安装夜间包进行人工视觉验收，开发阶段使用 mock。Linux 的桌面冒烟需要先解决开发启动目标检查，三平台的桌面启动和对话验收均待补充。
