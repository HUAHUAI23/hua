# @hua/tool-documents

作品会话在文字创作域读写资料和稿件。普通对话也能按作品工具提供的文档 ID 读取原文和稿件、查历史、检查依据、保存及恢复版本。交接的分镜文档使用 [agent-kit 的制作工作区](../agent-kit/README.md)，与目标画布和角色同域。

这些即时工具使用编辑器的 `ctx.documents` 服务。读取标记为 `read`，创建、恢复和保存标记为 `draft`，均不产生费用。写入作者固定为 `agent`。插件依赖 `huaTools`、`documents`、`canvas` 和 `storyAssets`，在 `hua-general` preset 的作用域注册，卸载时撤销。

分镜正文中的 @名称 按文档所属工作区解析并保存为稳定键。重名时工具会列出带类型的名称供选择，选定前不写入。剧本和纯文本文档保留原文。

## Model Experience

1. 用 `doc_list` 查询会话工作区的文档。`doc_list` 和 `doc_create` 省略 `scope` 时直接使用会话工作区，也会拒绝指定其他工作区。例如 `{"scope":{"kind":"project","id":"018f2f4e-7a50-7cc0-8a13-000000000001"},"kind":"script"}` 返回按更新时间倒序排列的摘要。可选的 `kind` 为 `script`、`storyboard` 或 `text`。默认每页最多 50 条，续页将 `nextOffset` 作为 `offset`。
2. 用 `doc_read` 传入 `documentId`。默认读取最新版，返回所读的 `version`、最新的 `currentVersion`、依据和正文。分页用 `offset` 和 `limit`，每次最多 4096 个 UTF-16 单元。续读用上页的 `nextOffset` 和首段的 `version`，避免拼接不同版本。也可以单独传 `range: {"from":0,"to":100}` 精确读取从零开始的半开区间，终点不能超过正文长度。
3. 新建时向 `doc_create` 提供可选的 `scope`、`kind`、`title` 和完整的 `content`。它返回文档 ID 和首版版本号。创建和保存都可用 `basisRefs` 记录实际采用的上游版本，每项含 `documentId` 和 `version`。
4. 修改前读完当前版本。向 `doc_save` 提供 `documentId`、这个版本的 `expectedVersion` 和修改后的全文 `content`。省略 `basisRefs` 沿用当前依据，传空数组清除。遇到 `HUA_DOC_VERSION_CONFLICT` 时保留草稿，用 `doc_read` 重读并合并修改，再按新版本保存。只替换版本号重试会覆盖别人的修改。

创建、恢复和保存的模型结果只含动作、文档 ID 和版本号。`presentationMeta` 使用 `hua.document.changed.v1`，其中 `version` 为展示格式版本 1，`documentVersion` 为写入后的文档版本，另含 `action`、`documentId` 与 `basisRefs`。正文不进入写入结果。

用 `list_doc_versions` 按 `offset` 和 `limit` 分页查看历史，用 `check_doc_sources` 核对当前版本的上游变化。`restore_doc_version` 需要 `documentId`、历史 `version` 和当前 `expectedVersion`，成功后追加一版并保留原依据。冲突时先重读当前版本并确认恢复意图。

## 知识库

助手用 `knowledge_list` 列出有效库和资料，用 `knowledge_search` 查找、`knowledge_read` 分段读取。结果及 `hua.knowledge.passages.v1` 展示数据包含同一批原文段落。每次调用由 Host 重新计算范围，调用方不能传入其他会话或工作区 ID。

`knowledge_create` 建库，发起对话用 `knowledge_reference` 设置引用。未引用的库必须由用户在本轮消息中指明全名，无需引号。只提到“未公开续集”时，不能借此引用另一个名为“未公开”的库。`knowledge_add` 新建资料或文件夹，`knowledge_save` 按读取版本保存，`knowledge_move` 移动或改名，`knowledge_remove` 移入回收站，`knowledge_deleted` 列出可恢复的项目，`knowledge_restore` 恢复一项，`knowledge_always` 设置每次都参考。均为本机操作。
