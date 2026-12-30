# @hua/tool-canvas

`@hua/tool-canvas` 将当前会话的画布选择、读取与草稿编辑能力，按原子动作暴露为 15 个面向模型的工具，另有 3 个工作区工具。所有工具均只通过 Host `ctx.canvas`（以及可选的 `ctx.generation.models` 已登记模型目录）读写权威 `Y.Doc`，新增或修改生图、生视频提示词时，通过 `ctx.storyAssets` 按项目或独立画布解析 @名称 并保存稳定键；同名未注明类型时，整次写入取消并返回可选名称。工具不直接访问 SQLite、Yjs 内部结构或客户端镜像，也不触发图片/视频生成或产生花费。

## 1. 原子工具清单（15 个）

内容编辑支持批量提交，一次调用在 Host 上组成一个带 `{ author: 'agent', sessionId, callId: rootCallId }` 的可撤销事务：

| 工具 | 副作用 | 对应的 `CanvasOp` | 说明 |
|---|---|---|---|
| `list_canvases` | `read` | — | 默认列出会话工作区中的画布与当前项，传 `all: true` 可查看全部工作区的画布。列举不会创建画布。 |
| `create_canvas` | `draft` | — | 等待工作区登记后在[制作工作区](../agent-kit/README.md)新建画布并选中。 |
| `open_canvas` | `draft` | — | 仅切换当前会话的操作目标，不导航或改绑主会话。 |
| `undo_edit` | `draft` | `undoAgentCall` | 用原始写入序号撤销当前会话的调用。 |
| `redo_edit` | `draft` | `redoAgentCall` | 用同一原始序号恢复已撤销的调用。 |
| `canvas_read` | `read` | —（`canvas.read`） | 没有操作画布时返回空节点和连线，省略画布 ID。概要包含画布生成默认值。分页读取当前画布节点与关联连线摘要，或按 `nodeIds` + `depth: "full"` 读取完整节点字段与关联连线。 |
| `canvas_add_nodes` | `draft` | `add_node` | 批量新建 `text`、`image_generation`、`video_generation`、`local_upload`、`document_ref` 节点，可选指定初始 `frame`。模型与画幅按画布设置补齐，视频按实际参数和参考图返回可选时长。调整参数或接入参考图时也校验时长。仅当用户明确指定其他设置时传 `userOverride`，差异写入回执。 |
| `canvas_update_node` | `draft` | `update_node`（跨槽位移动上游连线时同事务组合 `disconnect` + `connect`；`crop` 走 `canvas.cropImage`） | 修改单个已有节点的可编辑内容字段（标题、正文、提示词、模型、参数、媒体输入槽位、本地媒体或文档引用），或按比例（`original`/`1:1`/`16:9`/`9:16`/`4:3`/`3:4`/`free`）、主体位置与像素选框非破坏性裁切图片。上传节点没有版本记录或指定 `asNewNode` 时在右侧新建图片节点，其余情况追加新版本。 |
| `canvas_move_nodes` | `draft` | `move`（移动分组时含全部后代；移出最后一个成员时保留空组） | 批量修改任意类型节点的位置 `position`、空组或非分组节点的尺寸 `size`，或将分组内节点移出分组（`detach: true`）。 |
| `canvas_remove_nodes` | `draft` | `remove_node` | 批量删除普通节点及其关联连线（解组已独立拆分为 `canvas_ungroup`）。 |
| `canvas_connect` | `draft` | `connect` | 批量建立节点连线（`media` 素材槽位、`continuation` 视频尾帧续接、`reference` 文本/文档引用），返回新建 `edgeId`。 |
| `canvas_disconnect` | `draft` | `disconnect` | 按 `edgeIds` 批量断开已有连线，并同步清理目标节点的槽位引用条目。 |
| `canvas_group` | `draft` | `group`、`attach_to_group` | 传空列表和 `position` 创建空组，传 `groupId` 加入已有组。将同一父级下的多个节点编为流程组（`flow_group`，默认）或普通组（`node_group`），支持自定义组标题。两种组都能将 `groupId` 直接传给 `flow_run`，普通组包含嵌套的图片和视频生成节点。 |
| `canvas_ungroup` | `draft` | `ungroup` | 批量解散流程组或普通节点组，保留全部成员节点与连线。 |
| `canvas_select_output` | `draft` | `update_node`（`selectedOutput`） | 批量为生图或生视频节点选用指定的历史成功版本 `{ taskId, index }`，或传 `null` 恢复跟随最新成功版本。 |

### 工作区工具

Host 同时提供 `workspaceController`、`workspaceRegistry` 和 `sessionController` 时注册。

| 工具 | 副作用 | 说明 |
|---|---|---|
| `read_workspace` | `read` | 列出本工作区文档、非空画布和资产的名称，每类最多 20 条，并返回 `keepHere` 与其他工作区的 ID 和名称。助手据此判断是否换了片子。 |
| `keep_in_workspace` | `draft` | 用户说就在这里做后，按工作区记住，所有对话都不再询问。 |
| `create_workspace` | `draft` | 用户同意后在默认工作区旁新建空目录并登记。`messages` 只填用户消息的开头，程序把整条消息和附件逐字转交给新工作区中的新对话。`directory` 须与用户在对话中写出的某个路径完整一致，上级目录、截断的名字、网址和普通文字中的斜杠都不算，根目录一律拒绝。路径与前后文字分不清时也会拒绝，并请用户加引号重发。同名工作区和已登记的目录会拒绝。工作区建好但对话没能开始时，回执说明现状，不再重复新建。 |

是否询问写在助手的常驻提示词中，程序不弹窗也不拦截操作。

## 2. 用户画布操作与 Agent 工具完整对照表

下表列出用户在画布界面（`@hua/ui-canvas` / `CanvasRemoteController`）上的全部编辑与交互操作，以及对应的 Agent 工具或不开放理由：

| 用户在画布上的操作 | 对应 Agent 工具 | 说明 / 不开放理由 |
|---|---|---|
| 浏览节点概览、查看节点完整参数与连线 | `canvas_read` | `summary` 返回节点列表与关联连线（含 `edgeId`、`targetSlot`）；`full` 返回指定节点的完整 `data` 与 `frame`。 |
| 新建文本、生图、生视频、本地媒体、文档引用节点 | `canvas_add_nodes` | 参数由 `@hua/contracts` 的 `NodeInitSchema` 与 `NodeFrameSchema` 动态推导；`mediaSlots` 只接受 `media_object`，上游节点在新建后用 `canvas_connect` 接入；已选模型时按 `ctx.generation.models` 登记的 `ModelSpec` 校验参数并返回修正指引。 |
| 编辑文本正文与标题 | `canvas_update_node` | Host 在 `Y.Text` 中原位写入，不覆盖其他节点或未传入字段。 |
| 修改生图、生视频节点的标题、提示词、模型与参数 | `canvas_update_node` | 参数由 `NodePatchSchema` 动态推导；修改模型或参数时按目标节点登记的 `ModelSpec.paramsSchema` 校验；只改标题、提示词等其他字段时不校验已有配置。 |
| 连接上游素材并设置用途（首帧、尾帧、参考、尾帧续接、引用） | `canvas_connect` | 与界面 #795 素材用途一致：生图用 `inputImages`；生视频首尾帧模式用 `firstFrame` / `lastFrame`，参考模式用 `referenceImages` / `referenceVideos` / `referenceAudios`；视频尾帧续接用 `kind: "continuation"`；文本/文档用 `kind: "reference"`。 |
| 断开节点连线 | `canvas_disconnect` | 按 `edgeIds` 批量断开并移除绑定的媒体槽位条目。 |
| 切换已有素材用途（如首帧 ↔ 尾帧 ↔ 参考图）或管理直接挂载的 `media_object` 槽位 | `canvas_disconnect` + `canvas_connect`，或 `canvas_update_node`（`mediaSlots`） | 既可先断开旧边再按新 `targetSlot` 连接，也可直接在 `canvas_update_node` 中提交目标 `mediaSlots`（工具在同一 `apply` 事务内自动对齐上游连线与槽位双射不变量；保留已连线素材时可省略条目 `id`）。 |
| 替换本地上传节点的媒体对象或修改文档引用目标 | `canvas_update_node` | 通过 `local_upload.media` 或 `document_ref.documentId` 更新（需 `mediaStore` 已入库的 `mediaObjectId` 或已有 `documentId`）。 |
| 拖动任意节点位置、拉伸调整节点大小、移出分组 | `canvas_move_nodes` | 支持全部节点类型的批量位移与 `detach: true` 移出分组。移动分组时，全部后代在同一次事务内平移相同距离；`moves` 中另行指定位置的后代按指定值放置，其成员跟随它。分组坐标以 `canvas_read` full 返回的显示位置为准。改尺寸适用于空组和非分组节点（传 `size: null` 恢复默认尺寸）；非空分组大小由成员决定，传 `size` 会被拒绝。 |
| 将选中节点编为流程组或普通组、修改组标题 | `canvas_group`、`canvas_update_node` | `canvas_group` 创建 `flow_group` / `node_group`；组标题可通过 `canvas_group(title)` 或 `canvas_update_node` 修改。 |
| 解散流程组或普通节点组（保留组内节点） | `canvas_ungroup` | 从 `canvas_remove_nodes` 独立拆出。 |
| 切换分组模式（流程组 ↔ 普通节点组） | `canvas_ungroup` + `canvas_group` | 与界面 `changeGroupMode` 底层一致：解组后按目标 `kind` 重新编组。 |
| 删除普通节点及其关联连线 | `canvas_remove_nodes` | 仅删除非分组节点；对分组调用会提示改用 `canvas_ungroup`。 |
| 在历史生成结果中选用指定版本或恢复跟随最新版本 | `canvas_select_output` | 校验目标节点的 `mediaView.versions`，不存在时列出可选 `{ taskId, index }` 范围。 |
| 运行单节点、流程组或普通组、重跑下游或取消生成任务 | `generate_image`、`generate_video`、`flow_run`、`cancel_task` | 由 `@hua/tool-generate` 与 `@hua/tool-flows` 负责，纳入估价与花费审批；`tool-canvas` 绝不触发生成。 |
| 键盘光标区间增量输入（`replace_text_range`） | **不开放** | 预留的基于客户端 `baseSeq` 与 UTF-16 光标偏移的实时输入协议（当前 `stageOperations` 未开放执行）；Agent 通过 `canvas_update_node` 直接更新文本或提示词。 |
| 直接写入裸 `frame.parentId` | **不开放** | 分组归属必须通过 `canvas_group`、`canvas_ungroup` 或 `canvas_move_nodes(detach: true)` 维护，防止绕过分组嵌套约束。 |
| 剪贴板复制 / 粘贴 / 创建副本（`copy_nodes` / `paste_nodes` / `duplicate_nodes`） | **不开放独立剪贴板** | 剪贴板是客户端连接态交互；Agent 可用 `canvas_read(depth: "full")` 读取源节点后调用 `canvas_add_nodes` 无状态批量创建副本。 |
| 从本地磁盘选择文件上传（HTTP `CANVAS_UPLOAD_PATH`） | **不在本包开放** | 由 `@hua/tool-media` 的 `canvas_import_media` 导入会话允许目录内的文件；`tool-canvas` 仅引用媒体库中已入库的 `mediaObjectId`，不直接读取宿主磁盘路径。 |
| 撤销 / 重做 | `undo_edit`、`redo_edit` | 按当前画布的 `seq` 核对写入来源、会话和可选的 `callId`。历史已清理或操作被覆盖时拒绝执行，不能访问用户的撤销栈。 |
| 画布视口缩放、平移、面板宽度与折叠（`canvas_view_state`） | **不开放** | 纯客户端个人视图状态，不属于画布创作内容且不进入撤销历史。 |

## 3. 何时使用高层工具，何时直接编辑画布

- **优先使用高层工具**：
  - **整集剧本/分镜落画布**：用 `compile_shots` 编译分镜并在无阻塞时插入画布，由 Host `insertPlan` 按稳定映射收敛插入、保留已生成版本与手改提示词。
  - **核对参考图**：用 `canvas_read` 查看生成节点详情。独立节点给 `check_visual_inputs` 传 `nodeIds`。编译节点（`createdBy=plan`）的提示词可能丢失缺图引用，必须传原分镜的 `documentId` 和本次 `shotIds`。
  - **提交生成与按拓扑顺序批量运行**：使用 `generate_image`、`generate_video` 或 `flow_run`，自动完成依赖解析、尾帧派生、费用估算与预算审批。
  - **多镜头成片拼接导出**：使用 `compose_final_cut`。
- **使用 `@hua/tool-canvas` 直接编辑画布**：
  - 用户要求单点或局部新建、修改若干生图/生视频/文本/媒体/文档节点；
  - 调整已有镜头的提示词、切换模型与参数、选用某个历史输出版本；
  - 连接、断开或调整素材用途（首帧、尾帧、参考图/视频/音频、视频尾帧续接）；
  - 调整节点布局尺寸、编为流程组或普通组，或拆开分组。

## 4. 契约推导、并发与回放

- **契约自动同步与覆盖门禁**：工具参数 Schema 与执行期校验由 `@hua/contracts`（`NodeInitSchema`、`NodePatchSchema`、`NodeFrameSchema`、`EdgeInitSchema`、`SelectedOutputSchema`、`CanvasSectionSchema`）动态推导。`tests/contract-coverage.spec.ts` 在编译期与运行期同时检查 `CanvasOp` 全部操作与契约全部可编辑字段：新增操作或字段若既无 Agent 测试用例、又未写入例外清单并说明理由，测试立即失败。
- **人机并发与独立撤销**：所有写操作经单一 `ctx.canvas.apply` 事务写入权威 `Y.Doc`，只替换调用中显式给出的字段；用户与 Agent 同时编辑不同节点或同一节点的不同字段时互不覆盖，各自按 `person` 与 `agent`（`rootCallId`）独立撤销。
- **回放与卡片兼容**：`presentationMeta`（`hua.canvas.read.v1`、`hua.canvas.nodes-added.v1`、`hua.canvas.node-updated.v1`）保持向后兼容，旧会话卡片无需重跑工具或查询画布即可回放渲染。`hua-general` 首轮提示词开销从 6 工具切片的 `4,419` tokens 增至 10 原子工具全覆盖的 `5,328` tokens（`+909` tokens）。

## 5. 测试命令

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm exec vitest run --maxWorkers=1 \
  hua/packages/agent/tool-canvas/tests/tool-canvas.spec.ts \
  hua/packages/agent/tool-canvas/tests/tool-canvas-card.client.spec.tsx \
  hua/packages/agent/tool-canvas/tests/contract-coverage.spec.ts
```

`manage_canvas` 使用目录中的 ID 重命名、创建副本或删除。删除须取得用户确认并传入当前标题和 `confirmed: true`。

`split_text_to_canvases` 从会话消息、已接收的文字附件、工作区文件或文字创作的原文与已采用文稿读取正文。交接定稿传入作品 id、documentId 和 version，交付版本变化时停止。画布只记录工具实际读到的定稿版本，预览和重复查询不改变关联。独立作品会话按[制作工作区](../agent-kit/README.md)拆分各类原文。附件按本会话中的唯一文件名、附件 ID 或媒体 ID 查找，可传 messageSeq 限定消息。桌面附件须有会话接收记录。省略 parts 可分页，翻页或确认时保留 messageSeq、digest。每段传标题、从 1 起的行号或唯一短片段，包含 start 所在位置，不含 end，省略 end 到文末。遗漏按 Unicode 字符计数，区间左闭右开。重复来源先列出最近一批仍存在的画布，用户确认后用返回的 batchId 更新或另建。更新按原顺序匹配，段数须相同。返回 copyOnly 时只能另建。用 `undo_edit` 单传 batchId 整批撤销，保留其它有效选择。已撤销的画布视为未选中，再写入前请用 `open_canvas` 或 `create_canvas` 选择目标。

`canvas_update_node` 的 `annotate` 接受完整标注数组，与 `patch`、`crop` 互斥。标注按定向后的原图宽高归一化，不调用模型。

`canvas_update_node` 的 `collage` 以 `nodeId` 为首图、`additionalNodeIds` 为其余节点顺序，`layout` 选 horizontal、vertical 或 grid。可设 gap、background 和 showNames，与 patch、crop 互斥。
