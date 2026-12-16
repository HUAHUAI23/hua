# @hua/knowledge 本地知识库

Host 通过 `ctx.knowledge`、客户端通过 Typert 的 `knowledge` 命名空间调用同一服务。数据只在本地处理，插件不向会话写入内容。

- `createCollection(name)` 按去掉首尾空白的名称查找或创建集合。`listCollections()` 返回活动集合。
- `importEntry({ collectionId, kind, name, text })` 接收调用方解码后的 UTF-8 正文。文件用 `file` 和不含路径的 .txt、.md、.markdown 文件名，片段用 `text` 和自定名称。每份正文至多 64 KiB，超限请拆分。移除开头的 BOM 并统一换行后再计算 SHA-256。
- 同一集合内，来源类型和名称相同的条目沿用原 id 更新。新来源的正文与已有条目相同时返回原条目，不建立别名。已有来源更新时若与另一条目重复则拒绝写入。
- 集合和条目分别保存在 `knowledge_collections`、`knowledge_entries`。两表都通过 `writeSyncable` 记入备份队列。重复导入不增版本。每个集合默认最多 128 条，插件参数 `maxEntriesPerCollection` 同时限制写入数量和检索规模。
- `search({ collectionId, query, topK, maxTokens })` 以空白或标点分隔关键词，对活动条目的标题和重叠正文窗口做不区分大小写的匹配。按正文与标题命中的不同关键词数排序，正文权重为标题的两倍。每条来源最多返回一个片段。查询最多 512 个 UTF-16 代码单元、16 个关键词和 32 条结果。已超出当前集合容量的集合会返回错误，避免漏检。
- `maxTokens` 是返回正文共享的预算（0–16384）。每个 UTF-8 字节计为 1 token，作为字节级分词的保守上界，不含元数据和外层提示词。截断发生在 Unicode 码点边界。
