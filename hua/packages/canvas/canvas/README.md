# @hua/canvas

仅 Host 从 `@hua/canvas/selection` 引入 `CanvasSelection`，管理助手会话的操作目标。主会话绑定与会话内选择互相独立。用户消息入队时，`recordMain` 为尚无选择记录的会话补记主画布，供普通分支继承，见 [CNV §3](../../../docs/modules/CNV.md#3-服务接口)。

Host Canvas Service Definition shared by the Client Remote Controller, Agent tools and canvas provider. The Host assigns each call origin and owns validation and mutation of canvas data. The Client receives snapshots and submits operations without direct Y.Doc writes.

`connect` 可用 `incoming` 和 `targetTempId` 引用同批次前面新建的目标节点。临时 ID 仅在本批次有效，引用失败时整批回滚。`media` 连线可带 `order` 指定素材在槽位中的次序，省略时排在末尾。

Host 支持文本、上传、图像、视频、文档引用节点与组，组类型只有 `node_group`。通过 `group` 组合非空、无重复且同父级的节点（`memberTempIds` 可引用同一批次中 `add_node` 或 `group` 以 `tempId` 新建的节点），`ungroup` 将成员还给原父级。组可以逐层嵌套，层数不限，不能包含自身或自己的上级。带 `config.section` 的分集分区只能放在根层。分组保留绝对画布坐标，普通移动不能更改归属。显式 `move.detach` 将成员移出一层，移出或删除最后一个成员保留空组。传 `emptyPosition` 和空成员列表可直接创建空组，`emptySize` 可指定尺寸。`attach_to_group` 将同级节点并入原组，可传单个成员的新位置，后代随之平移。提交前，Host 通过 `hua/canvas/membership-busy` 将画布编号和受影响的组及成员编号（`CanvasMembershipCheck`）交给流程服务检查。用户和助手编辑、撤销和重做时，Host 比较整批操作前后的成员关系。受影响的组或成员运行中，禁止改变成员关系，包括删除成员、解组和重新编组。

界面按成员位置绘制展开的分组。`groupDisplayPositions(nodes)` 返回各分组显示的左上角坐标，留白取自 `canvasGroupPadding`。`move` 只写入 `frames` 中列出的节点，移动分组的调用方须同时提交后代的新坐标。

## 旧分区兼容

`ensureSection(canvas, id, section, title, origin)` 按画布、作品、集号和种类返回分区 ID。批量操作可直接提交 `ensure_section`，返回的 `created[tempId]` 也可指向已有分区。标题只在新建时使用。传入 `collectGroupMemberIds(snapshot.nodes, sectionNodeId)` 可按快照顺序取得分区自身和全部后代。

用 `insert_section_nodes` 将根层节点或组加入 `sectionId` 指定的分区。也可用 `sectionTempId` 引用本批次 `ensure_section` 解析的分区。`nodeIds` 之后可用 `memberTempIds` 追加本批新建的节点或组。已有成员可再次排布，其他组的成员须先移出。整批写入、撤销和重做各占一个序号。

## 会话与撤销

界面与助手新建画布前调用 `CanvasService.prepareWorkspace`。首次启动时，Host 通过工作区注册队列等待默认目录登记，再按会话归属创建。初始化失败或调用取消时不写入画布。

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to resolved node IDs.

`fingerprint` hashes the canonical node and edge projection. `describeChanges` returns bounded per-sequence changes and can exclude a trusted origin author. Cursors invalidated by compaction or rows created before change details were recorded return stable Canvas errors so callers can rebuild their watermark.

`set_generation_default` 按图片或视频单独保存模型和参数，传 `null` 清除该项。`read` 返回 `generationDefaults`，未设置的类型省略。

`undo` 和 `redo` 按连接回退或恢复一次用户操作，也可指定发起会话的一次 Agent 调用或一个计划运行 origin。空栈不增加画布序号。

`canUndoAgentCall`、`undoAgentCall` 和 `redoAgentCall` 按画布、调用 ID 和写入序号定位已记录的 Agent 写入。仅 Host 内部可省略序号，此时要求同一画布中的调用 ID 唯一。来源不匹配或调用有歧义时返回 `unknown-call`，可撤销返回 `available`，撤销成功返回 `undone`。重做仅在 `already-undone` 状态下执行，成功后返回 `available`。重复撤销、变更被覆盖、Host 重启分别返回 `already-undone`、`superseded`、`history-cleared`。

## 计划插入

CHN 应用计划依赖 `PlanCanvasService`。在 Host 接入插入能力之前，`CanvasService.insertPlan` 可缺省，调用方须禁用应用或明确报错。插入只写画布，不启动流程、模型或生成任务。

调用 `insertPlan(id, input, origin)` 时，Host 从会话或已认证的 UI 上下文取得目标 `id`，指定 `{ author: 'plan', planRunId }`，并复核上游版本和资源绑定。CHN 保存审阅时的 `input`，其中 `canvasId` 固定目标，`scope` 是项目或独立画布，`expectedFingerprint` 是当时的 `fingerprint(id)`，`graph` 是完整的 `PlanGraph`。分镜直接插入目标画布。`section` 兼容旧计划中的分区参数。

| 拒绝原因 | CanvasError 代码 |
| --- | --- |
| 目标不符、项目归属不符或将项目画布当作独立画布 | `HUA_CANVAS_FORBIDDEN` |
| 当前画布指纹与预期不同 | `HUA_CANVAS_FINGERPRINT_CONFLICT` |
| 图结构无效 | `HUA_CANVAS_GRAPH_INVALID` |
| 任一镜有阻塞引用或错误诊断 | `HUA_CANVAS_PLAN_BLOCKED` |

拒绝时整图零写入。画布改变后需重新审阅。重投按文档、镜号和节点键复用节点，分组按镜头复用。保留已有布局、成功输出和手改提示词。`@hua/contracts` 的 `InsertPlanResult` 按输入顺序返回逐镜输入指纹、分组与节点映射、更新或跳过原因和输出过期标记。只报告本次涉及文档中不再出现的投影节点，不自动删除。节点和边均未变化时，即使逐镜输入指纹改变，也不增加画布序号或记录新的事务来源。

接续边占用首帧，引用边只记录关系，两者都不在节点上创建槽位条目。即使节点字段没有改变，增删入边的目标节点也会在回执中标记为 `updated`。

`createFakePlanCanvas({ id, projectId })` 提供一张内存画布，省略 `projectId` 可模拟独立画布。通过 `editNode` 模拟移动、改写提示词和注入已成功的输出，通过 `origins` 检查实际提交的计划事务。fake 不依赖 Y.Doc、持久化或任务执行器。

`canvasProject(canvas, id)` 返回画布所属项目，画布已删除、不存在或未绑定项目时返回 undefined。`scopeProject(canvas, kind, id)` 把领域表中的 `(scope_kind, scope_id)` 解析到项目，供各领域向 MED 注册媒体 owner 的项目解析器。

`manage` 以 ID 重命名、复制或软删除画布。删除时传入已确认的当前标题，标题已变则拒绝。

`splitText` 可携带已核对的作品定稿标识与版本，按工作区一次写入原文片段，重复来源返回最近仍有画布的批次和现存画布。确认时重新核对批次。部分画布被删、原文或标题改变、段数不同都只允许另建（`copyOnly`）。原文节点缺失时省略 `nodeId`。`undoSplit` 只接受发起会话可撤销的批次，不依赖当前选中的画布。

`cropImage(input, origin, signal)` 由界面和助手共用：通过 Host `mediaDerive.editImage` 基于节点当前生效图片生成新的派生媒体，在单一可撤销事务中追加为节点的新版本并设为当前版本，不改动原图。上传节点没有版本记录或指定 `asNewNode` 时，在源节点右侧新建图片上传节点。

界面与助手用 `annotateImage` 在当前节点追加可撤销的标注版本。重复编辑从原图重新合成。

`collageImages` 按节点顺序读取选用的图片。预览不写画布，确认时校验来源版本，结果作为单独上传节点放在来源旁的空位，优先靠右。列表和成图中的名称省略图片扩展名。

画布操作 `set_real_person_mode` 的 `enabled` 独立于默认模型。开启时快照带 `realPersonMode: true`，关闭时省略。复制、撤销和恢复沿用画布事务。
