# 模块规格：CNV 画布服务与 Yjs provider

- 负责人：E3-codex
- 评审人：B0（接口与契约）、E1（数据库）
- 状态：草稿
- 里程碑：M1
- 相关：ADR-0003、ADR-0004、[B4 画布引擎](../engineering/B4-canvas-engine.md)、[数据归属 §4](../09-data-placement.md#4-画布数据怎么存重点)、[S1](../spikes/S1-canvas-client.md)

## 1. 职责与边界

CNV 在 Host 中持有并写入每张画布的权威 Y.Doc，负责创建、读取、ops、校验、按 origin 撤销与重做、变化记录、fingerprint、更新日志和快照。Renderer 镜像与 Agent 工具均通过本服务修改内容。

CNV 不负责节点 UI、媒体文件内容、生成任务状态机、Session 生命周期、项目归属或 PlanGraph 生成。生成任务与节点运行态分别由 TSK、FLW 维护。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/canvas` | Service Definition、CanvasOp、错误码、节点与快照类型 | `ctx.canvas` |
| `@hua/canvas-yjs` | provider、房间、唯一写函数、SQLite 持久化、校验、UndoManager、变化流 | `ctx.canvasYjs`（内部） |
| `@hua/canvas-sync` | Remote Controller 与双向 Yjs Remote stream | `ctx.canvasSync`（内部） |

依赖方向为 `canvas-yjs → canvas + db`、`canvas-sync → canvas + canvas-yjs + remotes`。Agent 工具与 Client 只依赖 `@hua/canvas` 定义。

## 3. 服务接口

```ts
interface CanvasService {
  create(input: { title: string; projectId?: ProjectId }): CanvasMeta
  list(filter: CanvasFilter): CanvasMeta[]
  read(id: CanvasId, query?: CanvasQuery): CanvasSnapshot
  apply(id: CanvasId, ops: CanvasOp[], origin: CanvasOrigin): ApplyResult
  undo(id: CanvasId, scope: UndoScope): void
  redo(id: CanvasId, scope: UndoScope): void
  fingerprint(id: CanvasId): number
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): CanvasChange[]
}

interface CanvasSyncService {
  syncSince(id: CanvasId, stateVector: Uint8Array): AsyncIterable<Uint8Array>
}

interface CanvasSyncRemote {
  open(id: CanvasId, clientId: CanvasClientId, signal?: AbortSignal): RemoteStream<{ update: string }, { stateVector: string }>
}
```

全部写操作在 Host 验证完整输入后进入单一事务，并由 `writeNode`、`writeEdge` 写入 Y.Doc。任何一个 op 非法时整批拒绝。普通 `apply` 由 UI、工具、流程节点结果回写共同调用，均需明确 origin。

`CanvasSyncService` 由 Host provider 实现，state vector 与已持久化更新使用 `Uint8Array`。`CanvasSyncRemote` 是 `@hua/canvas-sync` 面向 Client 的 wire adapter，帧中使用 base64 字符串以符合 Remote stream 的 JSON 限制。Host adapter 解码上行 state vector 后调用 service，再编码下行更新；Client adapter 在应用 Host 更新前解码。SQLite 保存原始 Yjs BLOB。Remote stream 丢失后以 state vector 重新同步。

M1 支持 `image_generation`、`text`、`local_upload` 节点及 add/update/remove/connect/disconnect/move ops。分组、接续和 PlanGraph 在后续阶段实现。

## 4. 数据

| 实体 | 存储 | 内容 |
|---|---|---|
| `canvases` | hua.db | 标题、项目与 Session 关联、创建与更新时间、软删除时间 |
| `canvas_updates` | hua.db | 画布 ID、递增 seq、Yjs update BLOB、origin JSON、时间 |
| `canvas_snapshots` | hua.db | Y.Doc state、state vector、覆盖的最后 seq、时间 |
| `canvas_view_state` | hua.db | 每视图 viewport、缩放、折叠状态，不参与撤销 |
| 节点、边、布局、版本引用、选中版本 | `canvas_updates` / `canvas_snapshots` | Yjs 二进制，不放媒体字节 |
| 节点运行态、flow 状态 | FLW 表 | 不进入 Y.Doc 与用户撤销历史 |

Y.Doc 使用嵌套 `Y.Map` 保存节点，节点位置和尺寸独立存储。提示词与文本用 `Y.Text`。所有节点写入经唯一的 Host `writeNode`。Yjs 格式必须可通过日志与快照重建，具体字段以 B0 contracts 评审结果为准。

压缩将有效 state 写入新快照，只删除已被快照覆盖的更新。启动时加载最新有效快照并重放后续更新，再执行 `validateCanvas`。检测到无效更新时以最后有效状态恢复并记录日志，不静默修复节点。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/canvas/changed` | 持久化一笔内容事务后 | canvasId、seq、origin、changes | facts、远端镜像 |
| `hua/canvas/run-state` | SQLite 中运行态变化后 | run 与 node state 投影 | UI、工具卡片 |

运行态事件由 FLW 定义与发布。CNV 更新事件不携带提示词全文或媒体内容。

## 6. 给模型的工具

CNV 不注册工具。E4 的 `canvas_read`、`canvas_add_nodes`、`canvas_update_node` 使用本 Service Definition。Agent 一次工具调用的多个 op 使用同一个 `{ author: 'agent', sessionId, callId }` origin。

## 7. 给人的 UI

CNV 不渲染 UI。画布 Client 以 Host 下发的 state update 更新 Y.Doc 镜像，查询加载、op 错误及连接状态由 UI-CANVAS 显示。

## 8. 失败与恢复

稳定错误包括 `HUA_CANVAS_NOT_FOUND`、`HUA_CANVAS_OP_INVALID`、`HUA_CANVAS_GRAPH_INVALID`、`HUA_CANVAS_SYNC_INVALID` 与 `HUA_CANVAS_STORAGE_FAILED`。批次校验在修改前完成。持久化失败不得对调用方报告成功，房间需从最后持久化序号恢复或停止接受写入。

Host 重启后从 snapshot + update log 重建。Client Remote stream 断开后丢弃该流句柄，重连时发 state vector。撤销只回退指定来源在其 UndoManager 中追踪的更新，person undo 不纳入 agent 或 plan origin。

## 9. 性能预算

- 500 节点 `read(summary)` < 50ms。
- 10 op 的 `apply` < 20ms。
- 1000 节点恢复和打开画布 < 1s。
- 更新日志压缩不得阻塞同步请求；内存变化缓冲可由持久化 seq 重建。

## 10. 测试计划

- CanvasOp schema 与图约束的全批原子拒绝。
- `writeNode` 写入和旧 JSON 节点迁移、Y.Text 原位更新、损坏节点检测。
- 按 origin 撤销与重做，agent 与 person 更新交错。
- SQLite 日志重放、压缩后恢复、进程重启与存储失败。
- Remote stream 双向 Yjs sync，并发操作后的多镜像收敛、base64 编码往返、断线 state vector 恢复、取消与权限拒绝。
- UI 和 Agent 同时调用同一服务方法的集成测试。
- 500/1000 节点读写、恢复、流量和内存基准。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| Canvas 定义与 provider | 4 人日 | F7a、F7b、S1 |
| ops、校验、undo、变化流 | 3 人日 | provider |
| Remote Controller 与同步 | 2 人日 | provider、F2、S1 |

## 12. 未决问题

- contracts 对节点身份字段、mediaSlots 和 mediaView 的最终定义。
- Remote stream 默认上行缓冲 256 KiB、下行缓冲 1 MiB。需测量 JSON 与 base64 开销并确定大快照分块策略。
- B0 评审 S1 通道选择与错误码。
