# @hua/preset-general

Hua profile 默认绑定 `hua-general`。并列的 `hua-director` 使用固定 `directorPersonaVersion`，由 `directorPlugins` 单独挂载 facts、wake、`@hua/skills` 和 `skill` 工具，不继承 standard 或通用助手的工具。选择仍由 Agent preset registry 记录，首轮开始后不可更改；恢复时按 Session 记录的 ID 绑定当前定义，缺少定义或依赖时拒绝恢复。

导演从首个缺失或过期的产物进入，先按目录读取该阶段指南，达到用户交付目标即停止。指南缺失、受限或读取失败时，导演须暂停该阶段并说明原因。目录和带版本的正文分别由 Harness 记录为 `skill-catalog` 消息和 `tool/result`。通用助手保留 standard 的技能加载器，无法读取导演作用域的指南。

Host 通过 `locale` 选择通用助手的中英文名称和描述。通用助手的静态 Persona 由 `personaVersion` 标记，画布变化由 facts 在当前 Step 注入。

声明沿用同一 profile 的 standard 工具及其条件和分组，排除原身份、代码仓库指令和时间上下文。Hua 的工具、facts 和 wake 在同一个 preset 版本内挂载。画布、流程、资产和文档工具在 preset 上注册，因此 Agent 的限制和空会话切换对它们生效。会话选择及恢复由 Harness 的 preset registry 负责。

工具在 `hua-domain` 中注册，继承 Host 的 `huaSpendPolicy`。仅在 profile 的 `@hua/policy` 配置中设置 `sessionBudget`（默认 USD 1、CNY 10）。旧会话中的 `hua/spend-authorized` 记录只供回放。

`@hua/policy` 按用量服务报告的当前会话已入账费用核对预算，用户批准后再次检查费用、估价和额度来源；等待期间费用超限时以 `HUA_POLICY_BUDGET_EXCEEDED` 拒绝，报价或来源变化时以 `HUA_SPEND_NOT_APPROVED` 拒绝。审批请求和结果写入可忽略的 `hua/approval` 审计事件。未挂载 approval 的组合不能获得策略放行，agent-kit 默认拒绝 spend 工具。
