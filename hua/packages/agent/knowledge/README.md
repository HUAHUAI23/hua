# @hua/knowledge 本地知识库

Host 通过 `ctx.knowledge`、客户端通过 Typert 的 `knowledge` 命名空间调用同一服务。数据只在本地处理，插件不向会话写入内容。

- `createCollection(name)` 按去掉首尾空白的名称查找或创建集合。`listCollections()` 返回活动集合。
- `importEntry({ collectionId, kind, name, text })` 接收调用方解码后的 UTF-8 正文。文件用 `file` 和不含路径的 .txt、.md、.markdown 文件名，片段用 `text` 和自定名称。每份正文至多 64 KiB，超限请拆分。移除开头的 BOM 并统一换行后再计算 SHA-256。
- 同一集合内，来源类型和名称相同的条目沿用原 id 更新。新来源的正文与已有条目相同时返回原条目，不建立别名。已有来源更新时若与另一条目重复则拒绝写入。
- 集合和条目分别保存在 `knowledge_collections`、`knowledge_entries`。两表都通过 `writeSyncable` 记入备份队列。重复导入不增版本。每个集合默认最多 128 条，插件参数 `maxEntriesPerCollection` 同时限制写入数量和检索规模。
