# @hua/documents

Host 文档服务定义。编辑器和 Agent 共用 `ctx.documents`。调用方保存或恢复时传入上次读取的版本号，遇到 `HUA_DOC_VERSION_CONFLICT` 时保留草稿、重读当前版本。

接口、依据与存储约定见 [DOC 模块规格](../../../docs/modules/DOC.md)。

加载插件会登记 `documents` 迁移和两张备份表。新文档或新版本需要在同一 `huaDb.transaction` 中用 `session.writeSyncable` 更新 `documents` 并追加 `document_versions`。提交时校验当前版本指针。插件卸载后保留表与历史数据。

契约测试通过 `ctx.provide('documents', createFakeDocuments())` 注入独立的内存服务。后续持久化实现可以调用 `tests/contract.ts` 中的 `documentsContract`，每个用例提供一个空服务。
