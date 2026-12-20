# @hua/tool-playbooks

Host 提供 `ctx.playbooks` 后，插件在 Agent 会话中注册工作台工具，双向核对会话与画布并限定项目或独立画布。方法发布和作品创建由工作台校验引用、原文版本与集目录。

`playbook_read` 的 `methods`、`scripts` 列表按 `next.before` 续页。指定 `id` 后，`method`、`episodes`、`history` 和 `changes` 按 `next.offset` 续页，每页默认 2 条，最多 20 条。`script` 返回当前或指定位置的动作、检查点和阻塞摘要。交接只返回有效 DOC 版本，过期时保留阻塞路径。卡片使用工具结果中的 `hua.playbook.v1`，不读取原文、方法指令或最新稿。
