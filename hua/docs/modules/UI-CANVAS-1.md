# 模块规格：UI-CANVAS-1 画布外壳与同步

- 负责人：E3-codex
- 评审人：B0、E1（构建与应用组合）
- 状态：草稿
- 里程碑：M1
- 相关：ADR-0003、ADR-0008、[B5 创作界面](../engineering/B5-creation-ui.md)、[S1](../spikes/S1-canvas-client.md)、CNV

## 1. 职责与边界

提供 React Flow 外壳、Host Y.Doc 镜像、画布打开与同步、视口、选择、平移缩放和按来源撤销入口。画布只读自 Y.Doc 镜像。所有持久内容修改通过 CNV 的 Host 服务校验和写入。

不负责节点领域执行、任务状态、媒体处理或图存储。运行态由 `hua/canvas/run-state` 事件投影到节点组件，不写入镜像。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/ui-canvas` | Client 插件、React Flow 页面、节点 UI 注册表、镜像订阅 | `ctx.remote.canvas`、`ctx.remote.canvasSync`、`ctx.remote.$on` |
| `@hua/ui-canvas` | 定义 `NodeUiDefinition` 与节点注册表扩展类型 | Client slots 与 plugin registration |

UI-CANVAS-1 使用 `@xyflow/react`、`yjs`、`y-protocols`。Y.Doc 镜像只允许同步 provider 应用 Host 更新；React Flow 手势转换为 `CanvasOp` 或位置更新请求。

## 3. 服务接口

Client 消费的 Host 接口：

```ts
interface CanvasClientRemote {
  read(id: CanvasId, query?: CanvasQuery): Promise<RemoteResult<CanvasSnapshot>>
  apply(id: CanvasId, ops: CanvasOp[], origin: CanvasOrigin): Promise<RemoteResult<ApplyResult>>
  undo(id: CanvasId, scope: UndoScope): Promise<RemoteResult<void>>
  redo(id: CanvasId, scope: UndoScope): Promise<RemoteResult<void>>
  open(id: CanvasId, clientId: CanvasClientId, signal?: AbortSignal): RemoteStream<{ update: string }, { stateVector: string }>
}
```

同步流上行发送 base64 state vector，下行接收并应用 Host 的 base64 update。创建节点、改字段、连接等离散操作调用同一个 `canvas.apply()` 服务，与 Agent 工具共用路径。交互过程不能直接持久化改动到独立 React store。

节点组件注册表使用 `{ type, render, inspector?, defaultSize, handles }`。新增节点组件通过受控注册点加入，不修改图数据层。

## 4. 数据

Y.Doc 镜像是画布内容的只读投影，生命周期从打开画布开始，到切换画布或插件释放时销毁。React Flow nodes/edges 从 Y.Doc 以节点粒度派生，避免全图重渲染。Viewport 与窗口布局状态持久化在 `canvas_view_state`，不进入 Y.Doc undo 历史。选中与拖拽状态是临时 UI 状态。

用户输入和拖动预览留在临时 UI 状态。Host 持久化后广播更新，由镜像刷新节点。M1 拖动位置以合并后的 move ops 提交，降低高频写量。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/canvas/run-state` | 节点排队、运行或完成时 | nodeId、status、error summary、genTaskId | 节点状态视图 |
| `hua/canvas/changed` | Host 接受内容更新 | seq、origin、change summary | Agent 修改标记、节点投影 |

Client 不自行广播权威变化事件。

## 6. 给模型的工具

无。Agent 工具由 E4 提供并通过 CNV Service Definition 修改画布。

## 7. 给人的 UI

- React Flow 提供 canvas viewport、选择框、平移缩放、节点聚焦和快捷键。
- 工具栏提供撤销、重做、适配视图和新建节点入口。
- 页面包含加载 spinner、空画布引导、Host/同步失败提示与重试。
- 同步断开时展示明确状态，保留当前可见数据；恢复连接后重新发送 state vector，不假报已同步。
- 样式使用 Tailwind 4 CSS-first 入口，映射 `--dsw-alias-*` token，开启包级样式隔离。

## 8. 失败与恢复

Host 拒绝 op 时不将本地预览作为成功结果，显示本地化错误，重新读取 Host 快照。Remote stream 载体断开时释放旧句柄，保留最近 Host 确认镜像，打开新流后执行 state vector 同步。切换 canvasId 时旧流、事件订阅、observer 与 Y.Doc 全部清理。

## 9. 性能预算

- 1000 节点平移和缩放 ≥ 50fps。
- 1000 节点打开 < 1s。
- 单节点字段改变只渲染受影响节点及必要连线。
- 画布节点只加载媒体缩略图；查看器再加载大图或视频。

## 10. 测试计划

- Host snapshot 到 Y.Doc 镜像的状态重建与 sync uplink/downlink。
- 并发 UI 与 Agent ops 的镜像收敛，以及拒绝写入后的预览恢复。
- teardown 关闭 Remote stream、Y.Doc observer 和事件订阅。
- React Flow 的选择、移动、撤销、重做与错误反馈。
- 1000 节点开画布时间与平移缩放帧率基准。
- Playwright 检查空画布、加载失败、断线和重连状态。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| React Flow 外壳与镜像绑定 | 2 人日 | CNV-3、F2 |
| 选择、快捷键、undo/redo | 1 人日 | CNV-2 |
| 视口、性能优化与端到端检查 | 1 人日 | UI-LAYOUT、S1 |

## 12. 未决问题

- Host Remote 需要基于已认证的来源区分带 `person` 与 agent origin 的权威事务。
- 高频 move ops 的节流窗口和保存确认交互，以性能原型和拖动体验评审确定。
