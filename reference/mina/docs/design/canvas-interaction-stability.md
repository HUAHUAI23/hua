# 画布分组与交互稳定性

本次修复沿用 `CanvasHost → WorkflowCanvas → render store / Yjs commands` 的边界。
工作台与完整画布仍读取同一份文档，布局只有拖拽结束时才提交。

## 问题与处理

| 问题 | 定位 | 处理 |
| --- | --- | --- |
| 移动分组时遮住其他内容 | 分组整面填色，选中后 React Flow 默认抬高节点及其后代的层级 | 使用透明框架；Provider 与 ReactFlow 统一使用 `zIndexMode="manual"`，继续使用 adapter 的组 / 连线 / 内容层级 |
| hover 后未生成节点融入组背景 | 组底色在 hover / selected 状态间切换，部分状态与媒体占位色相同 | 分组所有状态保持透明，只通过边框、标题反馈交互；占位节点保留自己的语义表面色 |
| 操作时节点暂时消失 | 背景遮挡是已确认的一条路径；重新投影原先也会丢失 `dragging` / `resizing` 标记，破坏 React Flow 对活动节点的可见性保护 | 修复层级与底色；本地帧受保护时一并保留交互标记；保留现有视口裁剪策略 |
| 完整画布中组移动后复原 | 松手命中当前父组，误入重新挂载分支；`canAttachNodeToGroup` 拒绝重复加入，正常帧提交随之被跳过 | 命中最小可容纳组后再判断是否为原父组；原父组内移动走正常位置提交 |

最后一项已通过修复前失败、修复后通过的真实 React Flow + 本地 Yjs 浏览器测试复现。
原有测试中的组移动会触发祖先扩容，导致 session 包含多帧，恰好绕过了错误分支；
新增测试覆盖不触发扩容的组内小幅移动，以及完整 / 聚焦两种视图。

嵌套情况下，候选搜索也必须包含当前父组，并优先较小的容器。
若先排除父组，普通节点和流程组仍可能意外改挂到外层 section。
隔离视图中 `hidden` 的组不参与挂载命中。

项目使用的 React Flow 12.10.2 在测量更新后调用 `updateAbsolutePositions` 时，
没有继续传递 `elevateNodesOnSelect`，单独关闭该开关仍会让选中的嵌套组升到 1000 层。
真实组件拖动回归捕获了这一情况，因此使用各条内部更新路径都尊重的 `zIndexMode="manual"`。

## 视觉规则

- 组是组织框架，内容节点拥有实际表面；不使用降低整组 opacity 的方式处理遮挡。
- 常态使用 `border` / `input`，hover 增强边界，选中使用中性 `foreground`。
- 移除内层虚线框、顶部装饰线与组标题阴影，保留一个边界和清晰的标题拖动把手。
- 组壳不再复用普通 `.mina-wc-node` 的拖拽阴影规则；节点工具栏继续使用既有共享组件及浮层样式。
- 沿用现有 token、国际化和操作入口，无新增颜色值或用户配置项。

## 状态与性能边界

React Flow 的可见性计算会保留活动拖拽节点，因此文档重新投影时必须同时保留
其位置和 `dragging` 标记。尺寸调整也保留 `resizing`，释放本地帧后再接受文档投影。
这些标记仍然只存在于渲染层，不写入 Yjs。

曾验证交互期间暂停裁剪的方案：100 个离屏媒体节点通过，但 500 个离屏媒体节点
在全量挂载后拖动超时，因此最终保留现有按规模启用的视口裁剪。
媒体请求的可见性判断与视频按需播放机制也继续生效。
本次回归检查可见预览 DOM 连续性与离屏裁剪行为，不宣称千节点画布已有帧率保证。

初始大画布还存在另一条全量挂载路径：React Flow 会强制渲染尚无 handle bounds 的节点。
图像 / 视频节点的预览尺寸与两个 1px 锚点都是确定的，因此由 flow adapter 根据现有
`mediaNodeAspectFromTask` 与 `WORKFLOW_HANDLE_GEOMETRY` 提供 `handles` 几何。
这样离屏媒体节点首次打开也能参与裁剪，真实 DOM 挂载后仍由 React Flow 测量。
仅在渲染投影中添加该信息，不复制到持久文档，也不为内容尺寸不确定的节点预设锚点。

## 验证入口

- `bun test apps/web/src/features/workflow-canvas`
- `bunx --no-install playwright test --config playwright.canvas-ui.config.ts`
- `bun run build:web`

浏览器回归覆盖分组四向扩容、兄弟节点绝对位置、拖动期间文档不变、松手写回、
重新投影和撤销；真实 `CanvasHost` 还覆盖浅色 / 深色下的底色、hover、选中与拖动层级，
以及大画布交互期间可见预览 DOM 保持挂载、离屏节点继续裁剪。
这些测试使用本地 Yjs 或模拟 HTTP / WebSocket，不等同于线上多客户端同步验收。

## React Flow 依据

通过 Context7 查阅当前文档，同时核对项目实际加载的 `@xyflow/react` 12.10.2：

- [Sub Flows](https://reactflow.dev/learn/layouting/sub-flows)：父节点需要排在后代之前，`parentId` 定义相对坐标关系。
- [ReactFlow API](https://reactflow.dev/api-reference/react-flow)：选中抬层与可见元素裁剪均为渲染配置，裁剪具有额外计算开销。
- [Performance](https://reactflow.dev/learn/advanced-use/performance)：保留组件 memo、细粒度订阅及独立选择状态，不能用丢弃预览替代性能治理。
