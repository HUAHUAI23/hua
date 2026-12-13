# B4 · 画布引擎（Host）

## 1. 定位与能力要求

**定位**：画布的权威数据与执行引擎。人在界面上的操作、Agent 的工具调用、链路生成的节点计划，最终都汇入 B4 的同一个 Y.Doc；节点的运行（单节点、A→B 流程、接续）也由 B4 编排。

**能力要求**：CRDT（Yjs：Y.Map / Y.Text、事务与 origin、UndoManager、state vector、更新编码）、图算法（拓扑排序、环检测、子图）、状态机与并发调度、数据校验。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| `ctx.canvas`：画布的创建与列表、读取、ops、校验、撤销与重做、变化流、fingerprint | 画布的渲染与交互（B5） |
| Y.Doc 持久化（更新日志 + 快照 + 压缩）与同步通道 | 项目归属（B2 的 projects） |
| PlanGraph 收敛插入（链路产出的节点计划落到画布上） | PlanGraph 的生成（B7 的编译器） |
| `ctx.flows`：输入解析、单节点运行、分组 DAG 运行、接续、运行态、取消 | 生成任务本身（B3） |
| 「有效输出」规则（选定的版本，或最新的成功版本） | 尾帧的抽取（B2） |
| 节点类型注册机制（Host 侧：schema + 输入解析 + 任务组装） | 节点的 UI 渲染（B5） |

## 3. 交付的包

| 包 | 角色 | 里程碑 |
|---|---|---|
| `@hua/canvas` | 服务定义：类型、ops、错误码；Y.Doc 的读写函数（唯一写入口） | M1 |
| `@hua/canvas-yjs` | provider：房间管理、持久化、校验、撤销、变化流 | M1 |
| `@hua/canvas-sync` | Remote Controller + Yjs 同步通道（按 S1 的结论实现） | M1 |
| `@hua/canvas-plan` | PlanGraph 收敛插入 | M3（M1 先定义接口） |
| `@hua/flows` | 流程执行 | M2 |

## 4. 架构

```text
              人（Renderer 镜像）            Agent 工具 / 链路
                    │ y-protocols                 │ ctx.canvas.apply(ops) / insertPlan(plan)
                    ▼                             ▼
            ┌──────────────── CanvasRoom（每个打开的画布一个）────────────────┐
            │ Y.Doc  ── observeDeep ──▶ 变化流（谁、改了什么）──▶ fingerprint │
            │   │                                                             │
            │   ├─ 写入：writeNode / writeEdge（唯一写入口，带 origin）       │
            │   ├─ 校验：validateCanvas（加载、压缩、apply 时）                │
            │   └─ UndoManager（按 origin 分别追踪）                          │
            └───────┬─────────────────────────────────────────────────────────┘
                    │ 更新（二进制）
                    ▼
     canvas_updates（追加日志）──定期压缩──▶ canvas_snapshots

ctx.flows.run(canvasId, target) ──▶ 解析输入（槽位 + 连线 + 有效输出）──▶ genTasks.create（B3）
          ▲                                                                   │
          └──────── hua/task/settled ◀───────────────────────────────────────┘
                   写回节点版本（Y.Doc）+ 运行态（SQLite）
```

## 5. 关键设计

### 5.1 Y.Doc 结构（移植 mina 的约定）

```text
Y.Doc
 ├─ nodes:       Y.Map<nodeId, Y.Map>     节点数据：id、createdBy（创建者：person / agent / plan）、data.nodeType、
 │                                          data.title、data.prompt（Y.Text）、data.model、data.params、
 │                                          data.mediaSlots、data.mediaView、data.planIdentity（M3）…
 ├─ nodeFrames:  Y.Map<nodeId, {position, size, parentId}>   布局与数据分开存，减少冲突
 ├─ edges:       Y.Map<edgeId, {source, sourceHandle, target, targetHandle, kind}>
 └─ meta:        Y.Map（画布级设置：画幅、默认模型、真人模式 …）
```

沿用 mina `yjs-storage-invariants.md` 的不变量：

1. `nodes` 的值必须是嵌套的 `Y.Map`，不允许直接写入普通对象；
2. 所有节点写入都必须经过 `writeNode`（唯一入口），身份字段每次无条件写入；
3. `prompt`、`text` 这类文本字段使用 `Y.Text`，原地替换内容；
4. 读取时遇到损坏的节点直接报错（开发环境），不做静默修复；
5. `validateCanvas` 是不变量检测器，不是数据清洗工具。

JSON 形式（读取结果、`NodeInit`、`NodePatch`、边）以 `@hua/contracts` 为准。

**节点类型**（M1：`image_generation`、`text`、`local_upload`；M2：`video_generation`、`flow_group`、`node_group`、`document_ref`）。边的 `kind`：`media`（槽位输入）、`continuation`（接续）、`reference`。

**运行态不放进 Y.Doc**：`flow_node_states`（运行中、排队、失败原因、关联的任务）存放在 SQLite 中，通过事件推送给界面；Y.Doc 只保存「用户可编辑的内容」和「选定的输出版本」（`mediaView`）。原因：运行态变化频繁，不需要撤销，也不需要同步到其他设备。

### 5.2 持久化与压缩

```text
canvases(id, title, project_id?, session_id?, created_at, updated_at, deleted_at)
canvas_updates(canvas_id, seq, update BLOB, origin_json, created_at)    -- 追加日志
canvas_snapshots(canvas_id, state BLOB, state_vector BLOB, last_seq, created_at)
```

- 每次事务产生的更新追加到 `canvas_updates`；
- 满足条件（更新数 > 500，或空闲 30 秒）时做压缩：快照 + 重放 → 导出新快照 → **只删除已被快照覆盖的 seq**；
- 加载 = 最新快照 + 重放之后的更新 → `validateCanvas`；
- 如果快照、更新、origin、序号或节点投影无效：拒绝打开该房间，保留更新日志并记录错误；不得跳过损坏更新后继续写入或压缩。

### 5.3 ops 与 origin

```ts
type CanvasOp =
  | { op: 'add_node'; node: NodeInit; frame?: FrameInit; tempId?: string }
  | { op: 'update_node'; nodeId: NodeId; patch: NodePatch }        // 文本字段走 Y.Text
  | { op: 'remove_node'; nodeId: NodeId }
  | { op: 'connect'; edge: EdgeInit } | { op: 'disconnect'; edgeId: EdgeId }
  | { op: 'group'; nodeIds: NodeId[]; kind: 'flow_group' | 'node_group' } | { op: 'ungroup'; groupId: NodeId }
  | { op: 'move'; frames: Record<NodeId, FrameInit> }
interface Origin { author: 'person' | 'agent' | 'plan'; sessionId?: string; callId?: string }
```

- `apply` = **校验所有 op → 在一个 Y 事务中执行**；有一个 op 不合法，整批都不执行，并返回错误码与原因（Agent 需要拿到可理解的错误）。
- 新节点的位置：Agent 不需要关心坐标；没有给出 `frame` 时，由 B4 的自动布局放在相关节点附近（简单规则即可，例如沿下游方向排列、避开重叠）。
- **撤销**：每个房间按 origin 维护 UndoManager；Agent 一次工具调用的全部修改合并为一个撤销单元。用户 Ctrl+Z 只撤销自己的修改，卡片命令可显式撤销某次 Agent 调用。M1 历史保存在内存中，Host 重启后清空，界面正常禁用空栈按钮。

### 5.4 变化流与 fingerprint（供 B6 的事实注入使用）

- 订阅 `observeDeep`，把每次事务归纳为变化记录：`{ seq, origin, kind: 'node_added' | 'node_removed' | 'field_changed' | 'edge_changed' | 'output_selected', nodeId, field? }`，保存在内存中的环形缓冲区，并且可以从 `canvas_updates` 重建。
- `fingerprint(canvasId)` = 最新的 seq；`describeChanges(canvasId, sinceSeq, { excludeOrigin })` 返回归并后的变化（同一节点的多次修改合并为一条）。

### 5.5 PlanGraph 收敛插入（移植 mina `plan-projection`）

- 带身份的计划项（`identity`：镜头或资产变体）→ 稳定节点 id = hash(identityKey + 节点角色)；
- 已存在的节点就地更新：**保留用户的布局和成功的输出**；输出所依赖的输入变化时，把输出标记为过期（stale）；
- 如果用户在上次投影之后手动修改过提示词（通过 `projectedPromptHash` 判断），则**跳过该提示词**，不覆盖人的修改，并在结果中报告；
- 报告孤儿节点（计划中已经不存在的节点），提供显式的清理操作，不自动删除；
- 不带身份的计划项每次都新增节点（发散式）。

### 5.6 流程执行（M2）

```text
flow_runs(id, canvas_id, target_kind: 'node' | 'group', target_id, status, origin_json, created_at, settled_at)
flow_node_states(run_id, node_id, status, gen_task_id, error_code, error_detail, started_at, settled_at)
```

- **输入解析**（移植 mina 的 media resolver）：每个节点按自己的 `mediaSlots` 收集输入，来源包括上传的媒体、上游节点的**有效输出**、资产图片（`@ref`，M3）；按 ModelSpec 的能力上限检查数量。
- **有效输出规则**（mina 设计稿 37）：有选定的版本就用选定的版本；没有选定时，使用最新的**成功**版本；从来没有成功过，就报「没有输出」。
- **单节点运行**：解析输入 → 组装 `GenerationTaskDraft` → `genTasks.create(origin = canvas_node)` → 监听 settled → 把新版本写入节点（`mediaView` 版本列表，origin = `plan` 或运行发起者）。
- **分组 DAG 运行**：分组内做拓扑排序（检测环）；就绪的节点并发提交（受并发上限控制）；某个节点失败 → 它的下游标记为「因上游失败跳过」，其他分支继续执行；整个运行可以取消。
- **接续**：`continuation` 边 → 下游节点的首帧 = 上游节点有效输出的尾帧（调用 B2 的 `derive(tail_frame)`）；上游换了版本，下游标记为过期。
- **幂等**：运行节点的幂等键为 `<runId>:<nodeId>`；重启后从 `flow_node_states` 恢复。

### 5.7 同步通道

- Renderer 首次打开与重连时调用 unary snapshot，返回二进制 Yjs 差量与持久化 seq，再从该 seq 通过 Remote stream 重放并接收后续更新。wire 入参 state vector 使用 base64，进程内接口与 unary update 返回值使用 Uint8Array。
- Renderer 通过画布 ops 提交用户修改，Remote Controller 从认证连接决定 person origin。Host 校验、写入并持久化后向镜像广播，Client 不能自行声明 agent/plan 来源。
- [S1](../spikes/S1-canvas-client.md) 采用 harness connection；stream 中的增量使用 base64。缺失日志或超大单笔更新时重新取 unary 差量，时序与文本区间编辑规则见 [CNV `3](../modules/CNV.md#3-服务接口)。

## 6. 对外接口

```ts
interface CanvasService {
  create(input: { title: string; projectId?: ProjectId }): CanvasMeta
  list(filter: CanvasFilter): CanvasMeta[]
  read(id: CanvasId, query?: { nodeIds?: NodeId[]; depth?: 'summary' | 'full' }): CanvasSnapshot
  apply(id: CanvasId, ops: CanvasOp[], origin: Origin): ApplyResult           // { nodeIds: Record<tempId, NodeId> }
  insertPlan(id: CanvasId, plan: PlanGraph, origin: Origin): InsertPlanResult  // M3
  fingerprint(id: CanvasId): string
  describeChanges(id: CanvasId, sinceSeq: number, opts?: { excludeOrigin?: Origin['author'] }): CanvasChange[]
  undo(id: CanvasId, scope: Origin): void; redo(id: CanvasId, scope: Origin): void
  registerNodeType(def: NodeTypeDefinition): Disposable   // schema + 输入槽位 + 任务组装（Host 侧）
}
interface Flows {
  run(canvasId: CanvasId, target: { nodeId: NodeId } | { groupId: NodeId }, origin: Origin): FlowRun
  cancel(runId: FlowRunId): Promise<void>
  status(runId: FlowRunId): FlowRunView
  nodeState(canvasId: CanvasId, nodeId: NodeId): NodeRunState | undefined
  effectiveOutput(canvasId: CanvasId, nodeId: NodeId): MediaObjectId[] | undefined
}
```

| 依赖 | 来自 |
|---|---|
| `huaDb`、`mediaStore`、`mediaDerive`（尾帧）、`projects` | B2 |
| `genTasks`、`generation.spec`（能力上限、参数校验） | B3 |
| 画布 schema、PlanGraph schema | B0 contracts |
| PlanGraph 的生成 | B7 |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `packages/contracts/src/modules/canvas/*` | 1,035 | 节点与边的 schema、分组转换、计划投影：**直接移植**（随 B0） |
| `apps/api/src/modules/workflows`（validation、graph、group-conversion、media/*、run-executor、node-executor、run-state、collaboration） | 7,235 | 校验、图遍历、输入解析、运行状态机、Yjs 更新日志与压缩：移植，去掉多副本租约与对账 |
| `apps/web/src/features/workflow-canvas/sync`、`domain`、`store` | （属于 web 的 4.1 万行） | `writeWorkflowNode`、`readWorkflowNodeFromYjs` 等写入与读取函数：移到 Host 侧 |
| `docs/design/yjs-storage-invariants.md`、`workflow-yjs-ssot-storage-refactor.md`、`workflow-canvas-collaboration/*`、`media-object-workflow-input-architecture.md`、`agent-plaza/36–40` | — | 设计依据 |

## 8. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0 | S1（与 B5 一起）：同步通道方案、1000 节点的性能 |
| M1 | canvas 服务定义 + Yjs provider（持久化、压缩、校验）、ops、撤销、变化流、同步通道；3 种节点类型 |
| M2 | 全部节点类型；flows（单节点、分组 DAG、接续、运行态、取消）；有效输出规则 |
| M3 | PlanGraph 收敛插入；节点类型注册开放给 B7 |

## 9. 验收标准

- 人和 Agent 同时修改同一个画布，结果收敛，不丢更新；
- 进程被杀死后重启，画布内容与杀死前最后一次提交的事务一致；
- 500 个节点时 `read(summary)` < 50ms，`apply`（10 个 op）< 20ms；1000 个节点的画布加载 < 1s；
- 非法的 op 整批拒绝，错误信息能让模型自行改正；
- DAG 运行：失败节点的下游被跳过，其他分支正常完成；取消后不会再提交新的任务；
- 收敛插入：重复插入同一份计划不产生重复节点；人手动改过的提示词不会被覆盖。

## 10. 风险

| 风险 | 应对 |
|---|---|
| Yjs 走 harness 通道的可行性 | S1 先验证；后备方案是独立的 WebSocket 路由 |
| 大画布的内存与快照体积 | 媒体只存引用；定期压缩；必要时按画布懒加载房间、空闲时卸载 |
| 撤销语义复杂（人与 Agent 交错修改） | 按 origin 分别追踪；先保证「撤销 Agent 本次调用的修改」这一核心场景 |
