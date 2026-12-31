# Hua 设计文档

> 本地优先的 AI 视频创作桌面客户端：以 deepseek-harness 为底座（原地 fork），融合 mina 的画布、资产、生成、流程与剧本能力。
> 本目录在 M0 的 F8 阶段迁入 fork 仓库的 `hua/docs/`。迁入之前，**不要往 harness 目录里写文件**（基线必须是原样快照）。

> 规则入口：[hua/AGENTS.md](../AGENTS.md)（AI 编程助手经根目录 CLAUDE.md 自动读取）。

## 阅读顺序

| 文件 | 内容 | 读者 |
|---|---|---|
| **[engineering/](engineering/README.md)** | **工程设计：按工程能力划分的 8 个工程块（B1–B8）——分工的权威依据**。每块一份文档，可以直接交给负责人 | 全员；各块负责人重点读自己的块 |
| [00-master-plan](00-master-plan.md) | 目标、原则、八大步骤、里程碑排期、团队分工、决策项与风险 | 全员（第一份必读） |
| [01-architecture](01-architecture.md) | 进程模型、仓库布局、分层与依赖规则、服务目录、通信与数据布局、对上游代码的修改分级 | 全员 |
| [02-module-breakdown](02-module-breakdown.md) | 模块级明细与 M1 接口草案（块级分工以 engineering/ 为准） | 全员 |
| [03-m0-foundation](03-m0-foundation.md) | 地基阶段的任务细节与 spike | E1 + 全员 |
| [04-collaboration](04-collaboration.md) | 角色、模块生命周期、分支与 PR、节奏、看板、文档位置、入职 | 全员 |
| [05-definition-of-done](05-definition-of-done.md) | PR、模块、里程碑三级完成标准；M0 验收清单；M1 与 M2 演示脚本 | 全员 |
| [06-engineering-standards](06-engineering-standards.md) | `hua/` 代码规范、测试策略、CI、命名 | 全员 |
| [07-backlog](07-backlog.md) | M0–M2 任务卡片 | 全员 |
| [08-tech-stack](08-tech-stack.md) | 技术选型：已对齐 / 冲突待拍板 / 待 spike 验证 | 全员 |
| [09-data-placement](09-data-placement.md) | **数据归属（定稿）**：本地是事实来源（画布存储方式、SQLite 与文件的分工）；付费云空间做持续备份；云端账户只存身份与钱 | 全员 |
| [10-cloud-architecture](10-cloud-architecture.md) | **云端技术架构（定稿）**：服务拓扑、技术栈、数据库设计（按 schema 分）、关键流程、API、安全、环境与容量 | B8、B3、负责人 |
| [design/mina-integration](design/mina-integration.md) | 与 mina 的生态整合：已定事项、接口边界、会员规则、实施顺序；本地产品达到发布水平后开工 | 产品负责人、B0 |
| [11-decisions](11-decisions.md) | **决策清单与决策指南**：已定事项；D2 上游（已定：硬分叉）、D3 标识、D4 证书、D5 会员档位、D6 云厂商 | 产品负责人、B0 |
| [12-github-conventions](12-github-conventions.md) | **GitHub 协作规范**：共用账号下的工程师 ID、签名提交、任务 ID、分支、提交信息、PR、审查、完成事项登记 | 全员（入职必读） |
| [13-team-and-handover](13-team-and-handover.md) | **团队安排与交接**：B0 + 4 人分工、B0 的工作方式、知识放在哪里、更换 B0 / 工程师 / 整个团队的接手流程 | 全员；接手者第一份读 |
| [14-onboarding-prompts](14-onboarding-prompts.md) | **入职与接手提示词**：发给 E1–E4 的提示词、下一任 B0 的接手提示词、团队转移时离任方的清单 | 产品负责人 |
| [15-dev-environment](15-dev-environment.md) | **开发环境与协同**：现在需要哪些条件（不需要 PG/Redis）、M4 起的云资源、共用开发机的隔离规则、密钥交付方式、B0 与工程师的协同流程 | 全员；产品负责人看 §1、§3 |
| [16-task-dispatch](16-task-dispatch.md) | **任务派发**：一个任务一个会话、额度池与槽位、并发配置、派活脚本、会话停下时的处理、GitHub 计划表 | 产品负责人、B0 |
| [adr/](adr/) | 架构决策记录 0001–0014 | 全员 |
| [STATUS](STATUS.md) | **项目当前状态**：阶段、每人本周任务、风险（B0 每周一更新；每次开工先读） | 全员 |
| [DECISIONS](DECISIONS.md) | 小的技术决定，一行一条 | 全员 |
| [ACCESS](ACCESS.md) | 账号、证书、云资源清单（不含任何密钥） | 产品负责人、B0 |
| [templates/](templates/) | 模块规格、ADR、STATUS、交接说明的模板；`github/` 下是 `.github/` 中文件的原始版本（以仓库根目录 `.github/` 与 `hua/scripts/` 为准） | 全员 |
| `modules/` | 各模块规格（由模块负责人撰写） | — |
| [runbooks/hua-run](runbooks/hua-run.md) | **命令行使用说明**：`dsh hua-run` 的参数、确认生成、JSON 输出、退出码、与桌面版的差别 | 使用者 |
| [guide/README](guide/README.md) | **正式版中文使用手册**：面向创作者的 12 篇分主题说明与界面截图 | 使用者 |
| [runbooks/payments](runbooks/payments.md) | **支付联调手册**：支付宝与微信支付的商户资料、配置项、回调地址、逐步核对清单、关闭渠道 | 产品负责人 |
| `spikes/` | spike 结论 | — |
| [hua-desktop-analysis](hua-desktop-analysis.md) | 背景分析：mina 与 harness 的概念映射、数据划分、商业与风险的推导过程 | 想了解「为什么」的人 |

## 当前状态（2026-12-12）

- 已决定：产品名 **hua**（ADR-0013）；原地 fork harness（ADR-0001，harness 为 MIT 许可）；mina 是自有代码，可以直接移植；会员制 + 容量包；团队为 B0 + 4 人（13）；GitHub 共用账号协作（12）。
- 已定：开发阶段不签名，测试机手动信任（D4）。
- 已定：硬分叉 harness 0.2.3-alpha.4，不同步官方仓库（D2，ADR-0014）。
- 待决策：D5 档位与价格、D6 云厂商——见 [11 决策清单](11-decisions.md)。
- 下一步：W1 启动 M0（03）。
