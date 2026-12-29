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
  bindSession(id: CanvasId, sessionId: SessionId): SessionId
  canvasForSession(sessionId: SessionId): CanvasId | undefined
  apply(id: CanvasId, ops: CanvasOp[], origin: CanvasOrigin): ApplyResult
  undo(id: CanvasId, scope: UndoScope): void
  redo(id: CanvasId, scope: UndoScope): void
  fingerprint(id: CanvasId): string
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): CanvasChange[]
}

interface CanvasSyncService {
  snapshot(id: CanvasId, stateVector?: Uint8Array): { seq: number; update: Uint8Array }
}

interface CanvasSyncRemote {
  snapshot(id: CanvasId, stateVector?: string): { seq: number; update: Uint8Array }
  open(id: CanvasId, afterSeq: number, signal?: AbortSignal): RemoteStream<{ seq: number; update: string }, { appliedSeq: number }>
}

interface CanvasClientRemote {
  apply(id: CanvasId, ops: CanvasOp[]): ApplyResult
  undo(id: CanvasId): void
  redo(id: CanvasId): void
}
```

Host 的 `canvasForSession` 仅按当前执行会话查询未删除的绑定画布，未绑定时返回 `undefined`。绑定先于 Session 创建，读取 `canvases.session_id` 时须允许 Session 尚不存在。该查询与绑定均不对 Client 开放。

助手的操作目标由 `ctx.canvasSelection` 解析。会话的 `hua/canvas-selected` 事件记录真实会话 ID、画布 ID 和来源（新建、打开或自动创建）。客户端读取 `huaCanvas` 投影。值为 null 时沿用主画布，没有主画布时，读取返回空结果，首次写入时按对话主题自动创建。显式选择的画布已删除时，工具提示助手列出或新建画布，禁止回写原主画布。多个会话对同一画布的操作按真实 sessionId 与 callId 区分撤销来源。

`apply` 返回 `{ seq, created: Record<string, NodeId> }`。只有调用者给出的非空 `tempId` 会写入映射，同批重复则整批拒绝。节点省略 frame 时，空画布从原点开始，否则取已有节点包围盒右边界外 240 像素，为两侧连接点留出空间，纵坐标与包围盒顶部对齐。计算右边界时优先使用显式宽度，缺省时使用与客户端共用的各类型默认宽度，同批前序操作参与计算。

M0 的 `ctx.canvas` 已实现创建、列表、快照读取、主会话绑定，以及文本节点新增、修改和移动。`bindSession` 仅供 Host 内部调用，在 SQLite 事务中首次写入 `canvases.session_id`，后续调用返回已有 Session ID，不覆盖现有绑定。`ensureMainSession(canvasId)` 是 UI-LAYOUT 暴露给 Client 的首条消息命令。M0 `apply` 仅接受文本节点的 `add_node`、`update_node` 与 `move`，其他 op 整批拒绝；M1 再开放其余节点类型、连线、删除、文本区间编辑、撤销、变化记录与 fingerprint。

全部写操作在 Host 验证完整输入后进入单一事务，并由 `writeNode`、`writeEdge` 写入 Y.Doc。任何一个 op 非法时整批拒绝。Remote Controller 从已认证连接解析 `clientId`，为 `apply`、`undo`、`redo` 传入 `{ author: 'person', clientId }`。Remote 参数不接受调用方指定的来源、客户端身份或撤销范围。只有 Host 内的工具和流程调用方可以通过 `ctx.canvas` 传入 `agent`、`plan` origin。

首次打开和重连调用 unary `canvasSync.snapshot`。Host 在同一房间读临界区从已持久化状态取得 `seq` 与 Yjs 差量。省略 state vector 时返回全量。Typert 的 `Uint8Array` codec 适用于 unary 返回值，state vector 作为入参需由通道层编码为 base64。现行 HTTP unary 路径没有应用层响应大小上限，M1 返回单个二进制附件。SQLite 与进程内接口使用原始字节。

Client 应用快照后以 `afterSeq = seq` 开流。Host 在房间中原子登记订阅并取得持久化水位，按序重放水位前的缺失更新，再发送之后的已提交更新。下行帧携带 seq 和 base64 update，Client 应用后用 `appliedSeq` 确认，Host 收到相应确认后再发送下一笔。已应用的 seq 可丢弃。日志已压缩、单笔编码超过可用帧预算、确认超时或 seq 不连续时，结束该流并用镜像的 state vector 重新取 unary 快照。确认超时通过 Host Config 配置，帧预算按实际 transport 配置解析。

`local_upload` 节点按画布 ID 和节点 ID 持有原件的持久引用（`canvas_node`，角色 `source`）。新增、替换、移除、撤销和重做时，Host 在画布更新事务内同步引用。最后一个引用释放后，原件才进入 MED 的回收等待期。撤销删除可恢复仍在回收站保留期内的原件。

M1 支持 `image_generation`、`text`、`local_upload` 节点及 add/update/remove/connect/disconnect/move/replaceTextRange ops。分组支持用 `emptyPosition` 创建空组，空组使用自身位置与尺寸，有成员时按包围盒显示。移出或删除最后一个成员保留分组，显式解组才移除容器。`attach_to_group` 将同级节点加入已有分组，可为单个节点指定画布落点。Host 核验运行状态和嵌套关系，移动与入组按同一个 origin 一次撤销。

`replaceTextRange` 携带节点、字段、确认镜像的 `baseSeq`、UTF-16 半开区间 `[from, to)` 与插入文本。Host 按 seq 使用字段增量将区间映射到当前 `Y.Text`，再原位删除和插入。区间之前的编辑平移坐标，区间之后的编辑保留原坐标。与待替换区间相交的编辑、在同一点竞争的插入、字段被删除或替换、缺少用于映射的历史，均返回 `HUA_CANVAS_TEXT_CONFLICT`。初始和映射后的区间均须有效且不得切开代理对。字段增量按实际已提交事务记录，包含撤销和重做。历史保留量由 Host Config 配置。

## 4. 数据

| 实体 | 存储 | 内容 |
|---|---|---|
| `canvases` | hua.db | 标题、项目、可空的主会话 `session_id`、创建与更新时间、软删除时间 |
| `canvas_updates` | hua.db | 画布 ID、递增 seq、Yjs update BLOB、origin JSON、时间 |
| `canvas_snapshots` | hua.db | Y.Doc state、state vector、覆盖的最后 seq、时间 |
| `canvas_view_state` | hua.db | 每视图 viewport、缩放、折叠状态，不参与撤销 |
| 节点、边、布局、版本引用、选中版本 | `canvas_updates` / `canvas_snapshots` | Yjs 二进制，不放媒体字节 |
| 节点运行态、flow 状态 | FLW 表 | 不进入 Y.Doc 与用户撤销历史 |

Y.Doc 使用嵌套 `Y.Map` 保存节点，节点位置和尺寸独立存储。提示词与文本用 `Y.Text`。所有节点写入经唯一的 Host `writeNode`。Yjs 格式必须可通过日志与快照重建，具体字段以 B0 contracts 评审结果为准。

压缩将有效 state 写入新快照，只删除已被快照覆盖的更新。启动时加载最新有效快照并重放后续更新，再执行 `validateCanvas`。若快照或更新日志损坏、序号不连续、origin 无效或节点投影无法验证，Host 拒绝打开该房间、保留完整更新日志并记录错误；不得跳过损坏更新后继续写入或压缩。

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

稳定错误包括 `HUA_CANVAS_NOT_FOUND`、`HUA_CANVAS_NODE_NOT_FOUND`、`HUA_CANVAS_OP_INVALID`、`HUA_CANVAS_GRAPH_INVALID`、`HUA_CANVAS_SYNC_INVALID` 与 `HUA_CANVAS_STORAGE_FAILED`。批次校验在修改前完成。持久化失败不得对调用方报告成功，房间需从最后持久化序号恢复或停止接受写入。损坏日志使房间保持不可用，直到数据被明确修复。

Host 重启后从 snapshot + update log 重建。M1 的 UndoManager 历史在内存中保存，重启后两栈为空，UI 正常禁用撤销和重做。person UndoManager 按认证连接身份追踪用户事务，`captureTimeout` 由 Host Config 配置，窗口内的连续文本输入可合并。Ctrl+Z 只回退用户自己的操作；卡片上显式撤销某次 Agent 工具调用使用独立的授权命令。

## 9. 性能预算

- 500 节点 `read(summary)` < 50ms。
- 10 op 的 `apply` < 20ms。
- 1000 节点恢复和打开画布 < 1s。
- 更新日志压缩不得阻塞同步请求；内存变化缓冲可由持久化 seq 重建。

## 10. 测试计划

- CanvasOp schema 与图约束的全批原子拒绝。
- M0 文本节点新增、修改、移动的 Host 服务调用与重启恢复；非法 op 不能留下部分更新。
- 两次主会话绑定返回同一个 Session ID，后一次调用不能覆盖首次绑定。
- `writeNode` 写入和旧 JSON 节点迁移、Y.Text 原位更新、损坏节点检测。
- 按 origin 撤销与重做，agent 与 person 更新交错；重启后撤销栈为空。
- SQLite 日志重放、压缩后恢复、进程重启与存储失败。
- Unary 二进制全量与差量、快照期间提交、流重放到实时更新的切换、日志压缩或超大更新后重取快照、取消与权限拒绝。
- 非重叠文本编辑映射、重叠冲突与历史不足；Remote 拒绝调用方声明来源或撤销范围。
- UI 和 Agent 同时调用同一服务方法的集成测试。
- 500/1000 节点读写、恢复、流量和内存基准。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| Canvas 定义与 provider | 4 人日 | F7a、F7b、S1 |
| ops、校验、undo、变化流 | 3 人日 | provider |
| Remote Controller 与同步 | 2 人日 | provider、F2、S1 |

## 12. 存储格式兼容

读取 schema 拒绝未知字段。持久化节点新增字段时，发布顺序必须保证较旧版本能读取较新数据，或在读取前通过单调迁移升级已存储数据。恢复新版云空间备份时，同样遵守该顺序。

## 13. 未决问题

- CNV-3 用 Hua profile 验证二进制快照在实际载体中的内存占用、1000 节点总打开耗时与断线重连。
