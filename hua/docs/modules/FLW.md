# 模块规格：FLW 画布流程运行

- 负责人：E4-codex（FLW-1a）
- 评审人：E7-slot
- 状态：评审中
- 里程碑：M2
- 相关：[B4 §5.6、§6](../engineering/B4-canvas-engine.md#56-流程执行m2)、[ADR-0004](../adr/0004-local-first-data.md)、[#164](https://github.com/HUAHUAI23/hua/issues/164)

## 1. 职责与边界

FLW 管理一次节点或分组运行及其成员状态。CNV 保存画布内容和成功版本，TSK 提交并跟踪生成任务，MED 提供媒体和尾帧。Host provider 执行单节点和分组运行，解析输入、写回结果并在启动时恢复未结束的运行。内存 fake 供消费方测试。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/flows` | Host 服务定义、迁移注册入口、供 B5/B6 使用的 `createFakeFlows()` | `ctx.flows` |

Host 加载迁移入口时通过 `ctx.effect` 向 `ctx.huaDb` 注册，卸载时释放注册。fake 由测试显式创建，加载迁移不会挂载 fake。

## 3. 服务接口

`FlowRunId` 是包内定义的 UUIDv7 品牌，目标使用 `@hua/ids` 的 `NodeId`，发起者沿用 `@hua/canvas` 的 `CanvasOrigin`。

```ts
interface Flows {
  run(canvasId: CanvasId, target: FlowRunRequest, origin: CanvasOrigin): FlowRun
  cancel(runId: FlowRunId): Promise<void>
  status(runId: FlowRunId): FlowRunView
  activeRuns(canvasId: CanvasId): readonly FlowRunView[]
  nodeState(canvasId: CanvasId, nodeId: NodeId): NodeRunState | undefined
  effectiveOutput(canvasId: CanvasId, nodeId: NodeId): MediaObjectId[] | undefined
  selectOutput(canvasId: CanvasId, nodeId: NodeId, selected: SelectedOutput | null, origin: CanvasOrigin): void
}
```

- `run` 接受一个可运行节点、流程组或普通组，组内须有可运行的生成节点。普通组包含各级子组的图片和视频生成节点，旧资产组和旧分镜组按普通组处理。成员按依赖顺序各运行一次。每次调用创建新运行，返回含 id、画布、目标、来源、状态和时间的快照。真实运行可能产生生成费用。每个成员的任务幂等键为 `<runId>:<nodeId>`。
- `cancel` 停止派发并请求取消未完成的成员，重复调用不改变已结算的结果。已完成的起点仍可用于停止同一条链的后续提交。已产生的费用不保证退回。
- `status` 返回运行快照及 `nodes` 成员状态。运行状态为 `running`、`succeeded`、`failed`、`cancelled`、`unknown`。节点还可处于 `queued` 或 `skipped`。
- `activeRuns` 返回画布上所有仍在运行的流程，包括节点最新状态已被其他运行覆盖的流程。
- `nodeState` 返回该画布中最近发起且包含该节点的运行内的状态。旧运行稍后结束不会覆盖新运行。没有记录时返回 `undefined`。
- `effectiveOutput` 按 CNV 的 `mediaView.selected` 取指定任务和下标的单项数组，否则取最后追加的成功版本的全部媒体。无成功版本返回 `undefined`。运行失败和取消都保留先前的成功输出。
- `selectOutput` 选定图片或视频节点成功版本中的一项媒体，传 `null` 恢复自动跟随。指定的任务或下标不存在时返回 `HUA_FLOW_NO_OUTPUT`，原有选择保持不变。客户端和 Agent 都通过 Host 的画布事务写入 `mediaView.selected`。变化随事务持久化，`describeChanges` 返回带有发起来源的 `output_selected` 记录。
- 三个查询均只读、免费。fake 不调用生成服务，测试可提供分组成员和画布媒体视图，并手动推进成员至终态。

## 4. 数据

运行态仅存于本机 `hua.db`。不写 Y.Doc、Session 或云空间备份队列。迁移模块 `flows` 的 v1 创建两张 STRICT 表，v2 为已有记录补建查询索引，v3 保存分组依赖，v4 保存取消请求。ID、枚举和 JSON 用 TEXT，时间用 INTEGER 毫秒。

| 表 | 字段与约束 | 索引用途 |
|---|---|---|
| `flow_runs` | `id` 主键，`canvas_id`、`target_kind`（node/group）、`target_id`、`status`、`origin_json`、可空 `plan_json`、`cancel_requested`（0 或 1，默认 0）、`created_at`、`updated_at`、可空 `settled_at` | 按画布查最近运行，按状态查待恢复运行 |
| `flow_node_states` | `(run_id, node_id)` 联合主键，`run_id` 引用本模块运行并级联删除，`status`、`created_at`、`updated_at`，可空 `gen_task_id`、`error_code`、`error_detail`、`started_at`、`settled_at` | 按节点查所属运行，按任务定位成员 |

组运行的 `plan_json` 保存成员和前驱节点，向下重跑的单节点运行保存 `predecessorRuns` 对应的生成任务 ID，独立单节点留空。任务创建时把直接前驱任务 ID 交给 TSK。按任务 ID 停止组内成员时，FLW 收到通知就释放排队后继的预留，独立分支仍可运行。TSK 在新提交前核对停止标记。

写入在同步事务中完成。读取时校验持久化来源和 ID，通过 TSK 服务按任务 ID 或幂等键访问任务。取消运行时在同一事务中设置 `cancel_requested`、取消排队成员，并由 TSK 按幂等键禁止各成员的新提交。即使 TSK 先于 FLW 恢复，也会在首次派发前取消已标记的排队任务。错误详情只保存可展示的摘要。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/canvas/run-cancel-requested` | 运行或其任务收到停止请求 | 运行快照和 `related` 集合 | 助手和画布调度器停止派发，同步登记仍活跃的运行 ID，供 FLW 禁止新提交 |
| `hua/canvas/run-state` | 运行创建、成员或运行状态改变的事务提交后，每次提交一次，重复取消不发 | `FlowRunView`，含画布、运行 ID 和成员快照 | B5 画布、B6 工具 |

## 6. 给模型的工具

B6 通过服务提交、查询或取消运行。事件不直接进入模型请求。

## 7. 给人的 UI

B5 可按画布过滤事件，重新打开时通过查询恢复节点状态。本包无界面。

## 8. 失败与恢复

- `FlowError` 继承 `HarnessError`。查询或取消未知运行返回 `HUA_FLOW_RUN_NOT_FOUND`。无效目标、图中有环、缺少必需的上游输出分别用 `HUA_FLOW_TARGET_INVALID`、`HUA_FLOW_CYCLE_DETECTED`、`HUA_FLOW_NO_OUTPUT`。
- 生成失败用 `HUA_FLOW_TASK_FAILED`，依赖该节点的下游以 `HUA_FLOW_UPSTREAM_FAILED` 跳过，其他分支继续。结果待确认时保留 `unknown`，不能自动重新扣费。
- 持久化失败用 `HUA_FLOW_STORAGE_FAILED`，停止依赖该写入的操作。真实 provider 普通重启时按成员记录及任务幂等键与 TSK 核对。fake 仅在实例存活期间保留状态。
- 从备份恢复时，FLW 在启动对账前独立消费恢复标记，将排队及已开始但尚未绑定任务的成员设为 `unknown`，并在同一事务中更新运行状态。事务失败则保留标记并停止调度。已绑定成员按任务 ID 与 TSK 对账。首次启动及后续重启均不自动补建或派发待确认成员。

## 9. 性能预算

按运行和节点查询应使用索引，只读取目标运行的成员。生成、下载和尾帧提取均在事务外执行。

## 10. 测试计划

契约套件覆盖单节点、分组、状态查询、跨画布隔离、取消、错误、输出选择和事件。真实 provider 接入时复用同一套件。用临时 SQLite 验证空库、带数据升级、重开、约束、卸载后重新注册及两张表均无法写入云空间备份队列。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---|---|
| FLW-1a 服务定义、迁移与契约 fake | 1 人日 | TSK-1 |

## 12. 未决问题

FLW-1a 无待决项。
