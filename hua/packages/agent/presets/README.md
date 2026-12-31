# @hua/preset-general

Hua 只注册 `hua-general`。Host 按 `locale` 提供中英文名称和描述，按 `personaVersion` 标识静态提示词。注册表把旧会话的 `hua-director` 解析为同一修订，历史记录保留原 ID。

`hua-base` 保留停用的 `preset-standard` 作为模板。Hua 助手只替换 `persona`，按原顺序继承其余全部标准插件及其配置，包括项目指令、时间上下文、工具条件和分组。随后追加 `hua-domain`，在同一预设作用域挂载画布事实、任务通知、指南目录和包括九项创作工具在内的领域工具。用户设置的工具限制继续生效。缺少必需插件或有重复注册时拒绝装配。

一般问题直接回答。助手按需查阅[当前对话引用的知识库](../knowledge/README.md)，仅应用户要求通过知识库工具新建或修改资料。用户要求制作短片或进入某个制片阶段时，助手调用 standard 提供的 `skill` 读取对应指南。接入生成服务或修改生成插件时先读 [model-plugin](../skills/model-plugin/SKILL.md)。普通对话只加载指南目录。目录和带版本的正文分别记为 `skill-catalog` 消息与 `tool/result`。恢复历史不重读指南。

`@hua/preset-general/media-access` 在 `media_view` 和 `asset_attach_image` 执行前核对会话绑定和来源媒体。项目画布通过 `mediaStore.projectAccess` 检查有效引用，独立画布只接受当前节点保留的所有上传版本、输入、生成结果或本画布的故事资产图片。缺少绑定或授权时沿用错误码 `HUA_DIRECTOR_MEDIA_DENIED`，不会保存附件或新增资产图片引用。

助手在画布首次生成前请用户选择模型和画幅设置并保存，之后按画布默认值报价。提交前按节点或组、资产请求、原任务分别调用 `estimate_generation`、`estimate_asset_images`、`estimate_retry`，说明参数、数量和预计费用。视频按每镜内容选择支持的时长。

单节点和整组执行都由 `@hua/policy` 按用户自主度、同类授权、阈值和预算裁决。它在审批后复核报价、额度来源与已入账费用，记录 `hua/approval`。超出预算返回 `HUA_POLICY_BUDGET_EXCEEDED`，报价或来源变化返回 `HUA_SPEND_NOT_APPROVED`。缺少策略时 agent-kit 拒绝花费。旧会话的 `hua/spend-authorized` 只供回放。

详见 [PRE-1](../../../docs/modules/PRE-1.md) 和[短片制片指南](../../../docs/modules/DIRECTOR.md)。

## 用户扩展

标准预设的文件技能提供器额外扫描 `$HUA_HOME/skills`，保留项目、用户和预设的原有目录及热更新。Host 的 MCP 管理器负责工具注册和撤回。第三方 MCP 工具沿用底座标准预设的权限，Hua 不额外审批，也不按工具名或参数拦截。「询问 / 直接生成」只适用于 Hua 自己的图片、视频和音频生成。本地命令以当前用户身份运行，请只安装可信服务。
