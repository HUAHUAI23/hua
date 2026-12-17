# @hua/free-chat

Host 和 Typert 客户端通过 `freeChat/getBinding` 读取已打开会话的选择。`freeChat/setCollection(sessionId, collectionId)` 选择一个本地集合，`freeChat/setPreset(sessionId, { id, values })` 套用提示词。第二个参数传 `null` 单独关闭对应选项。未打开的会话拒绝读写。

每次成功选择都把两个选项的完整状态写入 `hua/free-chat-binding`。预设保存渲染正文，修改或删除模板后仍按选中时的内容使用。Host 投影按会话 ID 恢复，派生会话默认关闭两个选项。历史消息不受解绑影响。

## Model Experience

`agent/pre-step` 等待下游接纳消息后，在最后一条用户消息之后插入至多一条 `hua-free-chat` 上下文。仅用该用户消息的文本检索。没有用户输入、仅有工具结果、已拒绝或已取消的 Step 不触发检索。摘录包含来源名和正文，按 JSON 行引用，仅作参考。

`topK` 默认 5，最大 32。`maxTokens` 默认 2048，最大 16384。知识库服务先按 UTF-8 字节保守限制摘录，Harness token meter 再估算整条消息，包含预设、提示、来源名和消息开销。预设单独超限时拒绝套用，预算不足时按排名缩短最后一条摘录。没有预设和可用摘录时开销为零。

Agent Loop 将本步实际发送的正文、预设 ID 和命中条目 ID 一起记录到 `user/message`。冷恢复直接回放已记录的消息，只有新请求才重新检索。静态系统提示词与 KV cache 前缀保持不变。
