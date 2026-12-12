# STATUS（2026-W50，更新于 2026-12-12，B0：B0-claude）

> B0 每周一更新。每次开始工作前先读这一页。

## 1. 当前阶段

- 阶段：**M0 开工前准备**（M0 计划 2026-12-14 → 12-25）。
- 已完成（F0.5）：仓库基线（harness 0.2.3-alpha.4 硬分叉，标签 `base/dsh-0.2.3-alpha.4`）；设计文档迁入 `hua/docs/`；只读参考代码 `reference/mina`；`.github/` 协作规范与检查脚本；共用开发机隔离脚本。
- 下一步：四位工程师按入职提示词（`14-onboarding-prompts.md`）入职，开始 M0 任务。

## 2. 各工程块（M0 任务见 07-backlog.md）

| 块 | 负责人 | 本周 | 状态 |
|---|---|---|---|
| B1 + B2 | E1 | F1 工具链与基线 → F2 `hua/` 工作区（关键路径，目标第 4 天合入）→ F3 → F4 → F6 | 待入职 |
| B3 → B8 | E2 | S3 SQLite 选型 → F7b `@hua/db` → F7c → S2 → F5；GEN、TSK 规格 | 待入职 |
| B4 + B5 画布 | E3 | S1 画布面板 + Yjs 通道 + Tailwind；CNV、UI 规格 | 待入职 |
| B6 + B7 | E4 | F7d 样板能力、S4 ffmpeg、S5 唤醒 API；工具与事实规格 | 待入职 |
| B0 | B0-claude | F7a contracts/ids、`verify-brand`、MED 规格、评审与 M0 验收 | 进行中 |

## 3. 前三大风险

| 风险 | 影响 | 应对 | 负责人 |
|---|---|---|---|
| Node 版本低于要求（24.13.0 < 24.22.3） | 无法构建 | F1 第一件事升级 | E1 |
| `gh` 未安装，CI 未启用 | 无法开 PR、审查、跑检查 | 产品负责人安装并登录 `gh`，启用 GitHub Actions | 产品负责人 |
| 四人共用一台机器（16 核、25 GB） | 数据互相覆盖、构建抢资源 | `engineer-env.sh` 隔离；同一时间最多两人跑全量构建 | 全员 |

## 4. 等待产品负责人的事

- 安装并登录 `gh`；启用 GitHub Actions。
- 云端开发资源：提供 Redis 的连接信息（当前给的端口是 PostgreSQL）和对象存储的桶名。模型开发阶段用 mock，不需要 key。
- D5 会员档位与价格、D6 云厂商（见 11）。

## 5. 本周的重要决定

见 [DECISIONS.md](DECISIONS.md) 与 ADR 0001–0014。
