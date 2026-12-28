# `@hua/ui-free-chat`

自由对话输入工具栏为当前会话提供预设提示词快捷面板，支持一键套用、变量填写和管理自定义预设。通过底座输入框的 `@` 文件引用选择[工作区资料](../../agent/knowledge/README.md)，资料在侧边栏的[知识库页面](../ui-knowledge/README.md)维护。

- 注册到 `conversation.input.left` 插槽，预览仅显示变量名，编辑和套用时保留原模板。弹层与管理弹窗均使用 [`@hua/ui-kit`](../ui-kit/README.md)。
- 样式严格使用 `--dsw-alias-*` 语义变量（ADR-0008），自动跟随明暗主题。
- 全部文案通过 `hua.freeChat` 命名空间提供中英双语字典。
