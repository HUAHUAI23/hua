# AGT-CAP · 界面与助手能力对照

[任务 #813](https://github.com/HUAHUAI23/hua/issues/813) · [总体计划 §2](../00-master-plan.md#2-不可违反的设计原则) · [原子工具规则](AGT-TOOLS.md) · [完成标准](../05-definition-of-done.md)

## 1. 盘点口径

在 `hua/packages/client/*/src` 中按 `ctx.remote.服务.方法` 去重，含别名、订阅和索引调用。每个方法登记为已有工具、底座工具、缺工具、本人操作或纯显示状态。底座工具指助手用底座自带的文件或终端工具就能完成同一操作。按同一用户目标判断覆盖，部分可做的按缺口登记。一个方法可以承载多个能力，一个能力也可能对应多个界面入口。挂载描述符的 `$mount`、管理流的 `$stream` 不调用业务方法，流内的 Host 调用仍登记。HTTP、底座自带工具和客户端本地事件不计入分母。

- 文档可枚举历史、读指定版本、检查上游变化并按当前版本号恢复。资产可查保留引用、管理状态、修改图片说明和切换主图。准备节点不提交生成。
- [画布工具](../../packages/agent/tool-canvas/README.md)已能断线、解组和切换历史输出。流程可运行单节点、整组、组内子集或从起点到可选下游终点。助手可查找、新建和选取画布，会话选择与页面导航互相独立。
- 知识库、模型价格、用量与余额、账号与会员状态都缺查询入口。上下文中偶尔出现的摘要不能代替用户主动查询。价格查询只读，生成审批按 #818，不增加单独报价工具。
- 能力按 `hua/packages/agent/tool-*/src` 和 `hua/packages/agent/agent-kit/src` 的定义判断，装配见 `hua/bundle/hua-base/cordis.patch.yml`。以默认通用助手为准，服务可用性、模型模态和会话权限仍需满足。只读状态快照与业务结果可由助手查询；纯显示状态只含订阅、布局、按钮提示等交互细节。

## 2. Host 方法登记

桌面版模型设置通过 `dshDesktop.cliCredentials.get` 和 `dshDesktop.cliCredentials.set` 查看或更改命令行读取密钥的授权。仅主窗口可调用这两个 Electron IPC 方法，系统授权由本人操作，不提供助手工具。

浏览器版的 `/auth` 表单只在服务器端调用 `huaCredentialStorage.status`（显示状态）、`huaCredentialStorage.enableFile`（本人授权存放主密钥）和 `huaCredentialStorage.reset`（本人重新验证登录密码并确认后留存旧凭据）。三者都不暴露为客户端 Remote 方法或助手工具。

底座工作区选择器的 `workspace.missingDirectories` 提供目录缺失状态。`workspace.create` 重新指定目录会改变本地工具可访问的路径，由本人选择和授权。两者属于底座，不计入下表。

已有工具列出当前名称，缺工具列出目标名称与第 5 节任务号或已有 Issue。例外必须写明理由。混合接口按可交给助手的部分登记，本人步骤保留在界面。表中的任务号不是新开的 Issue。

| Host 方法 | 分类 | 工具 | 覆盖依据、例外理由或待补产出 |
| --- | --- | --- | --- |
| `canvas.listForLibrary` | 已有工具 | `list_canvases` | 资产页只读目录，跳过损坏项并返回其 ID |
| `canvas.list` | 已有工具 | `list_canvases` | 返回可访问画布的 ID、标题、项目与当前项 |
| `canvas.create` | 已有工具 | `create_canvas` | 用标题建空画布，返回 ID 并选中 |
| `canvas.preview` | 纯显示状态 | — | 列表卡片展示节点数、近期图片和布局位置 |
| `canvas.manage` | 已有工具 | `manage_canvas` | 重命名、独立复制、核对原名后软删除 |
| `canvasLayout.ensureMainSession` | 纯显示状态 | — | 为作品打开独立会话，或在画布首次发消息时打开主会话。助手用 `open_canvas` 选择操作画布，不创建或改绑主会话 |
| `canvasLayout.openSessionCanvas` | 已有工具 | `list_canvases`、`create_canvas`、`open_canvas` | 普通会话打开助手当前选择的画布，没有目标时按会话主题创建并选中 |
| `canvasLayout.generationPermission` | 本人操作 | — | 仅用户可在会话权限菜单查看和切换生成确认方式，助手不能代改 |
| `canvas.snapshot` | 已有工具 | `canvas_read` | 节点与边的当前内容，向量增量由界面同步 |
| `canvas.follow` | 纯显示状态 | — | Y.Doc 增量订阅，断线重同步 |
| `canvas.hasNode` | 已有工具 | `canvas_read` | 按节点 ID 查是否仍存在 |
| `canvas.saveView` | 纯显示状态 | — | 保存个人视口与布局 |
| `canvas.edit` | 已有工具 | `canvas_set_real_person_mode`、`canvas_set_default`、`canvas_add_nodes`、`canvas_update_node`、`canvas_move_nodes`、`canvas_remove_nodes`、`canvas_connect`、`canvas_disconnect`、`canvas_group`、`canvas_ungroup` | 内容与布局编辑按操作分发，复制可读后新建，见 #802 |
| `canvas.undo` | 已有工具 | `undo_edit` | C3 · 撤回指定可撤销事务，返回序号 |
| `canvas.redo` | 已有工具 | `redo_edit` | C3 · 重做指定事务，返回序号 |
| `canvas.canUndoAgentCall` | 纯显示状态 | — | 卡片按钮是否可用，执行时由 Host 重新检查 |
| `canvas.undoAgentCall` | 已有工具 | `undo_edit` | C3 · 按原始 seq 撤回本会话的操作，可加 callId 核对 |
| `canvas.redoAgentCall` | 已有工具 | `redo_edit` | C3 · 按原始 seq 恢复本会话的操作，可加 callId 核对 |
| `canvasImages.models` | 已有工具 | `list_models` | M1 · 图像模型与可用性 |
| `canvasImages.generationModels` | 已有工具 | `list_models` | M1 · 生成模型、能力与可选参数 |
| `canvasImages.reconcileParams` | 已有工具 | `canvas_update_node` | 换模型的参数适配归入编辑，界面草稿建议无需独立工具 |
| `canvasImages.validateParams` | 已有工具 | `canvas_add_nodes`、`canvas_update_node` | 提交时按模型校验并返回字段错误 |
| `canvasImages.updateNode` | 已有工具 | `canvas_update_node` | 返回变更字段 |
| `canvasImages.selectOutput` | 已有工具 | `canvas_select_output` | taskId 和 index 选版，null 跟随最新 |
| `canvasImages.replaceUpload` | 已有工具 | `canvas_update_node` | 修改已入库媒体引用 |
| `canvasImages.cropImage` | 已有工具 | `canvas_update_node` | 按比例或选框与主体位置裁切节点图片，追加派生新版本或旁置新节点，支持单步撤销 |
| `canvasImages.annotateImage` | 已有工具 | `canvas_update_node` | 基于原图替换完整标注，保存可继续修改的新版本 |
| `canvasImages.collageImages` | 已有工具 | `canvas_update_node` | 以 nodeId 开头，按 collage.additionalNodeIds 顺序拼图，可设排列、间距、底色和名称 |
| `canvasImages.collageSources` | 已有工具 | `canvas_update_node` | 界面用来源记录提示重新拼图，助手按指定节点调用同一合成服务 |
| `canvasImages.groupNodes` | 已有工具 | `canvas_group` | 返回组 ID |
| `canvasImages.ungroupNode` | 已有工具 | `canvas_ungroup` | 保留成员 |
| `canvasImages.connectEdge` | 已有工具 | `canvas_connect` | 返回边 ID |
| `canvasImages.disconnectEdge` | 已有工具 | `canvas_disconnect` | 同步清理输入槽 |
| `canvasImages.changeVideoInput` | 已有工具 | `canvas_update_node` | 通过 mediaSlots 同步素材用途与边 |
| `canvasImages.run` | 已有工具 | `generate_image` | 返回生成任务 ID |
| `canvasImages.estimateNode` | 已有工具 | `generate_image`、`generate_video`、`flow_run` | 生成前展示预计费用，不单独审批 |
| `canvasImages.quoteNode` | 已有工具 | `flow_run` | 运行前免费估价，按当前节点参数与云端连接计算 |
| `canvasImages.runNode` | 已有工具 | `generate_image`、`generate_video`、`flow_run` | 单节点运行 |
| `canvasImages.runGroup` | 已有工具 | `flow_run` | 整组（含子组）或 memberIds 指定的组内生成节点共用一次审批，缺组外上游时说明节点 |
| `canvasImages.runDownstream` | 已有工具 | `run_downstream` | C4 · 支持起点和可选终点 until，返回运行 ID |
| `canvasImages.read` | 已有工具 | `check_task` | 按任务 ID 读取生成状态与产物 |
| `canvasImages.nodeHistory` | 已有工具 | `list_node_attempts` | 节点尝试含手动失败记录、时间和提示词 |
| `canvasImages.nodeRunStates` | 已有工具 | `list_tasks` | 按画布列流程和节点状态、关联任务 ID |
| `canvasImages.followRuns` | 纯显示状态 | — | 节点状态增量推送 |
| `canvasImages.retryDownload` | 已有工具 | `retry_download` | 仅恢复原任务下载，返回任务状态及对应运行 ID |
| `canvasImages.retrySave` | 已有工具 | `retry_save` | 原运行产物去重写回，返回任务状态与运行 ID |
| `canvasImages.cancelRun` | 已有工具 | `cancel_task` | 按运行 ID 停止流程，也可用生成任务 ID 停止下载 |
| `cardTasks.get` | 已有工具 | `check_task` | 手动和本会话生成任务及结果 ID |
| `cardTasks.watch` | 纯显示状态 | — | 任务卡实时进度 |
| `cardTasks.cancel` | 已有工具 | `cancel_task` | 取消生成，返回最新状态 |
| `cardTasks.retry` | 已有工具 | `retry_task` | 确认失败后按原任务重试并返回状态版本 |
| `cardTasks.getAsset` | 已有工具 | `asset_read` | 用资产引用读卡片内容 |
| `cardTasks.getDocument` | 已有工具 | `doc_read` | 按 ID 读正文 |
| `cardTasks.getFlowRun` | 已有工具 | `check_task` | 当前画布内的流程及逐节点状态 |
| `cardTasks.watchFlowRun` | 纯显示状态 | — | 流程卡实时进度 |
| `cardTasks.cancelFlowRun` | 已有工具 | `cancel_task` | 停止可访问的手动或本会话流程 |
| `taskQueue.list` | 已有工具 | `list_tasks` | 当前画布或项目的近期任务分页与任务 ID |
| `taskQueue.watch` | 纯显示状态 | — | 任务入口和提示增量更新 |
| `taskQueue.retry` | 已有工具 | `retry_task` | 重新生成须经花费策略，下载失败用 retry_download，未知结果拒绝重试 |
| `taskQueue.cancel` | 已有工具 | `cancel_task` | 取消可访问的生成任务，含手动任务 |
| `taskQueue.pausedByVendors` | 纯显示状态 | — | 插件页停用厂商前提示会暂停几个任务，任务明细见 `list_tasks` |
| `documents.list` | 已有工具 | `doc_list` | 摘要和版本 |
| `documents.read` | 已有工具 | `doc_read` | 可传 version 读历史正文 |
| `documents.save` | 已有工具 | `doc_save` | 按 expectedVersion 追加 |
| `documents.history` | 已有工具 | `list_doc_versions` | D1 · 版本、时间、作者和上游依据 |
| `documents.restoreVersion` | 已有工具 | `restore_doc_version` | D1 · 校验当前版本，返回恢复后的新版本 |
| `documents.staleness` | 已有工具 | `check_doc_sources` | D1 · 上游已变更的文档和版本差异 |
| `storyAssets.listForLibrary` | 已有工具 | `asset_list` | 资产页按作用域读取可用故事资产并报告缺失 |
| `storyAssets.list` | 已有工具 | `asset_list` | 分类筛选，返回引用 |
| `storyAssets.get` | 已有工具 | `asset_read` | 资产、状态与图片详情 |
| `storyAssets.upsert` | 已有工具 | `create_asset`、`update_asset` | 新建和按引用修改基本字段 |
| `storyAssets.copy` | 已有工具 | `copy_asset` | 从其他工作区复制资产，连同状态、图片和声音，重名时不合并 |
| `storyAssets.reservedRefs` | 已有工具 | `list_reserved_refs` | A1 · 已占用与保留的引用名 |
| `storyAssets.delete` | 已有工具 | `delete_asset` | #817 先说明引用影响，返回删除结果 |
| `storyAssets.deleteVariant` | 已有工具 | `delete_variant` | A2 · 状态删除结果与受影响引用 |
| `storyAssets.changeVideo` | 已有工具 | `asset_video` | 关联或解除用于预览和对话引用的视频 |
| `storyAssets.changeVoice` | 已有工具 | `asset_voice` | 绑定、切换主声音或移除角色声音 |
| `storyAssets.addImage` | 已有工具 | `asset_attach_image` | 已导入图片挂到状态，可在添加时设主图 |
| `storyAssets.updateImage` | 已有工具 | `update_asset_image` | A3 改说明。`adopt_asset_image` 已能切换主图并返回图片引用 |
| `storyAssets.removeImage` | 已有工具 | `remove_asset_image` | 解除关联，返回已移除的图片引用 |
| `storyAssets.watch` | 纯显示状态 | — | 资产目录变动通知 |
| `assetActions.listMedia` | 已有工具 | `asset_list` | type=media 查询当前工作区，只有人的资产页可全局浏览 |
| `assetActions.canReferenceMedia` | 已有工具 | `media_view` | 对话插入素材前核对目标工作区的读取权限，不新增授权。 |
| `assetActions.mediaUses` | 已有工具 | `asset_list`、`canvas_read` | 工作区内按媒体 ID 核对节点输入和历史版本。跨工作区汇总只在全局资产页供本人查看。 |
| `assetActions.addMedia` | 已有工具 | `canvas_add_nodes` | 按媒体 ID 批量创建 local_upload 节点，跨工作区复用由本人指定目标。 |
| `assetActions.removeMedia` | 本人操作 | — | 全局移除涉及所有工作区的上传引用，按 ui-refresh §5 限本人确认，助手只有当前工作区权限。 |
| `assetActions.saveVariant` | 已有工具 | `create_variant`、`update_variant` | A2 · 独立新增状态、改状态标题，返回状态引用 |
| `assetActions.openImageNode` | 已有工具 | `prepare_asset_node` | A3 · 取或建预填节点，返回节点 ID，不触发 #817 的付费生成 |
| `knowledge.libraries` | 已有工具 | `knowledge_list` | 助手只列出当前对话可见的库 |
| `knowledge.createLibrary` | 已有工具 | `knowledge_create` | 新建知识库，返回库标识 |
| `knowledge.references` | 纯显示状态 | — | 首页和库内页标注哪些工作区在用，助手只可查看当前对话的有效库 |
| `knowledge.reference` | 已有工具 | `knowledge_reference` | 增减引用，助手限当前对话及所属工作区或作品 |
| `knowledge.handoffReferences` | 已有工具 | `knowledge_reference` | 定稿交接批量追加工作区引用，失败时只撤销本次新增项 |
| `knowledge.pinned` | 已有工具 | `knowledge_list` | 每份资料的 always 字段标明是否每次都参考 |
| `knowledgeFiles.list` | 已有工具 | `knowledge_list` | 只列出当前对话范围内的资料和文件夹 |
| `knowledgeFiles.setAlways` | 已有工具 | `knowledge_always` | 设置或取消每次都参考 |
| `knowledgeFiles.passage` | 已有工具 | `knowledge_read` | 按位置读取原文段落，列表用开头一段显示摘要 |
| `knowledgeFiles.read` | 已有工具 | `knowledge_read` | 带版本和位置的原文，可续读 |
| `knowledgeFiles.search` | 已有工具 | `knowledge_search` | 按名称和正文搜索，保留命中段落 |
| `knowledgeFiles.watch` | 纯显示状态 | — | 文件变化通知 |
| `knowledgeFiles.write` | 已有工具 | `knowledge_save` | 共用写锁和版本冲突检查 |
| `knowledgeFiles.create` | 已有工具 | `knowledge_add` | 新建文件夹、添加或导入文本 |
| `knowledgeFiles.move` | 已有工具 | `knowledge_move` | 库内移动和改名，不覆盖 |
| `knowledgeFiles.trash` | 已有工具 | `knowledge_remove` | 移入本库回收站 |
| `knowledgeFiles.listDeleted` | 已有工具 | `knowledge_deleted` | 列出可恢复的文件和文件夹 |
| `knowledgeFiles.restore` | 已有工具 | `knowledge_restore` | 恢复一项，不覆盖 |
| `promptPacks.catalog` | 已有工具 | `prompt_pack_list` | 包目录、当前选择和切换版本 |
| `promptPacks.readPackage` | 已有工具 | `prompt_pack_read` | 按包、链和语言读取有序模块，含停用项 |
| `promptPacks.preview` | 已有工具 | `prompt_pack_preview` | 系统协议、启用模块和输出要求 |
| `promptPacks.createPackage` | 已有工具 | `prompt_pack_create` | 新建空白个人包 |
| `promptPacks.copyPackage` | 已有工具 | `prompt_pack_copy` | 复制指定版本为个人包 |
| `promptPacks.updatePackage` | 已有工具 | `prompt_pack_rename` | 修改名称和说明 |
| `promptPacks.deletePackage` | 已有工具 | `prompt_pack_delete` | 删除未生效的个人包 |
| `promptPacks.activatePackage` | 已有工具 | `prompt_pack_activate` | 核对包版本与切换版本后激活 |
| `promptPacks.importPackage` | 已有工具 | `prompt_pack_import` | 从 JSON 导入独立个人包 |
| `promptPacks.exportPackage` | 已有工具 | `prompt_pack_export` | 导出双语模块为 JSON |
| `promptPacks.replaceModules` | 已有工具 | `prompt_module_add`、`prompt_module_edit`、`prompt_module_move`、`prompt_module_delete` | 按链和语言增删、编辑、启停和排序，写入时核对包版本 |
| `chains.run` | 已有工具 | `compile_shots` | 界面只发起分镜编译，工具复用同一预览逻辑，返回运行 ID 和逐镜报告 |
| `chains.adjustDurations` | 已有工具 | `compile_shots` | 用原运行 ID 将越界镜头调至最近可选时长，整批重验，保留合法时长和手改 |
| `chains.apply` | 已有工具 | `write_script`、`revise_script`、`set_style`、`extract_assets`、`write_storyboard`、`revise_storyboard`、`compile_shots` | 剧本、风格和分镜校验版本后直接保存，计划无阻塞时直接插入画布。资产候选由用户在卡片中逐项采纳 |
| `chains.outcome` | 已有工具 | `write_script`、`revise_script`、`set_style`、`extract_assets`、`write_storyboard`、`revise_storyboard`、`compile_shots`、`watch_video`、`review_shots` | 各创作工具在运行结束时直接返回结果和诊断，写入成功时附回执 |
| `chains.cancel` | 已有工具 | `cancel_task` | 取消并保留用量 |
| `chains.watch` | 纯显示状态 | — | 链进度与结束通知 |
| `playbooks.list` | 已有工具 | `playbook_read` | 作品列表 |
| `playbooks.read` | 已有工具 | `playbook_read` | 焦点、阶段、剧本创作备注、人物来源与差异、检查点和历史候选 |
| `playbooks.history` | 已有工具 | `playbook_read` | 整部作品的检查点目录，助手用 history 按位置分页查看 |
| `playbooks.listModels` | 已有工具 | `playbook_read` | models 分页列出写作步骤可选的模型名称与标识 |
| `playbooks.listMethods` | 已有工具 | `playbook_read` | 方法列表 |
| `playbooks.method` | 已有工具 | `playbook_read` | 方法步骤与发送内容预览 |
| `playbooks.publish` | 已有工具 | `playbook_publish` | 发布或修改方法时可为步骤指定 model（provider 与 model ID），省略则跟随作品 |
| `playbooks.copyMethod` | 已有工具 | `playbook_copy` | 复制方法 |
| `playbooks.renameMethod` | 已有工具 | `playbook_rename_method` | 重命名方法 |
| `playbooks.deleteMethod` | 已有工具 | `playbook_delete_method` | 删除方法，保留已建作品 |
| `playbooks.setDefaultMethod` | 已有工具 | `playbook_activate` | 设置新作默认方法 |
| `playbooks.previewMethodImport` | 已有工具 | `playbook_import` | 导入前校验文件并预览 |
| `playbooks.create` | 已有工具 | `playbook_create` | 从已有文档的当前版本创建作品 |
| `playbooks.createFromText` | 已有工具 | `playbook_create_from_text` | 在同一事务中保存原文与初版并创建作品，省略方法时使用共用默认方法，按文字创作域和请求 ID 去重 |
| `playbooks.update` | 已有工具 | `playbook_set_creative_notes`、`playbook_rename`、`playbook_archive`、`playbook_unarchive`、`playbook_episode_count`、`playbook_episode_add`、`playbook_episode_rename`、`playbook_episode_delete`、`playbook_material_add`、`playbook_material_replace`、`playbook_material_rename`、`playbook_material_remove`、`playbook_material_select`、`playbook_character_add`、`playbook_character_edit`、`playbook_character_merge`、`playbook_character_delete`、`playbook_character_select`、`playbook_character_retry` | 校验修订后管理作品、分集、人物、文字和附件资料，按步骤选择参考，重试人物整理 |
| `playbooks.removeScript` | 已有工具 | `playbook_delete` | 经作者确认删除作品，保留文档与画布内容 |
| `playbooks.estimate` | 已有工具 | `playbook_run` | 写作前内部估算，#818 |
| `playbooks.run` | 已有工具 | `playbook_run` | 启动单步写作，传 candidateRunId 与要求修改待审稿，可带手改正文。无要求则从头写。传 continueRunId 保留停下时已写的正文接着写 |
| `playbooks.estimateAutoWrite` | 已有工具 | `playbook_auto_write` | 分集连写前汇总范围、步数与预计费用上限 |
| `playbooks.startAutoWrite` | 已有工具 | `playbook_auto_write` | 启动或从停顿处继续分集自动连写到指定终点集 |
| `playbooks.stopAutoWrite` | 已有工具 | `cancel_task` | 停止分集连写并取消在途单步运行，保留已采用各集 |
| `playbooks.cancel` | 已有工具 | `cancel_task` | 请求取消 |
| `playbooks.reconcile` | 已有工具 | `check_task` | 回执核对 |
| `playbooks.decide` | 已有工具 | `playbook_decide` | 采纳、拒绝或取回历史候选 |
| `playbooks.previewReopen` | 已有工具 | `playbook_continue`、`playbook_redo_step` | 确认前展示受影响的步骤和稿件 |
| `playbooks.reopen` | 已有工具 | `playbook_continue`、`playbook_redo_step` | 按预览切换历史检查点 |
| `playbooks.amend` | 已有工具 | `playbook_amend` | 确认手改稿 |
| `playbooks.exportWork` | 已有工具 | `playbook_export_work` | 已采用的作品正文和缺稿提示 |
| `playbooks.handoff` | 已有工具 | `playbook_handoff` | 确切采纳版本与人物文字副本 |
| `writingContext.follow` | 纯显示状态 | — | 工作区打开时向当前会话提供步骤、候选稿和正在写的位置，修改使用 `playbook_run`，写作途中改要求先用 `cancel_task` 停下 |
| `playbooks.watch` | 纯显示状态 | — | 工作台状态推送 |
| `playbooks.watchWriting` | 纯显示状态 | — | 正在写的正文、思考和进度推送。助手用 `check_task` 查看阶段和字数，用 `playbook_read` 的 unfinished 读取没写完的正文 |
| `reference.list` | 已有工具 | `reference_read` | 不传 ID 列绑定 |
| `reference.read` | 已有工具 | `reference_read` | 当前分镜或指定候选 |
| `reference.readEditor` | 已有工具 | `reference_read` | 分页读取分镜字段，编辑态由界面维护 |
| `reference.readBrief` | 已有工具 | `reference_read` | 读取拆解摘要、复刻范围和替换说明 |
| `reference.saveBrief` | 已有工具 | `reference_update` | 设置复刻范围和人物替换，原片观察由本人在面板校正（#809） |
| `reference.previewSave` | 纯显示状态 | — | 展示本人修改分镜的差异 |
| `reference.save` | 本人操作 | — | 按 #809 保留本人对原片分镜的校正，助手读取校正结果后另写新分镜 |
| `reference.cancel` | 已有工具 | `cancel_task` | 按运行 ID 取消，也可按作业 ID 用 `job_kill` 取消 |
| `reference.watch` | 纯显示状态 | — | 目录和进度变动通知 |
| `composeAudio.list` | 已有工具 | `canvas_read`、`asset_list`、`asset_read` | 画布音频与当前素材库声音，文件导入用 `canvas_import_media`，配乐通过 `compose_final_cut` 的 tracks 提交 |
| `compose.plan` | 已有工具 | `read_cut` | 可独立查看当前镜头选版清单或逐镜诊断 |
| `compose.validate` | 已有工具 | `check_cut` | 不提交任务即返回时长、空间估算或错误行 |
| `compose.create` | 已有工具 | `compose_final_cut` | 提交固定选版清单，返回任务 ID |
| `compose.cancel` | 已有工具 | `cancel_task` | 取消当前项目内手动或本会话发起的合成 |
| `compose.watch` | 纯显示状态 | — | 项目合成状态推送，项目任务发现见 T1 |
| `compose.save` | 已有工具 | `export_movie` | 复制合成结果到允许目录，返回相对路径，系统文件选择仍由本人完成 |
| `compose.exportMaterials` | 已有工具 | `export_cut_materials` | 导出已提交合成任务或当前清单的编号视频、配乐、字幕与清单素材包，系统目录选择由本人完成 |
| `mediaReview.list` | 已有工具 | `list_media_reviews` | 当前画布或项目可访问的素材备案、失败类别与使用任务 |
| `mediaReview.retry` | 已有工具 | `retry_media_review` | 仅重试单项失败备案 |
| `mediaReview.deleteRegistration` | 已有工具 | `delete_media_review` | 用户确认后清理未占用的备案 |
| `mediaReview.settings` | 纯显示状态 | — | 视频连接可用的备案表单与检查状态，不含密钥 |
| `mediaReview.configure` | 本人操作 | — | 填写备案与共享中转凭据、检查中转读写、确认存储费用及复查已保存的配置 |
| `mediaReview.reviewedVendors` | 纯显示状态 | — | 插件页厂商行是否标注素材备案 |
| `generation.models` | 已有工具 | `list_models` | M1 · 生成设置中的可用模型 |
| `pluginManager.listPlugins` | 底座工具 | `plugin_manager` | `list_plugins` 列出生成厂商插件的条目 ID 和启停状态 |
| `pluginManager.setPluginEnabled` | 底座工具 | `plugin_manager` | `set_plugin` 按条目 ID 启停生成厂商插件，返回生效状态。两项操作均需完全访问权限或单次批准 |
| `pluginManager.setBundleEnabled` | 底座工具 | `plugin_manager` | `set_bundle` 按整包名启停用户安装的厂商插件，返回生效状态，权限要求同上 |
| `huaExtensions.listSkills` | 纯显示状态 | — | #859 · 技能安装位置与启停状态，可调用技能由底座目录提供 |
| `huaExtensions.installSkill` | 本人操作 | — | #859 · 用户授权安装本机第三方技能 |
| `huaExtensions.changeSkill` | 本人操作 | — | #859 · 授予或撤回第三方技能访问权，涉及共享目录 |
| `huaExtensions.installServer` | 本人操作 | — | #859 · 用户安装可信服务并填写密钥，MCP 调用沿用底座权限 |
| `huaExtensions.changeServer` | 本人操作 | — | #859 · 启停服务时注册或撤回工具，删除时清理独占密钥 |
| `mcpManager.watch` | 纯显示状态 | — | #859 · 底座 MCP 连接状态及错误 |
| `connections.list` | 已有工具 | `list_connections` | M2 · 脱敏连接、模型、健康状态 |
| `connections.vendors` | 已有工具 | `list_vendors` | M2 · 厂商及支持能力 |
| `connections.vendorPlugins` | 纯显示状态 | — | 插件页厂商行的声明与连接数，助手用 `list_vendors` 与 `list_connections` |
| `connections.customChatModels` | 纯显示状态 | — | 仅决定连接编辑器为哪些目录外模型显示“支持看图”复选框，保存见 `connections.upsert` |
| `connections.upsert` | 已有工具 | `create_connection`、`update_connection` | M3 · 非密钥配置分开建改，填密钥及跨源重新授权仅本人 |
| `connections.setModelShare` | 已有工具 | `update_connection` | SVC-1b · 按图片或视频模型调整自备密钥服务的分流比例 |
| `connections.removeConnection` | 已有工具 | `remove_connection` | M3 · 按 ID 移除，连带清理密钥由 Host 处理 |
| `connections.probeChat` | 已有工具 | `test_connection` | UF-6 · listModels 读取已保存连接的模型名，填写密钥和批准单次付费测试仅限本人 |
| `connections.probeRelay` | 本人操作 | — | SVC-2 · 本人填写中转站密钥时自动检查，草稿密钥不进入对话 |
| `connections.test` | 已有工具 | `test_connection` | M2 · 只返回连通性与安全错误码 |
| `connections.sourceFor` | 已有工具 | `read_model_source` | M4 · 能力当前来源 |
| `connections.setSourceFor` | 已有工具 | `select_model_source` | M4 · 切换云端或自带密钥来源，不授予花费权限 |
| `connections.listChatModelPrices` | 已有工具 | `list_model_prices` | M5 · 对话模型价目 |
| `connections.getModelPrice` | 已有工具 | `read_model_price` | M5 · 返回指定厂商与模型的价格、单位、币种 |
| `connections.saveModelPrice` | 已有工具 | `save_model_price` | M6 · 写入本地单价，返回记录 |
| `connections.removeModelPrice` | 已有工具 | `remove_model_price` | M6 · 删除本地单价，返回生效来源 |
| `connections.followSources` | 纯显示状态 | — | 各能力的计费来源与生成厂商目录变更流 |
| `connections.followHealth` | 纯显示状态 | — | 连接健康变更流，当前值见 M2 |
| `huaUsage.breakdown` | 已有工具 | `read_usage` | U1 · 按时间和模型汇总用量与费用 |
| `huaAccount.state` | 已有工具 | `read_account` | U2 · 登录和离线状态，不返回身份与登录凭据 |
| `huaAccount.watch` | 纯显示状态 | — | 账号状态订阅 |
| `huaAccount.startSignIn` | 本人操作 | — | 本人发起浏览器登录 |
| `huaAccount.cancelSignIn` | 本人操作 | — | 取消本人的登录流程 |
| `huaAccount.retry` | 本人操作 | — | 使用保存的凭据恢复登录 |
| `huaAccount.signOut` | 本人操作 | — | 退出登录并撤销本地凭据 |
| `huaEntitlements.state` | 已有工具 | `read_membership`、`read_balance` | U2 · 分开查会员期限与可用余额，含凭证期限、余额同步时间和过期标记 |
| `huaEntitlements.refresh` | 已有工具 | `read_membership`、`read_balance` | U2 · 查询时可要求最新值，失败须标明过期 |
| `huaEntitlements.offers` | 已有工具 | `list_plans`、`read_membership` | U3 · 会员方案和公开价格，U2 · 实际会员周期 |
| `huaEntitlements.transactions` | 已有工具 | `list_transactions` | U1 · 分页账变明细 |
| `huaEntitlements.orders` | 已有工具 | `list_orders` | U3 · 订单状态与金额，隐藏支付链接 |
| `huaEntitlements.order` | 本人操作 | — | 本人创建付款订单 |
| `huaEntitlements.checkout` | 本人操作 | — | 本人进入付款 |
| `huaEntitlements.watch` | 纯显示状态 | — | 会员与余额刷新通知 |
| `huaEntitlements.watchOrders` | 纯显示状态 | — | 订单变化通知 |

KBL-1 已提供的 Host 方法中，`knowledge.updateLibrary`、`knowledge.deleteLibrary`、`knowledge.restoreLibrary` 管理库信息。客户端首次调用时逐项移入上表。

## 3. 现有工具 → 目标工具

按 [AGT-TOOLS §1](AGT-TOOLS.md#1-规则) 逐个判断。原子动作保留，混合动作拆开，重叠的合并。目标名为建议的模型入口，同名只提供一次。单纯调整命名随所属模块迁移，旧名仅供历史卡片解析。新增工具在此登记领域、动作名和产出。

| 当前工具 | 领域 | 原子性 | 目标工具 | 产出与处理 |
| --- | --- | --- | --- | --- |
| `list_canvases` | 画布 | 是 | `list_canvases` | 可用画布、项目和当前项 |
| `split_text_to_canvases` | 画布 | 是 | `split_text_to_canvases` | 在工作区按原文分段创建画布，返回画布、节点、遗漏区间与可撤销批次 |
| `create_canvas` | 画布 | 是 | `create_canvas` | 新建并选为操作目标的画布 |
| `manage_canvas` | 画布 | 是 | `manage_canvas` | 重命名、创建副本或经用户确认后删除画布 |
| `open_canvas` | 画布 | 是 | `open_canvas` | 当前会话选中的已有画布，不影响用户页面 |
| `read_workspace` | 工作区 | 是 | `read_workspace` | 本工作区已有内容的名称、是否不再询问，其他工作区的 ID 和名称 |
| `keep_in_workspace` | 工作区 | 是 | `keep_in_workspace` | 记住用户同意在本工作区做多部片子 |
| `create_workspace` | 工作区 | 是 | `create_workspace` | 新工作区的目录，传入用户消息时返回其中新对话的 ID |
| `estimate_generation` | 画布 | 是 | `estimate_generation` | 生成前核对节点或组的画幅、数量与预计费用，不派发任务 |
| `canvas_get_defaults` | 画布 | 是 | `canvas_get_defaults` | 读取当前画布图片或视频默认值、可用项与推荐项 |
| `canvas_set_real_person_mode` | 画布 | 是 | `canvas_set_real_person_mode` | 按用户选择开关当前画布真人模式 |
| `list_media_reviews` | 资产 | 是 | `list_media_reviews` | 备案状态、失败类别、账号、使用任务与清理时间 |
| `retry_media_review` | 资产 | 是 | `retry_media_review` | 重试后的备案 ID |
| `delete_media_review` | 资产 | 是 | `delete_media_review` | 删除范围与确认码或清理结果 |
| `canvas_set_default` | 画布 | 是 | `canvas_set_default` | 按用户选择设置或清除单类生成默认值 |
| `canvas_read` | 画布 | 是 | `read_canvas` | 画布摘要或详情，深度是同一读取的投影 |
| `canvas_add_nodes` | 画布 | 是 | `create_nodes` | 同一事务批量建节点，返回节点 ID |
| `canvas_update_node` | 画布 | 是 | `update_node` | 内容变更字段与图片裁切、标注新版本，按节点类型校验 |
| `canvas_move_nodes` | 画布 | 否 | `move_nodes`、`resize_nodes`、`detach_nodes` | 位移、改尺寸（含空组）和移出组可独立请求，移出最后一个成员保留空组 |
| `canvas_remove_nodes` | 画布 | 是 | `delete_nodes` | 删除的节点 ID |
| `canvas_connect` | 画布 | 是 | `connect_nodes` | 新边 ID |
| `canvas_disconnect` | 画布 | 是 | `disconnect_nodes` | 断开的边 ID |
| `canvas_group` | 画布 | 是 | `group_nodes` | 将同级节点或组编组，可以嵌套，也可创建空组，或传 groupId 加入已有组并保留原 ID |
| `canvas_ungroup` | 画布 | 是 | `ungroup_nodes` | 已解散组 ID |
| `canvas_select_output` | 画布 | 是 | `select_output` | 选版后的节点 ID，含恢复跟随最新 |
| `undo_edit` | 画布 | 是 | `undo_edit` | 撤销本会话的画布编辑或原文拆分，返回调用 ID 和新序号或批次 ID |
| `redo_edit` | 画布 | 是 | `redo_edit` | 按原始序号重做本会话的调用，返回新序号 |
| `canvas_import_media` | 文件 | 是 | `import_media` | 上传节点和媒体 ID（#803） |
| `canvas_export_media` | 文件 | 是 | `export_media` | 工作区副本与清单（#803） |
| `media_view` | 看与审 | 否 | `view_image`、`watch_video` | 图片像素或视频观察，帧时间采样进服务 |
| `list_reserved_refs` | 资产 | 是 | `list_reserved_refs` | 已占用和保留的引用键 |
| `create_variant` | 资产 | 是 | `create_variant` | 新增的状态引用 |
| `update_variant` | 资产 | 是 | `update_variant` | 状态引用和标题 |
| `delete_variant` | 资产 | 是 | `delete_variant` | 影响预览、确认码或删除结果 |
| `update_asset_image` | 资产 | 是 | `update_asset_image` | 图片引用和主图标记 |
| `prepare_asset_node` | 资产 | 是 | `prepare_asset_node` | 画布、节点 ID 和是否新建 |
| `asset_list` | 资产 | 是 | `list_assets` | 工作区资产引用列表，type=media 分页搜索本工作区素材 |
| `check_visual_inputs` | 资产 | 是 | `check_visual_inputs` | 按镜头或画布节点核对造型、图片、待处理任务和本次补图选择 |
| `asset_read` | 资产 | 是 | `read_asset` | 资产及指定状态或图片详情 |
| `create_asset` | 资产 | 是 | `create_asset` | 新资产引用 |
| `copy_asset` | 资产 | 是 | `copy_asset` | 本工作区中独立副本的引用 |
| `update_asset` | 资产 | 是 | `update_asset` | 修改后的资产引用 |
| `delete_asset` | 资产 | 是 | `delete_asset` | 引用预览与确认码，或删除结果 |
| `adopt_asset_image` | 资产 | 是 | `adopt_asset_image` | 选用的主图引用 |
| `remove_asset_image` | 资产 | 是 | `remove_asset_image` | 已移除的图片引用 |
| `estimate_asset_images` | 资产 | 是 | `estimate_asset_images` | 按资产请求去重、跳过已有图片和在途任务，只读返回参数、数量与费用 |
| `generate_asset_images` | 资产 | 是 | `generate_asset_images` | 逐项节点和任务，完成后回报关联图片引用 |
| `asset_video` | 资产 | 是 | `asset_video` | 已关联或解除关联的视频 ID |
| `asset_voice` | 资产 | 是 | `asset_voice` | 角色声音媒体 ID，主声音在前 |
| `asset_attach_image` | 资产 | 是 | `attach_asset_image` | 关联后的图片引用，独立选主图见 #817 |
| `list_doc_versions` | 文档 | 是 | `list_doc_versions` | 历史版本及依据 |
| `restore_doc_version` | 文档 | 是 | `restore_doc_version` | 追加的版本号与依据 |
| `check_doc_sources` | 文档 | 是 | `check_doc_sources` | 上游版本差异 |
| `knowledge_add` | 知识库 | 是 | `knowledge_add` | 添加一份资料或文件夹，返回实际路径 |
| `knowledge_always` | 知识库 | 是 | `knowledge_always` | 设置每次都参考 |
| `knowledge_create` | 知识库 | 是 | `knowledge_create` | 新建本地知识库，返回库标识 |
| `knowledge_deleted` | 知识库 | 是 | `knowledge_deleted` | 本库可恢复项目 |
| `knowledge_list` | 知识库 | 是 | `knowledge_list` | 对话内的库和资料清单 |
| `knowledge_move` | 知识库 | 是 | `knowledge_move` | 库内移动，返回新路径 |
| `knowledge_read` | 知识库 | 是 | `knowledge_read` | 原文、版本、位置和续读起点 |
| `knowledge_reference` | 知识库 | 是 | `knowledge_reference` | 设置当前对话、工作区或作品的引用，新增范围须用户指名 |
| `knowledge_remove` | 知识库 | 是 | `knowledge_remove` | 移入本库回收站，返回恢复路径 |
| `knowledge_restore` | 知识库 | 是 | `knowledge_restore` | 恢复资料或文件夹，返回实际路径 |
| `knowledge_save` | 知识库 | 是 | `knowledge_save` | 核对版本后保存，返回新版本 |
| `knowledge_search` | 知识库 | 是 | `knowledge_search` | 匹配的原文段落、版本、位置和相关度 |
| `doc_list` | 文档 | 是 | `list_docs` | 文档摘要列表 |
| `doc_read` | 文档 | 是 | `read_doc` | 指定版本的正文和依据 |
| `doc_create` | 文档 | 是 | `create_doc` | 文档 ID 和首版 |
| `doc_save` | 文档 | 是 | `save_doc` | 追加版本号 |
| `read_usage` | 用量 | 是 | `read_usage` | 按时间、模型和来源统计调用量及分币种参考费用 |
| `list_transactions` | 用量 | 是 | `list_transactions` | 云端额度变动、变动后余额和下一页游标 |
| `read_account` | 账号 | 是 | `read_account` | 登录阶段、离线状态与错误类别 |
| `read_membership` | 会员 | 是 | `read_membership` | 会员周期、权益凭证期限与缓存状态 |
| `read_balance` | 账号 | 是 | `read_balance` | 可用、冻结和本月已用额度、同步时间与过期标记 |
| `list_plans` | 会员 | 是 | `list_plans` | 公开商品、方案与人民币分价 |
| `list_orders` | 订单 | 是 | `list_orders` | 订单号、金额（人民币分）、支付与到账状态和下一页游标 |
| `list_models` | 模型 | 是 | `list_models` | 对话、图片和视频模型的 ID、参数、能力和可用性 |
| `list_connections` | 模型 | 是 | `list_connections` | 脱敏地址、模型与健康状态 |
| `list_vendors` | 模型 | 是 | `list_vendors` | 厂商、用途、协议与模型 |
| `test_connection` | 模型 | 是 | `test_connection` | 连通性、诊断码、耗时、HTTP 状态或对话模型列表 |
| `create_connection` | 模型 | 是 | `create_connection` | 自带密钥连接 ID 和填写密钥的位置 |
| `update_connection` | 模型 | 是 | `update_connection` | 修改后的非密钥配置或重新授权提示 |
| `remove_connection` | 模型 | 是 | `remove_connection` | 已移除的连接 ID |
| `list_model_prices` | 模型 | 是 | `list_model_prices` | 对话模型价目与缺价状态 |
| `read_model_price` | 模型 | 是 | `read_model_price` | 每百万 token 单价、币种和来源 |
| `save_model_price` | 模型 | 是 | `save_model_price` | 本地覆盖记录和生效单价 |
| `remove_model_price` | 模型 | 是 | `remove_model_price` | 恢复的内置单价或缺价状态 |
| `read_model_source` | 模型 | 是 | `read_model_source` | 指定用途的来源 |
| `select_model_source` | 模型 | 是 | `select_model_source` | 指定用途切换后的来源，不改变生成审批 |
| `generate_image` | 生成 | 是 | `generate_image` | 图片任务 ID |
| `generate_video` | 生成 | 是 | `generate_video` | 视频任务 ID |
| `flow_run` | 流程 | 有重叠 | `run_flow` | 按组或指定成员返回一次运行 ID，兼容已有单节点调用 |
| `run_downstream` | 流程 | 是 | `run_downstream` | 从起点到可选终点汇总审批，返回起点运行 ID |
| `list_tasks` | 任务 | 是 | `list_tasks` | 当前画布或项目的分页任务、流程与节点状态 |
| `list_node_attempts` | 任务 | 是 | `list_node_attempts` | 当前节点的生成尝试、时间、提示词与错误码 |
| `retry_download` | 任务 | 是 | `retry_download` | 沿用任务恢复原产物下载 |
| `retry_save` | 任务 | 是 | `retry_save` | 去重写回原节点版本 |
| `estimate_retry` | 任务 | 是 | `estimate_retry` | 按失败任务原始草稿与来源只读核价 |
| `retry_task` | 任务 | 是 | `retry_task` | 失败任务重新估价审批后返回原任务 ID 和状态版本 |
| `check_task` | 任务 | 是 | `check_task` | 状态、进度、费用、结果 ID 和失败原因，查询工作台任务时核对回执（#816） |
| `cancel_task` | 任务 | 是 | `cancel_task` | 取消结果与已发生费用（#816） |
| `read_cut` | 成片 | 是 | `read_cut` | 当前镜号、选版和剪辑清单或逐镜问题 |
| `check_cut` | 成片 | 是 | `check_cut` | 预检时长、所需字节或错误行，不创建任务 |
| `export_movie` | 成片 | 是 | `export_movie` | 任务 ID 和允许目录下新建的 MP4 相对路径 |
| `export_cut_materials` | 成片 | 是 | `export_cut_materials` | 允许目录下按顺序编号的视频、配乐、字幕、清单与剪映扩展接入提示 |
| `compose_final_cut` | 成片 | 是 | `compose_movie` | 成片任务 ID，选版检查内置 |
| `write_script` | 剧本 | 是 | `write_script` | 新剧本文档、正文与版本 |
| `revise_script` | 剧本 | 是 | `revise_script` | 原剧本的新版本与正文 |
| `set_style` | 风格 | 是 | `set_style` | 风格档案、ID 与修订号 |
| `extract_assets` | 资产 | 是 | `extract_assets` | 带原文依据的角色、场景与道具候选，供用户逐项采纳 |
| `write_storyboard` | 分镜 | 是 | `write_storyboard` | 新分镜文档、正文、版本与镜号 |
| `revise_storyboard` | 分镜 | 是 | `revise_storyboard` | 原分镜的新版本、正文与镜号 |
| `compile_shots` | 画布 | 是 | `compile_shots` | 计划 ID、逐镜报告，插入成功时返回节点映射和跳过项 |
| `watch_video` | 看片 | 是 | `watch_video` | 带时间位置的观察、差异与未知项 |
| `review_shots` | 审阅 | 是 | `review_shots` | 逐镜偏差、依据与修改建议 |
| `prompt_pack_list` | 提示词包 | 是 | `prompt_pack_list` | 包 ID、版本、生效状态和切换版本 |
| `prompt_pack_read` | 提示词包 | 是 | `prompt_pack_read` | 包信息和有序模块 |
| `prompt_pack_preview` | 提示词包 | 是 | `prompt_pack_preview` | 指定链和语言的三段提示词 |
| `prompt_pack_export` | 提示词包 | 是 | `prompt_pack_export` | 可导入的 JSON 字符串 |
| `prompt_pack_create` | 提示词包 | 是 | `prompt_pack_create` | 未激活的空白包与版本 |
| `prompt_pack_copy` | 提示词包 | 是 | `prompt_pack_copy` | 可编辑副本与版本 |
| `prompt_pack_import` | 提示词包 | 是 | `prompt_pack_import` | 未激活的导入包与版本 |
| `prompt_pack_rename` | 提示词包 | 是 | `prompt_pack_rename` | 更新后的包信息与版本 |
| `prompt_pack_delete` | 提示词包 | 是 | `prompt_pack_delete` | 已删除的包 ID |
| `prompt_pack_activate` | 提示词包 | 是 | `prompt_pack_activate` | 后续任务使用的生效包 |
| `prompt_module_add` | 提示词模块 | 是 | `prompt_module_add` | 追加后的模块键列表和包版本 |
| `prompt_module_edit` | 提示词模块 | 是 | `prompt_module_edit` | 修改名称、正文或启用状态后的模块键列表和包版本 |
| `prompt_module_move` | 提示词模块 | 是 | `prompt_module_move` | 移动后的模块顺序和包版本 |
| `prompt_module_delete` | 提示词模块 | 是 | `prompt_module_delete` | 剩余模块键和包版本 |
| `playbook_read` | 工作台 | 否 | `list_methods`、`read_method`、`list_works`、`read_work`、`list_checkpoints` | 方法目录、方法步骤、作品目录、作品状态、检查点历史 |
| `playbook_publish` | 工作台 | 是 | `publish_method` | 方法 ID 和阶段摘要 |
| `playbook_copy` | 工作台 | 是 | `playbook_copy` | 副本 ID |
| `playbook_rename_method` | 工作台 | 是 | `playbook_rename_method` | 新方法 ID |
| `playbook_delete_method` | 工作台 | 是 | `playbook_delete_method` | 确认移除的方法 |
| `playbook_activate` | 工作台 | 是 | `playbook_activate` | 新作默认方法 |
| `playbook_import` | 工作台 | 是 | `playbook_import` | 校验和确认后返回方法 ID |
| `playbook_export` | 工作台 | 是 | `playbook_export` | 可移植 JSON 片段 |
| `playbook_export_work` | 工作台 | 是 | `playbook_export_work` | 作品 TXT 或 Markdown 文件和跳过的稿件 |
| `playbook_create` | 工作台 | 是 | `create_work` | 从已有文档创建的作品 ID、修订和位置 |
| `playbook_create_from_text` | 工作台 | 是 | `create_work_from_text` | 新作品 ID、修订、位置及原文文档 ID 和版本 |
| `playbook_set_creative_notes` | 工作台 | 是 | `playbook_set_creative_notes` | 作品 ID、长期要求的更新结果与新修订 |
| `playbook_rename` | 工作台 | 是 | `rename_work` | 作品 ID、新名称和新修订 |
| `playbook_archive` | 工作台 | 是 | `archive_work` | 作品 ID、已归档状态和新修订 |
| `playbook_unarchive` | 工作台 | 是 | `unarchive_work` | 作品 ID、取消归档后的状态和新修订 |
| `playbook_delete` | 工作台 | 是 | `delete_work` | 作者确认后返回已删除的作品 ID |
| `playbook_episode_count` | 工作台 | 是 | `set_episode_count` | 经用户确认后首次分集或调整总数，返回集数和新修订 |
| `playbook_episode_add` | 工作台 | 是 | `add_episode` | 作品 ID、末尾增集后的集数和新修订 |
| `playbook_episode_rename` | 工作台 | 是 | `rename_episode` | 修改指定集标题后的作品 ID、集数和新修订 |
| `playbook_episode_delete` | 工作台 | 是 | `delete_episode` | 作者确认删集后返回作品 ID、剩余集数和新修订，后续集号前移 |
| `playbook_material_add` | 工作台 | 是 | `playbook_material_add` | 新资料的文档 ID、版本和作品修订 |
| `playbook_material_replace` | 工作台 | 是 | `playbook_material_replace` | 替换正文后的文档 ID 和新版本 |
| `playbook_material_rename` | 工作台 | 是 | `playbook_material_rename` | 改名后的作品修订 |
| `playbook_material_remove` | 工作台 | 是 | `playbook_material_remove` | 移除资料后的作品修订，保留原文档 |
| `playbook_material_select` | 工作台 | 是 | `playbook_material_select` | 指定步骤参考资料后的作品修订 |
| `playbook_character_add` | 工作台 | 是 | `playbook_character_add` | 新增作品人物与修订 |
| `playbook_character_edit` | 工作台 | 是 | `playbook_character_edit` | 修改指定设定或确认差异 |
| `playbook_character_merge` | 工作台 | 是 | `playbook_character_merge` | 合并两个人物和步骤选择 |
| `playbook_character_delete` | 工作台 | 是 | `playbook_character_delete` | 从作品移除人物 |
| `playbook_character_select` | 工作台 | 是 | `playbook_character_select` | 设置本步参考人物 |
| `playbook_character_retry` | 工作台 | 是 | `playbook_character_retry` | 重试采用稿的人物整理 |
| `playbook_handoff` | 工作台 | 是 | `read_handoff` | 采纳版本、人物设定与阻塞路径 |
| `playbook_run` | 工作台 | 否 | `write_script`、`revise_script` | 按当前阶段写作、修改待审稿或从头重写，返回运行 ID |
| `playbook_auto_write` | 工作台 | 否 | `playbook_auto_write` | 按分集阶段与终点集连续推进并自动采纳无诊断候选，返回连写任务 ID 与范围 |
| `playbook_decide` | 工作台 | 否 | `accept_draft`、`reject_draft` | 作者明确指示后采纳、拒绝或从候选历史取回 |
| `playbook_revisions` | 工作台 | 是 | `playbook_revisions` | 稿件版本、作者、时间与逐处修改摘要 |
| `playbook_rewrite_selection` | 工作台 | 是 | `playbook_rewrite_selection` | 作者确认后写回未完成稿或保存文档新版本 |
| `playbook_undo_change` | 工作台 | 是 | `playbook_undo_change` | 撤销指定修改的冲突或确认后的新版本 |
| `playbook_redo_change` | 工作台 | 是 | `playbook_redo_change` | 重做指定修改的冲突或确认后的新版本 |
| `playbook_continue` | 工作台 | 是 | `playbook_continue` | 从旧结果继续，返回新版本和下一位置 |
| `playbook_redo_step` | 工作台 | 是 | `playbook_redo_step` | 回到历史步骤，返回待写位置和新版本 |
| `playbook_amend` | 工作台 | 是 | `confirm_revision` | 将手改版本确认为检查点 |
| `reference_analyze` | 参考片 | 是 | `analyze_reference` | 从附件或节点启动拆解，返回参考片、运行和作业 ID |
| `reference_read` | 参考片 | 是 | `read_reference` | 列出参考片或读取拆解、分镜和复刻选择 |
| `reference_update` | 参考片 | 是 | `set_reference_scope` | 设置复刻范围和人物替换，返回新版本 |

另有 #817 的 `generate_asset_images`，从资产引用直接生成，返回逐项任务、节点与关联图片引用，部分失败只重试失败项。运行前估价、绑定、采样、回执核对、编译预览及候选写入由服务负责。助手可以独立查看已有剪辑清单和检查草稿，提交合成时服务自行完成检查。跨步骤使用稳定 ID，沿用现有会话和项目范围。授权范围以外的任务不可借队列发现或取消。

## 4. 工具清单开销与加载

估算只计模型请求中的名称、说明和输入 JSON Schema，排除工具结果、底座通用工具及历史卡片。按短说明和约 3–6 个参数的紧凑定义取每项 250 token 做规划，区间 150–400，含嵌套节点、剪辑清单的定义可能更大。以下是统一口径的预算，不是分词实测。数量随登记变化，不在文中写合计，估算以约 70 个现有工具、130 个目标工具计。第 5 节按净新增动作估算，#816 的通用任务、#817 的资产动作以及替换旧入口不重复计入。

| 方案 | 估算 | 取舍 |
| --- | --- | --- |
| 全量常驻 | 现有约 17,500，目标约 32,500（19,500–52,000） | 跨域直接调用，前缀长，相近工具多 |
| 按领域自动加载 | 例常驻 6 项加当前领域 12 项约 4,500，跨域再加 10 项约 7,000 | 用用户意图、当前画布、附件与上轮产出选域，误判需补载 |
| 逐工具检索 | 例常驻 6 项加检索命中 4 项约 2,500，另计检索开销 | 节省最多，易漏后续动作，要求模型先查目录会违反原子工具规则 |

建议先比较全量与自动按域。常驻画布目录、打开、读取、任务列表、进度与取消。对“抽角色并画定妆照”同时加载写作、资产与生成，低置信度时扩大领域。固定域内顺序，同一轮只追加，切换时复用稳定前缀。按需加载不能扩大权限。记录每轮实际可见工具以便 Session 重放，并用同一模型的分词器统计序列化请求增量。对抽资产、换第三镜画面、断线、恢复旧版和查余额逐条回放，比较首选正确数 / 总数、漏载率、调用轮次与缓存命中，首选正确率不得下降。

## 5. 建议拆分

每项为独立交付，含工具、同服务对照测试、旧卡片兼容和清单更新。新增 token 是估算，横线代表替换或测量。先由 #806 统一助手。#802 画布编辑、#803 文件互通、#807 电脑操作、#809 参考片、#815 链拆分、#816 进度与取消、#817 资产生成与管理、#818 生成权限沿用原任务。下表只列其余工作。

| 编号 | 人日 | 新增 token | 动作与验收重点 |
| --- | --- | --- | --- |
| C1 | 0.5 | 约 500 | 画布目录与创建，隔离无权访问的画布 |
| C2 | 1 | 约 250 | 切换画布并交接主会话，验证旧会话不被重绑，定位失败可恢复 |
| C3 | 1 | 约 500 | 按来源撤销与重做，验证不同作者交错编辑，禁止冒充客户端或跨来源弹栈 |
| C4 | 1 | 约 250 | 补组成员筛选和下游运行，验证终点、环路与一次审批 |
| C5 | 0.5 | 约 500 | 读取剪辑清单与独立预检，验证错误镜号、时长和空间 |
| C6 | 0.5 | 约 250 | 成片按任务导出，复用 #803 文件范围与不覆盖规则 |
| T1 | 1 | 约 500 | 按项目或画布发现任务和节点尝试，验证手动失败记录、分页和权限 |
| T2 | 0.5 | 约 500 | 分别恢复下载与写回，验证不重复生成、不重复扣费 |
| T3 | 0.5 | 约 250 | 队列与卡片共用重试，未知状态拒绝，确需新生成时沿用 #818 |
| D1 | 1 | 约 750 | 历史、恢复与依据变化，验证并发冲突和原版本保留 |
| A1 | 0.5 | 约 250 | 查保留引用，验证已删引用与作用域隔离 |
| A2 | 1 | 约 750 | 状态增删改，验证重复键、默认状态和引用保护 |
| A3 | 1 | 约 500 | 图片说明与预填节点，验证主图不变、复用已有节点且不收费 |
| K1 | 0.5 | 约 500 | 列库、建库，验证重名和空库 |
| K2 | 0.5 | 约 250 | 导入知识，验证内容限制与来源权限 |
| K3 | 0.5 | 约 750 | 读绑定及分别选择库、预设，验证清除和跨会话隔离 |
| P1 | 0.5 | 约 500 | 预设列表与创建，验证同名处理 |
| P2 | 0.5 | 约 500 | 预设编辑与删除，验证使用中引用 |
| M1 | 0.5 | 约 250 | 统一模型目录，验证图像、视频、对话可用性与参数 |
| M2 | 1 | 约 750 | 连接与厂商发现、连通性测试，验证结果不含凭据和上游正文 |
| M3 | 1 | 约 750 | 非密钥连接增删改，验证云连接只读与换源必须重新授权 |
| M4 | 0.5 | 约 500 | 模型来源查询与切换，验证不会绕过生成审批 |
| M5 | 0.5 | 约 500 | 价目和单价读取，验证缺价、币种与单位 |
| M6 | 0.5 | 约 500 | 本地单价保存和移除，验证不影响云端计费 |
| U1 | 1 | 约 500 | 用量与账变，验证时间范围、分页与金额单位 |
| U2 | 1 | 约 750 | 账号、会员与余额，验证离线、未登录、缓存过期与脱敏 |
| U3 | 0.5 | 约 500 | 方案与订单列表，验证只读和隐藏支付信息 |
| W1 | 1 | — | 拆工作台目录与详情读取，验证分页与历史续读 |
| W2 | 1 | — | 阶段接入 #815 写改工具，核对内置，验证冲突不覆盖 |
| W3 | 0.5 | — | 分开采纳与拒绝，验证作者指令和重复决定 |
| V1 | 0.5 | — | 图片查看独立，视频共用 #815，验证帧顺序与无视觉能力提示 |
| L1 | 0.5 | — | 在 #802 已有基础上分离位移、尺寸与移出组，保留同动作批量 |
| L2 | 1 | — | 比较领域加载与全量加载，记录首选命中率、增量 token 和切换次数 |

## 6. 增量检查

在仓库根目录加载本槽位的工程师环境后运行 `pnpm exec tsx hua/scripts/verify-agent-capabilities.ts`。PR 的 Hua verification scripts 步骤自动运行。界面首次引用一个 Host 方法时，同一 PR 在第 2 节写入现有工具、底座工具或具体例外理由。底座工具按 `packages/*/tool-*/src` 中的工具名核对。补齐缺口时改为已有工具，移除入口时删行。缺工具按方法名与基线取子集，不能用消掉一个缺口换取另一个。工具名变更要同步两张表。

PR 对比合并提交的第一父提交，本地对比与 `origin/main` 的共同祖先。首次引入清单时以当前提交初始化。按字符串字面量、局部别名和有限字符串联合解析方法，无法解析的动态调用会报错。工具识别覆盖带 `hua` 字段的字面量命名定义与工作台的 `instant` 注册。新增注册方式要同时扩展扫描与测试。运行 `pnpm exec tsx hua/scripts/verify-agent-capabilities.test.ts` 可复现漏登、无效例外和缺口回增等检查。

检查按方法去重，不能判断同一方法新增的参数分支、权限范围、例外理由或产出是否等价。审查时核对同服务行为测试，尤其注意 `canvas.edit` 等复合入口和服务内部步骤。
