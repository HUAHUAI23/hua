# @hua/preset-general

Hua profile 默认绑定 `hua-general`。Host 通过 `locale` 选择中英文名称、描述和估价文案。静态 Persona 由 `personaVersion` 标记，画布变化由 facts 在当前 Step 注入。

声明沿用同一 profile 的 standard 工具及其条件和分组，排除原身份、代码仓库指令和时间上下文。Hua 的工具、facts、wake 与审批适配器在同一个 preset 版本内挂载。画布、资产和文档工具在 preset 上注册，因此 Agent 的限制和空会话切换对它们生效。会话选择及恢复由 Harness 的 preset registry 负责。

当前基线没有独立的 Hua 预算服务。agent-kit 在预执行阶段估价并调用隔离的 huaSpendPolicy，仅接受 Harness approval 对本次调用的单次授权。其他预执行策略的拒绝、缺少应答、取消和费用变化均不授权。未挂载 approval 的组合无法绑定。
