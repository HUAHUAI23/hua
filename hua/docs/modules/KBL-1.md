# KBL-1 本地知识库

依据[知识库设计 §1、§3、§4](../design/knowledge.md)。Host 的 `@hua/knowledge` 提供 `knowledge` 与 `knowledgeFiles`，界面和助手共用。库的来源为 `local`。

## 生命周期和存储

- `createLibrary` 新建独立库，`updateLibrary` 修改名称、封面引用和说明。名称去首尾空白、统一 NFC，忽略大小写判重。封面和说明可以清空。
- `libraries` 分别列出在用和已删除的库。`deleteLibrary` 软删除后立即退出检索范围，`restoreLibrary` 恢复原引用和文件，重名时须另取名称。
- SQLite 的 `knowledge_libraries`、`knowledge_references`、`knowledge_pins` 仅保存元数据。正文在 `$HUA_HOME/knowledge/<库 ID>/知识库/`。导入通过 `create` 保存解码后的文本，`keepBoth` 遇重名加序号。文件写入、冲突、外部监听与回收站遵守[文件操作说明](../../packages/agent/knowledge/README.md#文件操作)。
- `setAlways` 设置每次都参考，按库和相对路径记录。库内移动、删除和恢复同步调整引用路径。外部修改下一次读取生效，外部移走的常用资料报告无法读取。

## 范围和请求

`reference(owner, libraryId, enabled)` 设置工作区、作品或对话的引用。`references` 返回直接设置。解除引用保留资料。Host 根据 Session 绑定或工作目录确定工作区，`writing-<作品 ID>` 使用作品引用。对话的 true 加入、false 排除、null 恢复继承。`effective` 对结果去重并剔除已删除的库。

`knowledgeFiles.catalog` 读取本轮有效库的清单和常用资料。普通资料仅提供位置和名称。常用资料优先整篇加入，预算不足或读取失败逐项列明。助手收到的内容由 `hua-free-chat` 随 `user/message` 记录，重放不重新取文件。
