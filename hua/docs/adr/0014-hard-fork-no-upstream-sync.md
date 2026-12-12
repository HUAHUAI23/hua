# ADR-0014：硬分叉，不跟随官方仓库同步

- 状态：已接受（2026-12-12）
- 日期：2026-12-12
- 修订：ADR-0001 中「原样快照提交到 `upstream` 分支」「保留 cherry-pick 上游修复的能力」两项

## 背景

官方仓库 `github.com/deepseek-ai/deepseek-harness`（MIT 许可）仍处于 alpha 阶段，公开 API 不稳定（已有 20 份破坏性升级指南）。我们会删除大量包、替换品牌、深度修改桌面外壳；定期合并上游的成本会越来越高。

## 决定

1. 以本地快照 **deepseek-harness 0.2.3-alpha.4** 为起点做**硬分叉**，此后完全自主开发与维护，**不定期同步官方仓库**。
2. 仓库第一个提交是快照原样。经核对，快照对应官方仓库的提交 `da0d984253`（0.2.3-alpha.4 的发布合并），差异只有：没有官方的 `.github/` 目录；多了 `docs/user/develop/framework/harness-model.*` 与 `docs/architecture-walkthrough.zh.md` 几份说明文档。（`.gitignore` 取自官方仓库，用于排除构建产物），打标签 `base/dsh-0.2.3-alpha.4`。需要了解我们改了什么时，用 `git diff base/dsh-0.2.3-alpha.4 main`；不再维护 `UPSTREAM_PATCHES.md`。
3. 官方仓库只作为**参考**：发现严重的安全问题或关键缺陷时，可以人工阅读官方的修复并移植（提交信息写明 `Refs: dsh@<官方提交>`），但不建立 remote，不做合并。
4. 保留 MIT 义务：`LICENSE` 与 `THIRD_PARTY_NOTICES` 留在仓库中，安装包的「关于 → 开源许可」页面展示。
5. 修改分级（01 §7）继续保留，但理由从「减少合并冲突」改为「保持架构稳定」：核心层（cordis、core、session、Session 格式）的修改仍需要 ADR。

## 代价

- 官方之后的缺陷修复、新的模型 adapter、Electron 与 Node 的升级，都要我们自己完成；
- 我们需要真正掌握整个依赖闭包（约 62.6 万行），而不只是自己写的部分。

## 理由

- 合并一个快速变化的 alpha 上游，成本高于自己维护；
- 我们的方向（画布、创作链路、桌面产品）与上游的通用 Agent 方向差异会越来越大；
- 删除与重构不再受「以后要合并」的约束，瘦身可以更彻底。
