# `@hua/ui-free-chat`

自由对话输入工具栏插件：为当前会话提供知识库选择器（绑定/解绑知识库、新建集合、快速导入纯文本或 Markdown）与预设提示词快捷面板（一键套用、变量填写、管理自定义预设）。

- 注册到 `conversation.input.left` 插槽，浮层与弹窗均通过 Portal 挂载到 `document.body`；预设管理弹窗使用 [`@hua/ui-kit`](../ui-kit/README.md)。
- 样式严格使用 `--dsw-alias-*` 语义变量（ADR-0008），自动跟随明暗主题。
- 全部文案通过 `hua.freeChat` 命名空间提供中英双语字典。
