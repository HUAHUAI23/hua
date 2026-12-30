# KBL-1 本地知识库

依据[知识库设计 §1、§3、§4](../design/knowledge.md)。Host 的 `@hua/knowledge` 提供 `knowledge` 与 `knowledgeFiles`，界面和助手共用。库的来源为 `local`。

## 生命周期和存储

- `createLibrary` 新建独立库，`updateLibrary` 修改名称、封面引用和说明。名称去首尾空白、统一 NFC，忽略大小写判重。封面和说明可以清空。
- `libraries` 分别列出在用和已删除的库。`deleteLibrary` 软删除后立即退出检索范围，`restoreLibrary` 恢复原引用和文件，重名时须另取名称。
- SQLite 的 `knowledge_libraries`、`knowledge_references`、`knowledge_pins` 仅保存元数据。正文在 `$HUA_HOME/knowledge/<库 ID>/知识库/`。导入通过 `create` 保存解码后的文本，`keepBoth` 遇重名加序号。文件写入、冲突、外部监听与回收站遵守[文件操作说明](../../packages/agent/knowledge/README.md#文件操作)。
- `setAlways` 设置每次都参考，按库和相对路径记录。库内移动、删除和恢复同步调整引用路径。目标位置空闲时，在同一事务中先清除目标路径及其子目录的失效记录，再移动原有常用记录。外部修改下一次读取生效，外部移走的常用资料报告无法读取。

## 范围和请求

`reference(owner, libraryId, enabled)` 设置工作区、作品或对话的引用。`references` 返回直接设置。解除引用保留资料。Host 根据 Session 绑定或工作目录确定工作区，`writing-<ScriptId>` 使用作品引用。对话的 true 加入、false 排除、null 恢复继承。`effective` 对结果去重并剔除已删除的库。子会话沿 `parentSession` 追溯发起对话，清单和工具都使用发起对话当前的引用和排除。父会话不可用或父链成环时不提供资料。引用变更由发起对话执行。

`knowledgeFiles.catalog` 读取本轮有效库的清单和常用资料。普通资料仅提供位置和名称。常用资料优先整篇加入，预算不足或读取失败逐项列明。助手收到的内容由 `hua-free-chat` 随 `user/message` 记录，重放不重新取文件。

## 段落与助手权限

`knowledgeFiles.passage` 和 `knowledgeFiles.search` 返回相同的原文段落字段。库标识 `libraryId`、资料相对路径 `path`、内容版本 `version`、UTF-16 半开区间 `[start, end)`、原文 `text` 和相关度 `relevance` 一同记录。文字搜索不区分大小写，每份资料返回首个命中位置附近的原文。正文命中和直接读取为 1，仅标题命中为 0.5。续读传 `nextStart` 和上一次的版本，版本已变化时须重读。

[知识库工具](../../packages/agent/tool-documents/README.md#知识库)在调用时重新核对当前会话范围，不能指定其他会话。扩大范围只接受本轮用户直接指名的完整库名，例如“把这段存进角色设定”。如果该处库名包含在另一个更长的在用库名中，只授权较长的库名。查询和阅读结果随 `tool/result` 保存，`meta.schema` 为 `hua.knowledge.passages.v1`，`meta.passages` 只含实际返回的段落。界面可按轮次取出原文及来源，无需重读后续版本。
