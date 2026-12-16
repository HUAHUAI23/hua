# @hua/documents

Host 文档服务定义。编辑器和 Agent 共用 `ctx.documents`。调用方保存或恢复时传入上次读取的版本号，遇到 `HUA_DOC_VERSION_CONFLICT` 时保留草稿、重读当前版本。

接口、依据与存储约定见 [DOC 模块规格](../../../docs/modules/DOC.md)。
