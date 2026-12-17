# @hua/ui-cards

Web 插件在 `tool.call.toolview` 注册 `canvas_add_nodes`、`canvas_update_node` 和 `canvas_read`。路由按工具名调用 `@hua/tool-canvas/types` 的 v1 解析器，支持直接元数据和 `presentationMeta` 封装。未完成、报错、缺字段、错误版本和无法识别的 JSON 均显示 Harness 通用工具行。

卡片只用记录中的数据重建内容。读取卡默认折叠，展开后按当前语言显示节点类型，包括视频生成、流程组、节点组和文档引用。新增和修改卡向 Host 查询撤销状态，在连接重置或收到 `hua/canvas/changed` 后刷新。只有用户点击可用的撤销按钮才提交画布 ID 和调用 ID。

点击定位时先用 `hasNode` 验证目标，失败时留在当前对话并提示。成功后通过 Cordis 事件 `hua/canvas/navigate` 传递 `canvasId` 与 `nodeId`，由布局打开画布并让 React Flow 居中选中节点。

## Session 回放测试

在仓库根目录运行 `pnpm run test:snapshot hua/packages/client/ui-cards/tests/cards.snapshot.client.tsx`。用例读取 `tests/session.v4.jsonl`，通过 Harness 的 `parseSessionLog` 恢复事件，再由 Conversation、Chat 和 Tool 插件配对调用与结果并选择卡片。回放只允许查询撤销状态。

这份记录来自 Agent Loop 测试环境。模拟模型依次调用真实的 `canvas_add_nodes`、`canvas_update_node` 和 `canvas_read`，画布服务使用测试替身。记录保留模型收到的工具结果与展示元数据，系统提示词、工具定义和消息 ID 已替换为占位符。
