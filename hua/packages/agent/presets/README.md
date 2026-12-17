# @hua/preset-general

Hua profile 默认绑定 `hua-general`。并列的 `hua-director` 使用固定 `directorPersonaVersion`，其 persona、facts 和 wake 插件在独立组合中注册，不继承 standard 或通用助手的工具。选择仍由 Agent preset registry 记录，首轮开始后不可更改；恢复时按 Session 记录的 ID 绑定当前定义，缺少定义或依赖时拒绝恢复。

Host 通过 `locale` 选择通用助手的中英文名称、描述和估价文案。通用助手的静态 Persona 由 `personaVersion` 标记，画布变化由 facts 在当前 Step 注入。

声明沿用同一 profile 的 standard 工具及其条件和分组，排除原身份、代码仓库指令和时间上下文。Hua 的工具、facts、wake 与审批适配器在同一个 preset 版本内挂载。画布、流程、资产和文档工具在 preset 上注册，因此 Agent 的限制和空会话切换对它们生效。会话选择及恢复由 Harness 的 preset registry 负责。

`@hua/agent-kit` 在 `hua-domain` 中注册作用域内工具，并继承 profile 提供的 `huaSpendPolicy`。单独设置 `isolate.huaSpendPolicy` 时，preset 定义阶段报错。

agent-kit 在预执行阶段估价并调用全局 `@hua/policy` 提供的 huaSpendPolicy。profile 的 `sessionBudget` 按币种设置每个会话的已入账费用上限，默认 USD 1、CNY 10，互不折算。未知币种或本次估价加上同币种已入账费用超过上限时，直接返回 `HUA_POLICY_BUDGET_EXCEEDED`，不发起审批。恰好达到上限时仍需单次批准。审批返回时再次检查预算，避免等待期间新入账费用导致超预算提交。

`@hua/policy` 按用量服务报告的当前会话已入账费用核对预算，用户批准后再次检查费用、估价和额度来源；等待期间费用超限时以 `HUA_POLICY_BUDGET_EXCEEDED` 拒绝，报价或来源变化时以 `HUA_SPEND_NOT_APPROVED` 拒绝。审批请求和结果写入可忽略的 `hua/approval` 审计事件。未挂载 approval 的组合不能获得策略放行，agent-kit 默认拒绝 spend 工具。
