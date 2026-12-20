# @hua/ui-canvas

画布面板通过 canvas.snapshot 获取 Host Yjs 差量，通过 canvas.follow 接收按序更新并确认。序号不连续时重新请求差量。切换画布时取消订阅并销毁镜像。客户端通过 canvas.edit 新建文本、生图节点或批量移动节点，身份由 Host 连接提供。
媒体节点默认宽 390、高 292。生成节点优先采用模型参数中的宽高比，其次采用像素尺寸。上传节点按原图或视频尺寸显示，高度限制在 120 至 780。已有节点的显式尺寸优先。


`canvasImages.followRuns` 先注册监听，发送当前节点与流程组的运行状态，再按提交顺序发送后续更新。即使重启恢复的任务在 `nodeRunStates` 查询与订阅建立之间完成，画布也能收到完成状态。建立订阅不会重试查询时已经失败的保存。

从生图、生视频或已有媒体的上传节点输出端拖到空白处，菜单只显示可连接的生成节点。按模型支持的输入槽位顺序选择首个可用槽，节点和连线可一起撤销。

超过 100 个节点且缩放低于 45% 时显示全图概览，放大后可选择和拖动文本卡片。性能测量见 [浏览器基准](../../../benchmarks/canvas-render/README.md)。

鼠标拖动结束或键盘移动时批量提交最终位置。同步更新保留已测量的具名端口、当前选中状态和拖动预览，写入失败后恢复已确认的位置并保留新建草稿。断流后使用当前镜像的 state vector 补取差量。若流再次结束且快照序号没有推进，界面保留已确认的画面并提示重新连接。

点击“新建节点”或右击画布空白处可添加生图节点。菜单将屏幕坐标转换成画布坐标，Host 返回节点 ID 后从镜像选中新卡片。画布没有后续提交时，原连接可以撤销新建。

从“本地上传”选择文件、拖放到画布或在画布聚焦时粘贴图片、视频和音频。每个文件通过 `POST /api/hua.canvas.upload` 流式写入 media-store，由 Host 识别格式。客户端用 `canvas.edit` 将媒体引用和位置一起写入 `local_upload` 节点，每个节点可以单独撤销。批量上传时首张卡片以落点为中心，每行最多三张，顶部对齐，列间留 240 像素给连接点。下一行从本行最高卡片底部下方 64 像素开始，留出文件名空间。上传节点和有输出的生成节点均可下载原件。

Agent 新建或修改的节点高亮显示；这些节点不在视野内时，画布以当前缩放平移到它们的中心，放不下时缩放到刚好容纳。

在普通视图和大图概览中，拖动空白处框选相交的节点，松手后保留选区，单击空白处取消选择。按住 Ctrl（macOS 为 ⌘）或 Shift 框选或点击可追加选择，Esc 取消选择。按住空格拖动或直接滚动平移，Ctrl/⌘ 加滚轮缩放。画布聚焦时用 Ctrl（macOS 为 ⌘）加 + 或 − 缩放，Shift+F 适应视图。点击百分比可输入 10–300 并回车，或选择预设。视口控件可切换小地图、查看按移动视图、选择、编辑和对话分组的快捷键；超过 100 个节点的低缩放概览中，小地图仅显示节点分布。

画布聚焦时，Ctrl/Cmd+A 全选可见节点，Delete、Backspace 或右键菜单的“删除”一次移除选中节点和连线。右击未选中节点只删除该节点。删除组会同时删除成员，文档引用保留。删除后 5 秒内可点击提示中的“撤销”，提示文字所在区域仍可操作画布。Ctrl/Cmd+Z 撤销当前连接的一次操作（包括新增、移动和批量删除），Ctrl/Cmd+Shift+Z 或 Ctrl+Y 重做。输入区保留原生快捷键。Agent 调用由对话中的结果卡片单独撤销和重做。

“节点预览”与主画布共享同一张图和参数面板。打开时选中已有生图节点，没有则新建。模型列表由 `canvasImages.generationModels` 提供，运行前等待编辑提交，再由 `canvasImages.runNode` 调用 `flows.run`。关闭预览保留节点、参数与输出，不取消任务。离线联调见 [Electron 夹具](../../../e2e/)。

收到画布定位请求后，以 100% 缩放居中并选中目标节点。镜像确认更新后发出 `hua/canvas/changed`，让卡片重新查询撤销状态。

画布节点通过 `NodeUiRegistry`（`NodeUiDefinition`）注册，内置 `text` 与 `video_generation` 节点定义，并通过 Client 服务 `ctx.canvasNodeUi` 开放给 B7 等后续扩展插件使用。节点视图通过 `Mirror.subscribeNode(id, listener)` 按节点 ID 粒度订阅 Y.Map 变更，并由 `React.memo` 隔离无关节点的重渲染。`video_generation` 卡片展示标题、模型、提示词摘要、封面缩略图（`urlFor(id, 'poster')`）、时长角标与 Agent 标记，并覆盖空态、有结果态、运行态与错误态。

动态参数表单 `ModelParamsForm` 按 `ModelSpec` 的 `ModelParamsUi` 描述自动渲染 `select`、`number`、`integer`、`slider`、`boolean`、`text` 控件与 `basic`/`advanced` 分组，供 `video_generation` 与 `image_generation` 节点复用；切换模型时通过 `reconcileModelParams` 保留兼容字段并重置不兼容或已移除字段。`GenerationNodeInspector` 与 `VideoGenerationCard` 接入 `flows.run({ nodeId })` 与 `flows.cancel(runId)`，并在参数缺失、校验不通过或无可用连接时展示本地化提示。

内置分组容器节点 `flow_group`（可执行流程组）与 `node_group`（视觉分组）支持框选/多选后通过 Remote `groupNodes`/`ungroupNode`（底层调用 `canvas.apply` 的 `group`/`ungroup` op）成组与解组、拖拽组容器联动子节点移动、拖拽组内子节点自适应容器边界，以及本地折叠/展开视图。`flow_group` 头部提供「运行整组」与「取消运行」按钮，经 `canvasImages.runGroup`/`cancelRun` 调用 `ctx.flows.run({ groupId })` 与 `ctx.flows.cancel`，并汇总展示组级与成员级运行状态。

显示检查器时，底部选区工具条靠左排列，位于视口控件上方。空间不足时，按钮在检查器左侧换行。

单选节点时，顶部工具条按节点类型提供运行、复制、创建副本、下载原文件、移出组和删除。运行沿用检查器或流程组的校验和确认。画布内用 Cmd/Ctrl+C、V 复制和粘贴，Cmd/Ctrl+D 直接创建副本；编辑框保留原生快捷键。复制和创建副本会等待所选节点及组内所有后代（含折叠成员）保存完毕，保存失败则停止。节点快照仅在当前画布连接内有效。连续复制以最后一次选择为准。复制节点时只向系统剪贴板写入类型标记。随后从外部复制文件，粘贴时只导入文件。

新建菜单中的音频入口选择本地 MP3、WAV、M4A 或 Ogg 文件。与本地上传共用 `/api/hua.canvas.upload`，媒体库和 FFmpeg 确认音频格式后创建 `local_upload` 节点。节点可播放、下载原件，并可连接到支持参考音频的视频节点。取消或导入失败不创建节点。

`canvasImages.changeGroupMode` 在 Host 校验嵌套关系和成员运行状态，按当前用户的撤销来源一次解组并重组。组类型不可原位修改，切换后返回新组 ID，保留标题、成员和成员位置。`replaceUpload` 复用画布更新操作，已有输出连线时只允许同类媒体。`nodeHistory` 返回当前节点最近的手动任务和所有已写入版本对应的任务信息，不返回供应商配置。
