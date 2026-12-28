# @hua/free-chat

Host 和 Typert 客户端通过 `freeChat/getBinding` 读取已打开会话的预设。用 `freeChat/setPreset(sessionId, { id, values })` 套用提示词，传入 `null` 取消。未打开的会话拒绝读写。

`hua/free-chat-binding` 记录套用时渲染的正文。修改或删除模板不会改变已选内容。历史事件的集合 ID 仅用于兼容旧日志，读取绑定时始终返回 `collectionId: null`。

## Model Experience

`agent/pre-step` 等待下游接纳消息后，在最后一条用户消息之后插入至多一条 `hua-free-chat` 上下文。没有用户输入、已拒绝或已取消的步骤跳过扫描。只列出会话当前本地工作目录的[知识库](../knowledge/README.md)标题和路径。远程执行环境不读取本机同名目录。用户可用 `@` 直接引用文件。

`maxTokens` 默认 2048，最大 16384。预设单独超限时拒绝套用，剩余预算用于完整的清单行和截断提示。连提示也放不下时只保留预设。没有预设和可用清单时不附加消息。

Agent Loop 通过 `user/message` 记录实际发送的清单与预设，冷恢复直接回放。新请求才读取最新目录，静态系统提示词不含动态文件信息。
