# DECISIONS：小的技术决定

> 一行一条，按日期倒序。不可轻易回退的决定写 ADR（`adr/`），需要产品负责人拍板的写在 [11](11-decisions.md)。
> 群聊或会议中得出的结论，24 小时内记到这里。

| 日期 | 决定 | 原因 | 谁定的 |
|---|---|---|---|
| 2026-12-12 | macOS、Windows 验证用 GitHub 托管 runner，只在手动、每晚和桌面打包相关 PR 上运行；每个 PR 只跑 Linux | 没有专用测试机；节省 Actions 分钟数 | B0 |
| 2026-12-12 | AI 编程会话通过各克隆的 `.claude/settings.local.json` 中的 `env` 隔离数据目录与端口 | 会话的每条命令都在新 shell 中执行，`source` 不会保留 | B0 |
| 2026-12-12 | 开发阶段只用 mock 模型（对话、生图、生视频），默认 `HUA_MODEL_MODE=mock`；灰度时由产品负责人用真实 key 测试 | 控制成本、测试稳定可重复 | 产品负责人 |
| 2026-12-12 | 环境文件放在 `~/pro/hua-mina/.hua-env/`（700/600），云端开发资源用 Sealos 杭州 | 所有工程都在这台服务器上 | 产品负责人 |
| 2026-12-12 | 共用开发机上每人用 `hua/scripts/engineer-env.sh <角色>` 隔离 `DSH_HOME`、`HUA_HOME` 与端口段（B0 30xx、E1 31xx … E4 34xx） | 四人共用同一系统用户，避免数据互相覆盖、端口冲突 | B0 |
| 2026-12-12 | mina 参考代码直接存放在 `reference/mina/`（2026-12-11 确定版本），不使用子模块，不关联 mina 的 GitHub | 产品负责人要求不操作 mina 仓库；工程师克隆一个仓库即可阅读 | 产品负责人 |
| 2026-12-12 | 根目录 `AGENTS.md` 顶部增加 hua 说明；流程规则以 `hua/AGENTS.md` 为准 | AI 编程助手会自动读取根目录的 `CLAUDE.md`（指向 `AGENTS.md`），避免套用 harness 的流程规则 | B0 |
