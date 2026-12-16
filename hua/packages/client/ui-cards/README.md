# @hua/ui-cards

Web 插件在 `tool.call.toolview` 注册 `canvas_add_nodes`、`canvas_update_node` 和 `canvas_read`。路由按工具名调用 `@hua/tool-canvas/types` 的 v1 解析器，支持直接元数据和 `presentationMeta` 封装。未完成、报错、缺字段、错误版本和无法识别的 JSON 均显示 Harness 通用工具行。

卡片只用记录中的数据重建内容。读取卡默认折叠。新增和修改卡向 Host 查询撤销状态，在连接重置或收到 `hua/canvas/changed` 后刷新。只有用户点击可用的撤销按钮才提交画布 ID 和调用 ID。

点击定位时先用 `hasNode` 验证目标，失败时留在当前对话并提示。成功后通过 Cordis 事件 `hua/canvas/navigate` 传递 `canvasId` 与 `nodeId`，由布局打开画布并让 React Flow 居中选中节点。
