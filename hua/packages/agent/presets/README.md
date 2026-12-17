# @hua/preset-general

Hua profile 默认绑定 `hua-general`。Host 通过 `locale` 选择中英文名称、描述和估价文案。静态 Persona 由 `personaVersion` 标记，画布变化由 facts 在当前 Step 注入。

声明沿用同一 profile 的 standard 工具及其条件和分组，排除原身份、代码仓库指令和时间上下文。Hua 的工具、facts、wake 与审批适配器在同一个 preset 版本内挂载。画布、资产和文档工具在 preset 上注册，因此 Agent 的限制和空会话切换对它们生效。会话选择及恢复由 Harness 的 preset registry 负责。

`@hua/preset-general/spend` 与 `@hua/agent-kit` 必须继承 `hua-domain` 的审批策略作用域。任一插件单独设置 `isolate.huaSpendPolicy` 时，preset 在定义阶段报错并指出冲突的插件。

agent-kit 在预执行阶段估价并调用隔离的 huaSpendPolicy。Hua profile 的 `sessionBudget` 按币种设置每个会话的授权估价上限，默认 USD 1、CNY 10，互不折算。未知币种或本次估价加上同币种已授权金额超过上限时，直接返回 `HUA_POLICY_BUDGET_EXCEEDED`，不发起审批。恰好达到上限时仍需单次批准。审批返回时再次检查余额，避免并发请求重复使用额度。

通过审批后，策略在提交前将工具调用 ID、币种和以百万分之一货币单位计的估价写入 `hua/spend-authorized`。Host 通过 Session 投影恢复累计值，分叉会话跳过继承的前缀。拒绝和审批取消不占额度。授权后的提交即使失败或结果未知也保留额度，实际账单由厂商结算。未挂载 approval 的组合无法绑定。
