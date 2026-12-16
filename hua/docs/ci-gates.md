# Hua CI 检查

每个 PR 在 Linux 上用仓库锁定的 Node 和 pnpm 安装依赖，执行产物构建、聚合类型检查、lint、基于 PR base SHA 选出的相关单元测试和 `hua/scripts/verify-*`。main 推送触发的全量检查只保留最新一次，每天 02:53 UTC 的定时检查独立运行。两者都执行全量单元测试、Session 快照回放以及 xvfb 下的桌面启动冒烟。这些结果由 B0 巡检跟进。

未签名打包每天 02:23 UTC 运行，也支持手动触发。PR 触发范围见[开发环境 §1.4](15-dev-environment.md)。macOS arm64 用 macos-latest，macOS x64 用 macos-15-intel，Windows x64 用 windows-latest。打包命令包含已组装应用的 runtime smoke，成功后上传安装包，保留 14 天。产品负责人下载夜间包并手动信任，执行交互与视觉验收。

| 省略的 harness 检查 | 原因 |
| --- | --- |
| 文档字数预算、双语配对 | Hua 文档以中文维护，按 Hua 文档规范审查。 |
| 旧工作流测试 | 保留原测试文件。Hua CI 排除旧 CI 工作流测试文件，旧工作流未随硬分叉迁入。 |
| 网站构建 | M0 的交付目标是桌面应用。 |
| 每文件 100% 覆盖率 | Hua 的检查以变更相关的单元、契约和冒烟测试为主。 |
| 真实模型 API、发布签名、公证 | 开发阶段使用 mock，发行签名与公证在 M5 接入。 |

仓库已公开，标准 GitHub runner 不再受原私有仓库的 Actions 分钟数预算限制。Linux `ci` 作业按 PR 编号取消旧运行，执行全仓库类型检查，并与打包作业统一使用独立的 `CI` 角色环境，避免占用工程师的目录和端口。团队共用 GitHub 管理员账号，合并由工程师互审流程约束，审查人核对 `ci`、`commit-check`、`review-gate` 全部通过后 squash 合并，方向性路径还需 B0 批准。
