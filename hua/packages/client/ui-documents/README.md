# @hua/ui-documents

画布列表通过 `@hua/ui-layout` 挂载的 `remote.canvas` 查询，插件卸载时只释放自身挂载的服务。

Hua 文档编辑器客户端插件：提供剧本（`script`）、分镜（`storyboard`）与普通文本（`text`）文档列表、基于 Plate 的富文本/协议编辑壳、乐观并发冲突对比弹窗、版本历史抽屉与双版本差异对比（支持一键恢复指定历史版本），以及基于 `documents.staleness(id)` 的「上游已更新」横幅（支持查看上游变更、同步依据与请求 Agent 更新）。
