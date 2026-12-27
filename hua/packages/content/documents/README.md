# @hua/documents

Host 文档服务。编辑器和 Agent 共用 `ctx.documents`。调用方保存或恢复时传入上次读取的版本号，遇到 `HUA_DOC_VERSION_CONFLICT` 时保留草稿、重读当前版本。

接口、依据与存储约定见 [DOC 模块规格](../../../docs/modules/DOC.md)。

加载插件会登记 `documents` 迁移和两张备份表，并提供 SQLite 持久化服务。新文档或新版本在同一写事务内用 `session.writeSyncable` 更新 `documents` 并追加 `document_versions`。版本冲突抛出 `HUA_DOC_VERSION_CONFLICT`，提交成功后发出 `hua/documents/updated`。监听器异常会记录警告，不影响已提交写入的返回值。历史查询仅读取版本元数据，不载入正文。`staleness` 比较当前版本直接记录的上游版本，不递归检查上游的依据。插件卸载后保留表与历史数据。

契约测试通过 `ctx.provide('documents', createFakeDocuments())` 注入独立的内存服务。`tests/contract.ts` 中的 `documentsContract` 可由 fake 和持久化服务共用，每个用例提供一个空服务。

## 编辑器接入

`hua-base` 加载 `@hua/documents`，Typert Loader 通过 `@hua/documents/typert` 发现端点。客户端通过 `@hua/documents/remote` 获取生成的类型，调用 `documents` 命名空间的 `list`、`read`、`create`、`save`、`history`、`restoreVersion` 和 `staleness`。这些端点由同一个 `DocumentsController` 转发给 SQLite 服务，参数与 Host 接口一致。

Host 需要把新文档与作品一并提交时，在同一写事务中调用 `insertDocument`，仅在提交成功后调用 `notifyDocumentUpdated` 发布版本。

`restoreDocumentVersion` 供持有写事务的 Host 服务使用。它检查当前版本，将历史正文与依据追加为新版本，调用方提交后通过 `notifyDocumentUpdated` 发布通知。
