# @hua/flows

`recoverOnStartup` 默认开启。命令行关闭它，避免在没有桌面密钥时提交旧流程的预留节点，已有运行留给桌面版恢复。

重启检查按 `flow_runs` 中的 `running` 记录计数，每次流程运行只计一次。已请求取消的流程在运行结束后放行。

`FlowRunId` 标识一次流程运行。`activeRuns(canvasId)` 返回画布上所有仍在执行的运行。停止运行或其活跃任务时，`hua/canvas/run-cancel-requested` 同步通知下游调度器。调度器将同一条链上的活跃运行 ID 加入事件的 `related` 集合。即使起点已完成，流程服务也会停止这些运行的输入准备和新提交，保留已发送请求的回执。提交中的任务收到远端运行 ID 后可继续请求取消，收到成功回执则保留下载和写回。

预留节点时，Host 按运行 ID 和节点 ID 保存展示用的模型、参数和有序素材。未就绪的上游输出和接续首帧保留槽位，不使用前一次输出代替。节点开始准备任务时刷新已解析的素材，绑定任务后清除待提交参数，改读任务记录。展示数据不参与提交、计费或恢复决策。

组内成员使用运行计划中直接前驱的任务 ID，向下重跑使用 `predecessorRuns` 指定的同画布前驱运行。两种依赖都交给生成任务服务在提交前核对。按任务 ID 停止某一成员会阻止其后继提交，组内无依赖成员继续。按运行 ID 停止整组会阻止所有成员的新提交。

Host 通过 `ctx.flows` 发起或取消画布流程，并查询运行、成员和有效输出。`hua/canvas/run-state` 在状态提交后发送完整的运行快照。运行态仅保存在本机。

接口与存储约定见 [FLW 模块规格](../../../docs/modules/FLW.md)。

Host 加载 `@hua/flows` 插件时，`ctx.huaDb` 执行 `flows` 模块的待应用迁移。画布、生成、连接与任务服务就绪后，Host 支持由用户或 Agent 发起单个图片或视频节点的运行。提交前按节点能力和模型解析当前所选连接来源。所选来源没有可用连接时，单节点运行返回 `HUA_GEN_CONNECTION_MISSING`，不创建运行或任务。单节点审批回调核对实际草稿和计费来源，返回的获批摘要和云端报价随请求传给 genTasks.create。回调拒绝时不预留运行。成功结果以运行 ID 对应的 plan 来源追加到当前节点，保留已选输出。失败、取消或结果未知时不改动画布。

从备份恢复时，FLW 在调度前消费自己的恢复标记，并在同一事务内将排队和已开始但未绑定任务的成员置为 `unknown`。已绑定成员按任务 ID 与 TSK 对账。再次重启不会自动补建任务或派发这些待确认成员。

Host 普通重启时按任务 ID 或幂等键 `<runId>:<nodeId>` 接回未结束的任务。Agent 单节点调用找不到任务记录时标记为 `unknown`，重启后不再根据当前画布补建收费任务。其他成员已开始但任务尚未创建时，沿用原键创建任务。若已请求取消，未创建任务的成员直接取消，排队任务不会提交。已发出的请求仍需核对回执，取得远端任务 ID 后再请求取消。若厂商明确拒收，任务直接取消，不再向备用连接提交。回执无法确认时，任务保留为 `unknown`。

单节点调用可在 `run` 的第四个参数传入同步检查函数，核对即将提交的草稿和计费来源。检查不通过、输入需延迟解析或目标为组时，拒绝创建运行和任务。测试用 fake 无法解析输入，也会拒绝带检查函数的调用。

助手运行时，Host 在审批复核与提交时按画布默认值补齐未指定的模型、分辨率和画幅，保留节点草稿和每镜时长。

手动画布运行在每个云端节点输入就绪时免费询价，将报价随任务保存。询价失败时结束该节点，不提交付费请求。

`flow_run` 通过第四个参数传入 `estimates`，以节点 ID 对应获批的金额、币种及云端报价约束。自备密钥和云端成员均随预留保存模型、提示词、原始和解析参数、媒体槽及输入依赖。就绪或恢复时重新核对，组内上游只绑定来源，允许使用本次运行产生的新媒体。排队或等待输入的成员占用预算，任务创建后按幂等键移交给 TSK，未提交即取消、失败或跳过的成员释放预留。就绪时若报价上涨或币种改变，该成员以 `HUA_FLOW_INPUT_CHANGED` 失败。云端预留区分服务端计价规格（`spec`，统一定价模型省略时保持省略）与模型价格参数快照（`cloud.priceSpec`），同时记录获批的模型、已确认的画布与解析参数、媒体槽位与组外依赖、用量指标、账号、环境、价格版本与报价截止时间。Agent 运行的云端成员就绪时重新免费询价，并在创建任务前核对预留：原报价过期只触发免费重新询价，账号、环境、模型、参数、输入、服务端计价规格与该成员的价格版本未变且金额不高于获批上限时沿用原审批（保持最新报价的计价字段与有效期，保留获批上限交给 TSK）；任一项变化或金额上涨时，该成员以 `HUA_FLOW_INPUT_CHANGED` 失败，要求重新估价并确认。询价失败记为 `HUA_FLOW_TASK_FAILED`，不改用自备密钥。

## 整组运行

`resolveNodeQuoteInput` 一次解析计费来源、可用输入和待提取尾帧的视频引用。只在询价时允许本次计划内的生成节点稍后提供素材。Host 按已保存的依赖边核对前置节点，仍检查计划外必需素材和模型输入限制。执行时按实际产物重新解析全部输入。

`ctx.flows.run(canvasId, { groupId }, origin)` 接受至少有一个图片或视频生成成员的组，成员包括各级子组中的生成节点。传入 `{ groupId, memberIds }` 时只调度指定成员，空列表、重复成员或组外节点都会在创建运行前被拒绝。运行计划内的媒体边和接续边决定依赖顺序，引用边不参与执行。独立节点和各级子组成员合并为一份计划，跨子组的连线同样决定先后。计划外的必需上游还没有结果时返回 `HUA_FLOW_NO_OUTPUT`，检测到环时返回 `HUA_FLOW_CYCLE_DETECTED`，两种情况都不创建运行或提交任务。`@hua/canvas` 的 `missingRunInputs` 列出缺结果的上游，供界面和助手在运行前说明是哪个节点。

Host 在接受时保存成员与依赖顺序，在每个成员就绪时按当前画布解析其媒体输入，并按此时所选来源创建任务。所选来源没有可用连接时该成员失败。配置项 `groupConcurrency` 是每次分组运行中等待生成结果的成员数上限，必须是正整数，默认为 4。下游在依赖的成员成功写回输出后就绪。任一上游失败、取消或结果未知时，尚未启动的下游以 `HUA_FLOW_UPSTREAM_FAILED` 跳过，其余分支继续运行。取消分组会先取消排队成员，再向任务服务请求取消活跃任务。

客户端通过 `flows/selectOutput({ canvasId }, nodeId, selected)` 调用 `ctx.flows.selectOutput`，Host 根据连接填写人员身份。Agent 在 Host 调用时传入自己的会话与调用标识。

## 供 B5 和 B6 测试

`createFakeFlows()` 支持直接运行单个节点。分组测试通过 `groupNodes` 提供非空且不重复的成员。通过 `mediaView` 返回节点当前的成功版本和选择，`settleNode` 只改变运行态，画布内容由测试夹具管理。测试可通过 `emit` 转发与实际服务相同的事件。

```ts
const fake = createFakeFlows({
  groupNodes: (canvas, group) => canvas === canvasId && group === groupId ? [nodeId] : undefined,
  mediaView: (canvas, node) => canvas === canvasId && node === nodeId ? view : undefined,
  emit: snapshot => { ctx.emit('hua/canvas/run-state', snapshot) },
})
ctx.provide('flows', fake)
const run = ctx.flows.run(canvasId, { groupId }, { author: 'person', clientId: 'test' })
fake.settleNode(run.id, nodeId, { status: 'succeeded', genTaskId: taskId })
```

## 节点媒体输入

`resolveNodeTaskInput(ctx, snapshot, nodeId)` 返回当前节点的生成草稿和计费来源，供 Agent 估价和单节点运行共用。

单节点调用 `flows.run(canvasId, { nodeId }, origin, approval)` 可传入审批时的输入、配置、估价和取消信号。Host 复用已导入的尾帧，同步核对上游节点和视频、草稿、依赖、计费来源、配置和费用。云端不使用本地估价，而是携带已获批的云端报价交给 `genTasks.create`，由调用方和 TSK 在提交前免费重新询价并核对获批条款。输入变化时抛出 `HUA_FLOW_INPUT_CHANGED`，取消或核对失败时不创建运行。核对通过后，任务在返回前绑定到运行成员。

`resolveNodeMediaInputs(ctx, snapshot, nodeId)` 从一次已校验的画布快照解析显式槽位，返回 `GenerationTaskDraft.media`。生图使用 `inputImages`，视频依次读取首帧、尾帧和图像、视频、音频参考。每个槽位按 `order`、条目 ID 排序。直接引用的媒体对象按槽位确定类型，上传节点按其媒体类型检查。

有选定输出时仅取选定项，否则展开最新成功版本的全部媒体。可选输入缺失时跳过，必填项缺失报 `HUA_FLOW_NO_OUTPUT`。按 `ctx.generation.spec(model)` 检查角色支持和展开后的输入数与参考数，分别报 `HUA_FLOW_INPUT_UNSUPPORTED` 或 `HUA_FLOW_INPUT_LIMIT`。

Host 比较上次成功时和当前整条上游链的输入。状态里的 `staleReason` 优先标明已换素材的上传节点（`upload`），其次是直接接续的视频换版（`continuation`），其他输入变化标为 `upstream`。原因变化时也会通知订阅方。恢复原输入后清除过期状态，不触发生成。

视频节点有 `continuation` 入边时，`resolveNodeMediaInputs` 返回 Promise。首帧计入图片总数，模型必须支持 `supportsFirstFrame`。接续只取上游选定的视频，未选定时取最新成功版本的第一个视频。没有有效视频时报 `HUA_FLOW_NO_OUTPUT`。Host 通过 `mediaDerive` 抽取尾帧，把 PNG 导入 `mediaStore`，将图片 ID 作为 `first_frame` 交给任务服务。派生或导入失败时，运行成员记录 `HUA_FLOW_TAIL_FRAME_FAILED`，不提交生成任务。

## 订阅运行状态

Remote 的 `flows/follow({ canvasId })` 在调用时启动该画布的输入跟踪，并按提交顺序发送订阅后的 `FlowRunView`，无需客户端先查询运行状态。断开或卸载时停止订阅。历史状态通过 Host 的 `ctx.flows.status` 和 `ctx.flows.nodeState` 查询。

真实模式下，单节点和整组运行会在提交前检查要求公网 HTTPS 的模型的参考视频槽位。若组内下游需要本地参考视频且没有可用的自带密钥中转，拒绝整次运行，避免上游先产生费用。

流程成员的直接生成权限随预留持久化。就绪时仍核对账号、来源与输入，但无需续报价。

下游默认读取标注对应的原图。明确选用标注版本后才传递带标注的图片，素材更新检查遵循同一规则。

真人模式开启时，单节点和组内视频任务的草稿带 `realPersonMode`，包括从上游视频提取首帧的任务。已预留预算的任务会在提交前再次核对该开关。

单节点请求可用 selectedServiceId 指定本次服务，派生尾帧后仍传给生成任务。
