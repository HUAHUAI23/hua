# STATUS（2026-W50，更新于 2026-12-12，B0：B0-claude）

> B0 每周一更新。每次开始工作前先读这一页。

## 1. 当前阶段

- 阶段：**M0 进行中**（计划 2026-12-14 → 12-25，工程师 12-12 提前入职）。
- 已完成（F0.5）：仓库基线（harness 0.2.3-alpha.4 硬分叉，标签 `base/dsh-0.2.3-alpha.4`）；设计文档迁入 `hua/docs/`；只读参考代码 `reference/mina`；`.github/` 协作规范与检查脚本；共用开发机隔离脚本。
- 四位工程师（Codex 会话）已入职并登记签名（ONB-E1…E4 已合并）。B0 以每 30 分钟一次的巡检循环审查 PR、回复 `b0` Issue（13 §1.3）。

## 2. 各工程块（M0 任务见 07-backlog.md）

| 块 | 负责人 | 本周 | 状态 |
|---|---|---|---|
| B1 + B2 | E1 | F1 工具链与基线 → F2 `hua/` 工作区（关键路径，目标第 4 天合入）→ F3 → F4 → F6 | 进行中 |
| B3 → B8 | E2 | S3 SQLite 选型 → F7b `@hua/db` → F7c → S2 → F5；GEN、TSK 规格 | 进行中 |
| B4 + B5 画布 | E3 | S1 画布面板 + Yjs 通道 + Tailwind；CNV、UI 规格 | 进行中 |
| B6 + B7 | E4 | F7d 样板能力、S4 ffmpeg、S5 唤醒 API；工具与事实规格 | 进行中 |
| B0 | B0-claude | F7a contracts/ids、`verify-brand`、MED 规格、评审与 M0 验收 | 进行中 |

## 3. 前三大风险

| 风险 | 影响 | 应对 | 负责人 |
|---|---|---|---|
| F2（hua 工作区）是关键路径 | E2 的 F7b、E4 的 F7d 等它 | F1、F2 的 PR 优先审查 | E1、B0 |
| Actions 分钟数有限（macOS 10 倍计费） | macOS、Windows 验证跑不起 | 每个 PR 只跑 Linux；macOS、Windows 手动与每晚运行（15 §1.4） | E1 |
| 四人共用一台机器（16 核、25 GB） | 数据互相覆盖、构建抢资源 | `engineer-env.sh` 隔离；同一时间最多两人跑全量构建 | 全员 |

## 3.5 B0 会话交接要点（2026-12-12，B0 会话从 ~/pro/hua 迁到 ~/pro/hua-mina/hua）

- 新会话按 13 §1.3「日常重启 B0」启动巡检循环。
- 待跟进：PR #12（F1）仍为 Draft，等 E1 按 PR 评论 `rebase --onto` 并转为 Ready；F2 随后叠加在 F1 之上。
- 已回复：Issue #1（S1）关于评审方式与 Yjs base64 传输；等 E3 的 S1 Draft PR。
- 等 PR：E2 的 S3（Issue #10，结论已写好，需补验证脚本）、E4 的 S4（Issue #14）。
- 远程上已合并的登记分支（`e1/GH-3-…`、`e2/onboarding-signing`、`e3/GH-2-…`、`e4/GH-4-…`）在 E1 完成 F1 rebase 后可以删除。
- B0 的提交目前不签名（B0 直接推送 `main`，不经过 commit-check）；engineers.yml 中 B0 的 signing_key 为空。

## 4. 等待产品负责人的事

- 云端开发资源已就绪（PG、Redis、对象存储，见 ACCESS）。模型开发阶段用 mock，不需要 key。
- D5 会员档位与价格、D6 云厂商（见 11）。
- 可选：升级 GitHub Pro 以启用分支保护（目前靠「只有 B0 合并」的规则约束）。
- staging 上线前：更换已在聊天中出现过的 PG、Redis、对象存储密码。

## 5. 本周的重要决定

见 [DECISIONS.md](DECISIONS.md) 与 ADR 0001–0014。
