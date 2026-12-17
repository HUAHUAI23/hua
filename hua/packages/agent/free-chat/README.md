# @hua/free-chat

Host 和 Typert 客户端通过 `freeChat/getBinding` 读取已打开会话的选择。`freeChat/setCollection(sessionId, collectionId)` 选择一个本地集合，`freeChat/setPreset(sessionId, { id, values })` 套用提示词。第二个参数传 `null` 单独关闭对应选项。未打开的会话拒绝读写。

每次成功选择都把两个选项的完整状态写入 `hua/free-chat-binding`。预设保存渲染正文，修改或删除模板后仍按选中时的内容使用。Host 投影按会话 ID 恢复，派生会话默认关闭两个选项。历史消息不受解绑影响。
