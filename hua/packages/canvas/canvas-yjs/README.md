# @hua/canvas-yjs

Host provider for authoritative canvas rooms. It restores each room from its latest SQLite snapshot and subsequent Yjs updates, and stores each accepted Host transaction as an append-only update.

桌面端通过配置传入当前 hua 配置目录，画布列表的 `desktopProfileDir` 供引用菜单识别默认工作区。其他启动方式省略此字段。

`canvas.edit` 的 `set_generation_default` 操作与助手共用画布写入路径。两类默认值独立存放在 Y.Doc 的 `meta`，随画布复制、备份及恢复。

`canvas.create` 在默认工作区登记完成后解析会话归属。

`canvas.create` 在默认工作区准备失败时返回 `canvas/workspace-unavailable`，此时尚未写入画布，可以重试。

`canvas.list` 和 `canvas.create` 只在未指定会话时选用默认工作区。指定会话失去登记关系后，Host 用在线会话或已保存会话头的目录查找原工作区。无法确定归属时，列表省略 `currentProjectId`，普通会话的 @ 菜单不查询文档和资产，新建画布也会停止。

生成节点直接选取的媒体按 `<canvasId>:<nodeId>:<slotItemId>` 保留引用，移除、撤销和重做与槽位变更在同一事务中生效。来自连线的条目沿用上游节点的引用。文件导入的槽位和本地版本带有 `uploaded: true`，以 `upload` 角色保存引用。选取已有媒体、拖入故事图片和旧数据沿用 `source` 角色。

本地上传节点的首版以 `<canvasId>:<nodeId>` 作为 `canvas_node` 引用的 owner ID。后续版本在末尾加 `:v2`、`:v3` 等，切换版本保留各版引用，复制节点只带当前素材。图片生成节点的每个版本按 `<canvasId>:<nodeId>:output:<taskId>:<index>` 为每张图片独立保留 `canvas_node` 引用，随撤销、重做、删除与复制同步增减。裁切结果即使复用已有上传或其他版本的媒体 ID，切换版本和删除素材库条目也不会释放画布引用。资产库按引用中的版本号读取文件名，核对媒体 ID 后才返回标题。MED 查询项目访问权时，Host 按画布当前所属项目解析该引用，已删除或未绑定项目的画布不授予访问权。

Canvas nodes use nested Y.Maps. Prompt and text fields use Y.Text. The provider validates node and edge projections before returning them to callers.

Host 在同一快照上暂存节点、连线、分组与拆组操作，再一次性验证并提交。媒体边与目标槽位条目双向匹配，接续边只连接视频生成节点且独占下游首帧，引用边不参与执行环路检测。

Host 在 SQLite 中将画布绑定到首个会话，保留已有绑定。客户端和 Agent 通过公开的画布服务提交操作，不能直接提交原始 Yjs 更新。

Host 从 Remote 连接解析身份，按连接 ID 隔离用户撤销与重做栈。新建、移动等手势各自独立，只有同一连接连续编辑同一节点的正文或提示词才按 `captureTimeout` 合并，默认窗口为 500 毫秒。Agent 的 Yjs UndoManager 按实际发起会话与调用 ID 隔离，Host 用工具回执的写入序号定位对应调用，同一调用的写入一起撤销或重做，每次只提交一个序号。后续写入覆盖相同字段或更改新增节点时，整次调用失效，其他字段的编辑仍然保留。

Host 在重放前核对受影响的节点、字段和连线的值与写入序号，并校验撤销或重做后的整张图。若成员关系变化涉及运行中的组或成员，Host 在移动撤销栈或重做栈前拒绝操作，运行结束后可以重试。位置、标题等字段被覆盖后即使又写回原值，整次用户手势也会失效。一次撤销或重做跳过失效手势，只执行下一笔有效手势。没有有效手势时不写入更新。撤销新建导致目标消失时，相关 Agent 修改返回 `superseded`。连线或分组依赖冲突返回 `HUA_CANVAS_GRAPH_INVALID`，保留各来源的历史，解除依赖后可重试。

迁移 v4 把日志中可恢复的 Agent 调用索引到 `canvas_agent_calls`。索引与后续更新同事务写入，在压缩后保留。Host 重启只恢复索引，已知调用返回 `history-cleared`。升级前已压缩且没有日志的调用无法识别。

Host 在当前事务内解析 `ensure_section`，选择后代最多的分区，同数按快照顺序选择。只移除没有子节点且未连线的重复分区。旧分区存于根层，编辑时与普通分组一样可解组或删除。重复请求无变更时不增加序号和撤销记录。

插入分区后，Host 按现有行序和新增顺序排布直属成员。左右留白 32、顶部留白 64、水平和垂直间距 240，行宽超过 2600 时按本行最高项换行。组及其后代一起平移，分区随内容缩放，相邻分区右移避让。位置均为画布绝对坐标。

画布模块 v7 支持托管分区。升级时保留 v6 及以前的 Yjs 快照和增量，普通组缺省分区配置。旧程序打开 v7 数据库时会在读取房间之前报版本过高。

画布模块 v5 在打开房间前登记 M2 格式版本。M1 记录不需要重写，旧程序按模块版本拒绝打开新版数据库。节点、布局和边的读取均拒绝未知字段。

Recovery fails closed on a corrupt snapshot, update, origin, sequence, or node projection. The update log remains available for explicit repair.

Migration version 3 adds `changes_json` to new update rows. Rows from earlier migrations retain an empty value and are reported as unavailable history when a caller requests their details. Snapshot compaction invalidates cursors before its `last_seq`. Callers must read a new overview and establish a new cursor.

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to new node IDs.

Host 配置 `maxFrameBytes` 默认 1 MiB，限制单个未压缩的画布下行 JSON 帧。WebSocket 上下行的 item 使用相同的封装，按当前流的封装字节数、序号和 base64 编码长度计算帧大小。没有封装的载体只计算值。超过预算时，Host 在发送前结束流，客户端用现有镜像的 state vector 重新请求二进制差量快照，再从快照序号订阅。

Host 配置 `ackTimeoutMs` 默认 30 秒。每发送一笔更新后单独等待确认。超时会正常结束订阅，客户端以镜像状态向量重取差量。空闲画布不计时。

CHN 计划通过 `CanvasService.insertPlan` 应用。Host 检查画布或项目归属、目标画布、审阅时的画布指纹和完整无阻塞图，再按文档与镜号复用节点身份。新组和节点从画布现有最右边界开始依次向右排列，间隔 240 像素。宽度以显式尺寸为准，缺省时使用节点类型的默认宽度。已有节点的位置与尺寸、成功输出和人工提示词会保留，变化的上游输入会在回执中标记输出过期。未重投的镜头节点作为孤儿保留并报告，不自动删除。节点、边、计划映射和 `plan` origin 在一个 SQLite 更新事务中提交，无变化时不增加序号。带 `section` 的计划在同一事务中找到或创建托管分区，把本次新建的顶层节点和组排进分区，一次撤销同时还原。已有镜头不随重编移动，作者移出分区的节点保持原位。此操作只写画布，不启动流程或生成。

同一 `planRunId` 的所有画布写入整组撤销或重做，每次只增加一个序号。Host 在同一事务中恢复受影响的计划映射，保留其他来源后来写入的独立字段。删除节点同时移除映射，撤销删除会恢复映射。

输出版本变化时，Host 在同一事务中记录当前输入指纹和实际提示词，重投据此判断输出是否过期。仅切换选中输出不改变基线，清空版本会清除基线。

卡片定位前调用只读 Remote 方法 `hasNode` 检查目标。画布或节点不存在时返回 `false`。

`canvas.edit` 的 `add_image` 接收标题、可选模型和画布坐标，返回提交序号与 Host 分配的节点 ID。`add_node` 的生成节点可带 `prompt` 与 `params`。新建单个节点时还可带 `incoming`，在同一次提交中创建节点与入边并一起撤销。`add_node` 供新建菜单使用，可新建生图、生视频、文本、本地上传节点，或新建节点组、流程组；新建组为空，返回的节点 ID 是组的 ID。空组使用 `resize_group` 调整位置与尺寸。拖入节点与批量加入分组都用 `attach_to_group`，可附单个节点的落点。两者的写入都归属当前连接的用户撤销栈，一次新建是一个撤销步骤。同一连接可用返回的序号调用 `undo_add_image`，仅当画布没有后续提交时通过反向删除撤销该次新建。

`canvas.edit` 的 `rename_group` 只在分组原名与 `expectedTitle` 相同时保存新标题。

`canvas.edit` 的 `remove_nodes` 按节点 ID 一次删除整批选区及关联连线。Host 展开选中的组，保留文档引用。只删除成员时保留空组。整批共用当前连接的一个撤销步骤。

复制快照按连接和画布隔离。粘贴与创建副本以一次用户操作重建选中节点和组，保留提示词、模型、参数与直接媒体输入，重新分配 ID，不继承连线、任务和产出。复制带标注的上传版本时，副本只保留原图。旧分区复制为普通分组，保留标题、成员和嵌套结构。移出组保留绝对坐标和空组。创建副本和粘贴时，客户端通过 `groupBounds` 传入当前可见组框（包括折叠组），Host 同时避让这些组框和最新画布中的节点，为连接点留出间距，优先在当前视口内放置。

`preview` 只返回节点数、按媒体 ID 从新到旧排列的至多三个图片或视频 ID。复制在同一事务中持久化独立快照和媒体引用，保留项目与文档引用，不继承主会话、历史和执行状态。

工作区沿用底座登记的规范目录，迁移 v8 在本机 `canvas_workspaces` 保存目录、上次显示名和稳定的 UUIDv7 `project_id`。v12 增加底座登记 ID。重新指定前先保存原目录的登记 ID，拒绝占用其他项目的路径。查询时优先按登记 ID 更新路径，重启后也能继续同步。注销工作区保留映射。第一次查询归属时，在同一事务内迁移旧画布、素材、作品与文档。事务提交后，已加载的画布房间应用同一份 Yjs 增量，更新序号并通知订阅者。迁移回滚时房间保持原状。详见 [AST](../../../docs/modules/AST.md)。

迁移 v11 增加 `keep_here`。`keepWorkspace(projectId)` 记录用户同意在该工作区做多部片子，`workspaces()` 以 `keepHere` 返回。改名和重新登记同一目录后保留。

资产键冲突时，画布文字、提示词和文档版本按编译器共用的 `extractReferences` 返回的原文区间改写。`@char_1` 和 `@char_char_1` 指向同一资产时一起换为新键，其余文字保留原样。

v13 在同一事务中用 `canvas_split_drafts` 记录每批画布对应的作品、定稿文档与版本。画布目录只返回有效批次的定稿，撤销更新后重新显示上一批的版本。

拆分长文本时，`canvas_splits` 按工作区保存来源摘要、画布与节点 ID、更新前正文和调用归属。v10 为 v9 的批次补齐时间戳并保留原 ID，新批次使用 UUIDv7。撤销记录超过 64 KB 时先写入数据库旁的 `<数据库文件名>.canvas-splits/`，再提交文件 ID 与摘要。事务失败会清理本次写入的文件。恢复数据库时须一同保留该目录，文件缺失或摘要不符时停止操作。每批在独立文档中准备增量，和画布目录一起提交后才发布。更新按原顺序复用节点，不能覆盖手改的标题或正文。撤销更新只恢复原文与标题。撤销新建会软删除整批画布，任一画布已有对话、位移或其它内容时拒绝删除。

标注图及其原图、图元一起写入一个版本。上传节点首次标注也会建立版本历史，保留原图。

拼图由 `collageCanvasImages` 通过 `mediaDerive.collage` 处理，合成后再次检查节点和选用版本，按当前卡片和展开分组的范围避让，在来源旁写入一个新节点。重新拼图保留旧节点的位置，撤销一次只移除新拼图。
