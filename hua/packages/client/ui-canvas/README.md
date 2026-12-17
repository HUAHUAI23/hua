# @hua/ui-canvas

画布面板通过 canvas.snapshot 获取 Host Yjs 差量，通过 canvas.follow 接收按序更新并确认。序号不连续时重新请求差量。切换画布时取消订阅并销毁镜像。客户端通过 canvas.edit 新建文本或批量移动节点，身份由 Host 连接提供。

超过 100 个节点且缩放低于 45% 时显示全图概览，放大后可选择和拖动文本卡片。性能测量见 [浏览器基准](../../../benchmarks/canvas-render/README.md)。

鼠标拖动结束或键盘移动时批量提交最终位置。同步更新保留当前选中状态和拖动预览，写入失败后恢复已确认的位置并保留新建草稿。断流后使用当前镜像的 state vector 补取差量。若流再次结束且快照序号没有推进，界面保留已确认的画面并提示重新连接。

模型列表 `canvasImages.generationModels` 按各能力当前所选来源判断连接可用性。“节点预览”通过 `canvasImages.models` 读取 GEN 的图片模型、尺寸与质量选项。点击运行时，`canvasImages.run` 用当前画布和节点 ID、用户身份、该能力当前所选来源和本次点击的幂等键创建持久化任务。`canvasImages.read` 只返回该节点的任务状态与输出媒体 ID。成功后通过 `/hua/media/<id>` 显示原图，失败时保留上次成功的版本。

主画布当前只支持文本操作。预览中的节点草稿、版本选择和本地上传预览随窗口关闭释放，关闭不会取消已提交的任务。任务和输出由 TSK 与媒体库持久化。离线联调见 [Electron 夹具](../../../e2e/)。

收到画布定位请求后，以 100% 缩放居中并选中目标节点。镜像确认更新后发出 `hua/canvas/changed`，让卡片重新查询撤销状态。

画布节点通过 `NodeUiRegistry`（`NodeUiDefinition`）注册，内置 `text` 与 `video_generation` 节点定义，并通过 Client 服务 `ctx.canvasNodeUi` 开放给 B7 等后续扩展插件使用。节点视图通过 `Mirror.subscribeNode(id, listener)` 按节点 ID 粒度订阅 Y.Map 变更，并由 `React.memo` 隔离无关节点的重渲染。`video_generation` 卡片展示标题、模型、提示词摘要、封面缩略图（`urlFor(id, 'poster')`）、时长角标与 Agent 标记，并覆盖空态、有结果态、运行态与错误态。

动态参数表单 `ModelParamsForm` 按 `ModelSpec` 的 `ModelParamsUi` 描述自动渲染 `select`、`number`、`integer`、`slider`、`boolean`、`text` 控件与 `basic`/`advanced` 分组，供 `video_generation` 与 `image_generation` 节点复用；切换模型时通过 `reconcileModelParams` 保留兼容字段并重置不兼容或已移除字段。`GenerationNodeInspector` 与 `VideoGenerationCard` 接入 `flows.run({ nodeId })` 与 `flows.cancel(runId)`，并在参数缺失、校验不通过或无可用连接时展示本地化提示。

内置分组容器节点 `flow_group`（可执行流程组）与 `node_group`（视觉分组）支持框选/多选后通过 Remote `groupNodes`/`ungroupNode`（底层调用 `canvas.apply` 的 `group`/`ungroup` op）成组与解组、拖拽组容器联动子节点移动、拖拽组内子节点自适应容器边界，以及本地折叠/展开视图。`flow_group` 头部提供「运行整组」与「取消运行」按钮，经 `canvasImages.runGroup`/`cancelRun` 调用 `ctx.flows.run({ groupId })` 与 `ctx.flows.cancel`，并汇总展示组级与成员级运行状态。
