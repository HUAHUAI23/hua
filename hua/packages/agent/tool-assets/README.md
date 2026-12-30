# @hua/tool-assets

Host 工具通过 `@hua/agent-kit` 注册 `asset_list`、`asset_read`、`create_asset`、`update_asset`、`delete_asset`、`asset_attach_image`、`adopt_asset_image` 和 `remove_asset_image`，并直接调用 `ctx.storyAssets`。工具从会话所在工作区取得项目资产范围。没有画布时也可读写角色、场景和道具。

会话没有操作画布时，`asset_list` 和 `list_reserved_refs` 返回空列表，`asset_read` 返回无匹配说明。读取工具是 `read` / `instant`，资产编辑工具是 `draft` / `instant`。写入来源由 Host 根据 Session 与工具调用生成。参数、资产引用和图片引用错误返回稳定错误码及可执行的修正建议。新建、修改和挂图返回 `hua.asset.changed.v1` 元数据，结果正文只包含引用和简短摘要。

## Model Experience

调用 `asset_list` 查找会话工作区中的引用，再用 `asset_read` 查看描述、状态引用、图片引用、媒体 ID、主图标记和图片说明。传入状态引用只列该状态的图片，传入图片引用只列该图片及所属状态。创建或更新角色、场景、道具时只使用用户提供或确认的信息。`create_asset` 遇到同名同类资产会拒绝创建。`update_asset` 需要资产引用，保留省略的名称或描述。挂图只接受资产或状态引用，资产引用指向默认状态。添加图片前先通过 `media_view` 检查已经导入的图片，再用 `asset_attach_image` 将媒体 ID 绑定到资产或状态。

用户要用其他工作区的资产时，先用 `read_workspace` 取得 `workspaceId`，传给 `asset_list` 查引用，再用 `copy_asset` 复制到本工作区。其他工具只访问本工作区。`create_asset` 和 `copy_asset` 遇到同名资产都不写入，要求助手先问用户是不是同一个，不同时换名称。

`asset_voice` 用 `bind`、`primary`、`remove` 绑定已导入音频、切换主声音或解除绑定。`asset_read` 和编辑结果按主声音在前列出媒体 ID。

`asset_video` 用 `bind`、`remove` 管理角色、场景或道具的预览视频。`asset_read` 列出媒体 ID、格式、时长和大小，只供预览与对话引用。

挂图前工具通过 `ctx.mediaStore.get` 检查媒体可用性和图片类型。媒体缺失、不可用或类型不符时返回 `HUA_ASSET_MEDIA_INVALID`，保留原有绑定和主图。请重新选择或导入图片。

`adopt_asset_image` 和 `remove_asset_image` 接受图片引用，分别选为主图和解除绑定。`delete_asset` 先列出当前作用域中的分镜和节点，用户确认后带回 confirmation。预览检查角色声音、图片、上传媒体和下游节点实际使用的上游输出。资产内容或引用列表变化会重新预览。

画布已删除、引用过期或服务错误时，按错误码刷新信息或用 `list_canvases` 和 `open_canvas` 选择其他画布，不要猜测引用或重复未知结果的写操作。

助手在清单、详情和回执正文中使用 `@名称`。写操作的卡片元数据保留原键，便于改名后定位。

## 生成资产图

`check_visual_inputs` 按本次分镜的 `documentId` 和 `shotIds` 或当前画布独立节点的 `nodeIds` 核对引用。编译后的提示词可能丢失缺图引用，传入编译节点（`createdBy=plan`）时工具会拒绝核对并提示改传原分镜和镜号。分镜图（`stage=storyboard`）优先取首帧，视频（`stage=video`）同时核对正文和首帧。每个造型的 `inputs` 包含图片、候选、待处理任务和所选范围内受影响的镜头。工具正文及提问卡都从这份记录生成。未绑定的候选不算主图，正在生成或待核实的任务不进入本次待补列表。

先只读核对，再用 `askRefs` 指定需要用户决定的造型引用。提问卡仅询问相关缺图，用户可上传、让 AI 补图、仅本次忽略或另写要求。答复和已记录的忽略只在当前用户消息、画布、阶段、目标内容和所问造型的输入版本一致时有效。镜号或节点换序、其他造型的任务进度或出图不影响决定，回执按答题后的最新状态列出待补项。上传后原样采用时用 `asset_attach_image` 并设 `isPrimary=true`，重新核对后只对明确要求补齐的剩余造型调用 `generate_asset_images`。提问不报价、不启动任务，授权沿用生成设置。

`estimate_asset_images` 使用与 `generate_asset_images` 相同的请求，按资产状态去重，返回跳过原因、实际出图数量、参数与费用。画布未设生图默认值时可使用已指定的模型，未指定则先请用户选择。估价不创建节点、不申请审批、不提交任务。

`generate_asset_images`（`spend` / `job`）接受已入库的资产名、资产引用或状态引用数组 `refs`。例如用户在 `extract_assets` 的候选卡片上选用林雾和夏舟后，助手可直接调用 `generate_asset_images({"refs":["林雾","夏舟"],"request":"白底正面"})`。沿用画布的生图模型、分辨率和画幅。仅用户明确指定其他模型时传 `model` 和 `userOverride`，结果列出差异。提示词包含资产类别、名称、状态、描述、已定图片风格及补充要求。

同一状态只提交一次。整批经 agent-kit 授权后才用同一 Agent 来源放置节点，各节点走 flows 和 genTasks。提交后立即逐项返回节点、任务 ID、已挂载的 Job ID 和当前状态。任务结算时，助手通过原会话的后台通知收到状态引用、节点与结果摘要。成功项在摘要和结构化结果的 `imageRef` 中返回关联图片引用，失败项说明如何重试。普通补图即使显式传入 `primary` 也跳过已有图。明确要求附加图或候选图时可以继续生成。所有操作都跳过生成中和结果待核实的状态。重试只传失败项，下载失败按原任务重试下载。修改或重做传 `operation: "edit"` 或 `"regenerate"`，也可传 `regenerate: true`。修改和重做默认替换主图并保留旧图。修改会将当前造型主图用于报价、审批预览和画布参考图输入，原图不可用或模型不支持时不提交。`resultPolicy` 可指定 `primary`、`additional`（附加图）或 `candidate`（多来几张看看）。`asset_read` 列出候选原因及可能过期的原因，用 `adopt_asset_image` 采用，或用 `remove_asset_image` 放弃。

每项派发前会再次核对资产、风格和模型输入。内容变化的项不提交，核对后重新报价。首项登记后，按会话和调用 ID 在估价前拒绝整批重放。停止后不再派发剩余项，已提交任务仍按原绑定接收回执。补画未完成项需要新调用。

本机表 `asset_image_requests` 在派发前记录会话、调用、画布节点与状态。任务成功后按原状态 ID 关联输出。资产 Host 重启时只核对未关联的任务，已关联的回执不会恢复用户后来移除的图片。生成成功但关联失败时，先检查资产状态和任务输出，避免再次计费。

`list_reserved_refs` 列出当前作用域占用及删除后保留的引用键。`delete_variant` 只接受非默认状态引用，先报告该状态及图片涉及的分镜、节点和图片绑定数。分镜正文与首帧分别沿用编译器按资产引用、状态标题或状态键选图的规则。用户确认后传回 `confirmation`，影响变化时须重新确认。仍被继承的状态不能删除。`update_asset_image` 用图片引用和 `caption` 修改说明，空字符串清除说明，保留主图选择。

`create_variant` 用资产引用、唯一的 `stateKey` 和 `title` 新增状态，`update_variant` 用非默认状态引用修改标题。`prepare_asset_node` 接受资产或状态引用，在绑定画布复用或创建预填图片节点，不提交生成。状态写入和新建节点均记录助手会话与根调用 ID，可按该次调用撤销新建节点。

`asset_list` 指定 `type=media` 时只查会话工作区已引用的媒体，可用 `mediaKind`、`source`、`search` 筛选，下一页传 `cursor`。每页最多 20 个媒体 ID。会话没有工作区或画布时返回空列表。

资产图审批显示将要创建的节点名称，批准后才创建节点。
