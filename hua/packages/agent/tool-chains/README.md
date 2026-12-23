# @hua/tool-chains

在当前 Agent 会话绑定的画布或项目作用域内，通过 `@hua/agent-kit` 的 `defineHuaTool` 注册六类单链工具，并与 UI 共用 Host 的 `ctx.chains` 服务与花费审批门控：

- `chain_list`（`instant` / `read`）：按注册顺序返回七链目录、所需输入、结果类别与可用状态。
- `chain_compile`（`instant` / `draft`）通过 `ctx.chainPreview.preview` 预览已存分镜，返回计划 ID、运行 ID、镜头数与阻塞镜号。分镜属于剧本某一集时，`episodeId`（`scriptId` 和集号）指定归属，应用计划时新节点落入该集的分镜视频分区，回执返回 `sectionNodeId`。画布与幂等键取自调用会话，逐镜报告通过 `chain_read` 查询。禁止自动补写。
- `chain_run`（`job` / `spend`）：通过 `ctx.chainSpend.prepareSpend` 冻结实际模型、提示词、输入与额度。经 `@hua/agent-kit` 与 `@hua/policy` 预算及审批门控放行后，重新报价并核对摘要，再派发后台运行；看片链审批前明确列出待发送媒体与区间，拒批、超预算或审批期间输入/报价变化时零调用。
- `chain_read`（`instant` / `read`）：默认返回紧凑状态与结果摘要（稳定键、版本、进度、用量与诊断）；长正文、资产列表、编译报告、审阅报告与看片观察通过 `itemKey`、`offset`、`limit` 分页读取。
- `chain_apply`（`instant` / `draft`）：本地确认整份候选或单个资产项，不重新调用模型、不走付费审批；报告类链、工作台候选及跨画布编译计划禁止直接应用。
- `chain_cancel`（`instant` / `draft`）：显式停止当前作用域内尚未完成的运行，终态保持不变。

插件依赖 `huaTools` 与 `canvas`，装配共享的 `ctx.chains` 后挂载目录、读取、应用和取消工具。编译与付费运行工具分别等待 Host 提供 `chainPreview` 和 `chainSpend`。每次调用均从当前会话双向核对画布绑定与作用域归属，拒绝模型自报作用域、审批状态或跨画布/跨项目访问。
