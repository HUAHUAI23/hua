# @hua/tool-documents

这些即时工具使用编辑器的 `ctx.documents` 服务。读取标记为 `read`，创建、恢复和保存标记为 `draft`，均不产生费用。写入作者固定为 `agent`。插件依赖 `huaTools`、`documents`、`canvas` 和 `storyAssets`，在 `hua-general` preset 的作用域注册，卸载时撤销。

分镜正文中的 @名称 按文档所属项目或独立画布解析并保存为稳定键。重名时工具会列出带类型的名称供选择，选定前不写入。剧本和纯文本文档保留原文。

## Model Experience

1. 用 `doc_list` 查询项目或独立画布。`doc_list` 和 `doc_create` 省略 `scope` 时使用当前画布所属项目或独立画布。没有操作画布时，前者返回空列表，后者按对话主题创建画布。例如 `{"scope":{"kind":"project","id":"018f2f4e-7a50-7cc0-8a13-000000000001"},"kind":"script"}` 返回按更新时间倒序排列的摘要。可选的 `kind` 为 `script`、`storyboard` 或 `text`。默认每页最多 50 条，续页将 `nextOffset` 作为 `offset`。
2. 用 `doc_read` 传入 `documentId`。默认读取最新版，返回所读的 `version`、最新的 `currentVersion`、依据和正文。分页用 `offset` 和 `limit`，每次最多 4096 个 UTF-16 单元。续读用上页的 `nextOffset` 和首段的 `version`，避免拼接不同版本。也可以单独传 `range: {"from":0,"to":100}` 精确读取从零开始的半开区间，终点不能超过正文长度。
3. 新建时向 `doc_create` 提供可选的 `scope`、`kind`、`title` 和完整的 `content`。它返回文档 ID 和首版版本号。创建和保存都可用 `basisRefs` 记录实际采用的上游版本，每项含 `documentId` 和 `version`。
4. 修改前读完当前版本。向 `doc_save` 提供 `documentId`、这个版本的 `expectedVersion` 和修改后的全文 `content`。省略 `basisRefs` 沿用当前依据，传空数组清除。遇到 `HUA_DOC_VERSION_CONFLICT` 时保留草稿，用 `doc_read` 重读并合并修改，再按新版本保存。只替换版本号重试会覆盖别人的修改。

创建、恢复和保存的模型结果只含动作、文档 ID 和版本号。`presentationMeta` 使用 `hua.document.changed.v1`，其中 `version` 为展示格式版本 1，`documentVersion` 为写入后的文档版本，另含 `action`、`documentId` 与 `basisRefs`。正文不进入写入结果。

用 `list_doc_versions` 按 `offset` 和 `limit` 分页查看历史，用 `check_doc_sources` 核对当前版本的上游变化。`restore_doc_version` 需要 `documentId`、历史 `version` 和当前 `expectedVersion`，成功后追加一版并保留原依据。冲突时先重读当前版本并确认恢复意图。

## 自由对话

加载知识库、预设和会话绑定服务后，助手可用 `list_collections`、`create_collection` 和 `import_knowledge` 管理本地资料。导入传入名称、来源类型和已读取的正文，工具不读取文件路径。用 `list_presets`、`create_preset`、`update_preset` 和 `delete_preset` 管理对话模板。

`read_chat_binding` 读取调用会话的选择。`select_collection` 的 collectionId 和 `select_preset` 的 id 分别传 null 清除。套用时按 values 渲染，之后修改或删除模板不会更改已选文本。
