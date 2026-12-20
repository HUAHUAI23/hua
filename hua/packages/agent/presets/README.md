# @hua/preset-general

Hua profile 默认绑定 `hua-general`。并列的 `hua-director` 使用固定 `directorPersonaVersion`，由 `directorPlugins` 单独挂载 facts、wake、`@hua/skills`、`skill` 和创作工具，不继承 standard 或通用助手的工具。选择仍由 Agent preset registry 记录，首轮开始后不可更改；恢复时按 Session 记录的 ID 绑定当前定义，缺少定义或依赖时拒绝恢复。

导演的工具清单由 `@hua/preset-general/director` 在每个预设版本内管理。画布、指南、媒体、资产、文档、链、流程、生成任务和合成的必需工具注册齐全后才可绑定。缺少 `huaDirectorTools` 时检查这些插件及其 Host 依赖。工作台服务存在时还可读取和交接作品。Agent 的工具限制继续生效，同名覆盖、删除节点和通用执行工具均不可用。

导演每次调用 `media_view` 或 `asset_attach_image` 前都核对会话绑定和来源媒体。项目画布通过 `mediaStore.projectAccess` 检查有效引用，独立画布只接受当前节点的上传、输入、生成结果或本画布的故事资产图片。缺少绑定或授权时返回 `HUA_DIRECTOR_MEDIA_DENIED`，不会保存附件或新增资产图片引用。

在 hua-base 的 `hua-preset-general` 配置中将 `directorAutonomy` 设为 `read_only` 可限制为只读规划。默认 `ask_every_time` 允许编辑草稿，花费须经过 agent-kit、POL 和当前调用的单次确认。当前没有批量预留授权，`flow_run` 只接受单个 `nodeId`，不能提交整个组。用户对同类操作的批准只用于当前调用。策略自动放行而未取得本次确认时停止派发。

导演从首个缺失或过期的产物进入，先按目录读取该阶段指南，达到用户交付目标即停止。指南缺失、受限或读取失败时，导演须暂停该阶段并说明原因。目录和带版本的正文分别由 Harness 记录为 `skill-catalog` 消息和 `tool/result`。通用助手保留 standard 的技能加载器，无法读取导演作用域的指南。

Host 通过 `locale` 选择通用助手的中英文名称和描述。通用助手的静态 Persona 由 `personaVersion` 标记，画布变化由 facts 在当前 Step 注入。

声明沿用同一 profile 的 standard 工具及其条件和分组，排除原身份、代码仓库指令和时间上下文。Hua 的工具、facts 和 wake 在同一个 preset 版本内挂载。画布、流程、资产和文档工具在 preset 上注册，因此 Agent 的限制和空会话切换对它们生效。会话选择及恢复由 Harness 的 preset registry 负责。

工具在 `hua-domain` 中注册，继承 Host 的 `huaSpendPolicy`。仅在 profile 的 `@hua/policy` 配置中设置 `sessionBudget`（默认 USD 1、CNY 10）。旧会话中的 `hua/spend-authorized` 记录只供回放。

`@hua/policy` 按用量服务报告的当前会话已入账费用核对预算，用户批准后再次检查费用、估价和额度来源；等待期间费用超限时以 `HUA_POLICY_BUDGET_EXCEEDED` 拒绝，报价或来源变化时以 `HUA_SPEND_NOT_APPROVED` 拒绝。审批请求和结果写入可忽略的 `hua/approval` 审计事件。未挂载 approval 的组合不能获得策略放行，agent-kit 默认拒绝 spend 工具。
