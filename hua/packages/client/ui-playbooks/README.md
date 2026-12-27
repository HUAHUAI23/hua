# `@hua/ui-playbooks`

文字创作客户端插件（`hua-playbooks` 主面板与侧栏入口）。

作品底栏的「导出作品」支持 TXT 和 Markdown，默认只导出最终正文。选择「含各阶段成果」可带上其他阶段的末步稿件。缺稿、过期或有未采用候选时，先列出位置，再由作者确认是否下载有效稿件。

## 职责

- 通过 `ctx.slots` 注册 `main` 面板（`PLAYBOOKS_PANEL_ID = 'hua-playbooks'`）与 `sidebar.panellist` 入口，打开作品后嵌入画布主会话（`hua.playbooks.conversation`）。
- 在 `conversation.input.dock` 登记写作卡的位置，在 `hua.canvas.actions` 登记画布标题栏的「制作」入口。
- 提供作品列表（书本卡片、末尾的「新建作品」卡片、搜索、分页、失败重试）、方法库浏览、新建作品弹窗和文字创作工作区。
- 方法编辑页按阶段列出参考。「选择前序内容」选中原文、之前各阶段的可用末稿和本阶段的前序步骤。续写或改写时清空选择会保留指定原稿。每步可切换「等我确认」或「自动继续」。
- 编辑内置方法时，细纲和正文中明确指定本阶段的回看引用会保留在输入材料里，回看集数须与本阶段的承接集数一致且大于零。
- 画布列表或方法列表刷新失败时，只要当前画布未变，方法编辑器保留草稿并提供重试。重试不会发布方法。
- 经 `hua/playbooks/navigate` 打开指定视图或作品。没有指定画布时使用画布面板最近显示的那张（`hua/canvas/changed`），可从标题旁的「所属画布」切换。打开作品后才显示会话并绑定该画布的主会话，列表和作品订阅使用对应项目或独立画布作用域。作品首次读取使用回执的阶段、步骤和集号。每次打开方法卡片都按回执 ID 显示详情并预选创建方法，即使列表尚未加载到该页，或用户已手动改选其他方法。
- 复用 `@hua/playbooks` 的 `PlaybooksController`（`@hua/playbooks/remote`）与 `PlaybookScriptSync`，不重复挂载 `canvasRemote` / `documentsRemote` / `layoutRemote`，候选正文与进度依赖 `@hua/ui-reference` 挂载的 `remote.chains`。

## 作品列表与新建

创作中与已归档分开展示。卡片直接展示作品摘要中的标题、原文简介、更新时间和可选集数。鼠标悬停或键盘聚焦后可重命名、归档、取消归档或确认删除。工作区顶栏的「管理分集」支持改标题、增集和确认删集。

新建弹窗填写标题、故事或原文和写作方法。只有方法含分集阶段时才显示集数和工作区的分集选择。不分集的方法沿用服务要求的一条目录记录，忽略原文和草稿中的集数。粘贴的内容与作品通过 `createFromText` 一并提交。新作优先使用从方法库指定的选择，其次用当前项目或独立画布的默认方法。没有默认选择时使用内置的 23 步短剧创作方法。旧作品继续使用创建时的方法。集数取原文写明的最大值，其次取方法首个分集阶段的批次，分集标题一律为「第 N 集」。

弹窗内容按作用域保存，关闭或创建失败后仍在。原样重试沿用请求 ID，修改草稿后换用新 ID。选「已有文档」时记住所选文档，列表刷新换序后不变，文档失效时提示重新选择。提交期间表单不可编辑。

## 方法库

打开卡片查看阶段、步骤指导和模块正文。内置方法与助手共用同一份中英文原文，保留跨集参考，选择「编辑」后保存为「我的版本」并设为默认。修改步骤时保留阶段指导、开场白和成果名称，分集配置随步骤顺序和范围更新。直接用内置方法新建作品不会在目录里多出副本。菜单还可以直接复制、重命名、设置或恢复默认、导出和删除。默认方法需要先取消默认才能从菜单删除。删除方法不影响已有作品。选择 JSON 文件后先检查内容并展示名称、说明和步骤，确认后新增方法。卡片、模块列表和预览与画布提示词共用 ui-kit 组件。

从空白方法开始，选择阶段起点、是否分集和第一步用途。点左侧阶段切换编辑内容，拖动阶段或步骤摘要可调序，也可用上下移按钮。展开步骤可修改指导、参考和确认方式。点模块名称查看正文，可行内切换固定或按需使用。中间稿沿用步骤标题，末步可另填阶段成果名称。方法设置中可改语言、说明和最终交付位置。升级到新版格式时，原交付阶段的末步成为交付稿。

新步骤默认读取原文、前面各阶段的末稿和本阶段前面的步骤。全文步骤不读取逐集稿。向导与步骤详情都能搜索和增删参考。跟随阶段可选同集及后续几集，被跟随阶段可回看跟随方的前几集。改写与续写须选原稿，创建时不可移除该参考。重命名原稿步骤不会断开引用，已经写入指导的旧名称需手动更新。保存前会定位失效的参考。

左栏「模块库」显示模块数量，可增改共享正文和按需启用条件。新模块从步骤中搜索添加，展开步骤点「预览」查看发送内容。添加模块后，最终交付位置须选交付阶段的最后一步。停用保留引用，删除前须从列出的全部步骤移除。预览随草稿更新，写作时才有的材料按名称列出。

## 移植说明

- `reference/mina/apps/web/src/features/screenwriting/components/{WorkflowEditor,StageCreationGuide,StepSequenceEditor,StepCreationDialog,StepContextEditor,StepModuleList}.tsx` 的编排、折叠摘要、分步创建、参考标签和模块选择交互。默认参考按 `reference/mina/packages/contracts/src/modules/screenwriting/step-artifacts.ts` 中的 `scriptTimelineSources` 选取，在创建时保存为显式步骤引用。hua 允许移动末步，由当前末步承担阶段成果。

- `reference/mina/apps/web/src/features/screenwriting/domain/{stage-authoring,step-authoring,module-library}.ts` 的阶段起点、用途指导、原稿引用与模块参与方式。指导使用方法的语言，改写与续写的原稿记入步骤参考。

- `reference/mina/apps/web/src/features/screenwriting/components/PlaybookLibraryPage.tsx` 提供阶段封面、末尾新建卡片、常驻菜单和 JSON 下载交互。

成片编辑参考 mina 的 `production/panels/EditPanel.tsx` 和 `production/editing/EditTimeline.tsx` 中的片段换序、入出点和只读交互。工作台用毫秒输入框与上下移按钮，没有移植源文件。

以下交互细节与纯逻辑参考并适配自 mina，整体结构遵循 hua 的 Host 服务、Cordis 插件与 Session 机制：

- `reference/mina/apps/web/src/features/screenwriting/components/ScriptListPage.tsx`：书本封面几何（`PlaybookBookCover`）、卡片版式、归档切换与悬停操作、搜索空态、新建作品卡片，以及新建弹窗的字段顺序和草稿保留。
- `reference/mina/apps/api/src/modules/screenwriting/method-pack/free-creation.ts`：内置方法的梗概、大纲、细纲、正文阶段划分。指令文字为 hua 重写。
- `reference/mina/apps/web/src/features/screenwriting/components/ScriptMethodPicker.tsx`：方法选择器的防抖搜索、已选项置顶去重与分页加载更多逻辑。
- `reference/mina/apps/web/src/features/screenwriting/components/method-editor-ui.tsx`：方法编辑器保留标题和发布操作，正文独立滚动。
- `reference/mina/apps/web/src/features/screenwriting/components/StepSequenceEditor.tsx`：步骤增删、上下移及首尾禁用。阶段也可拖动标题调序。第一个逐集步骤决定后续批次的起点。删除和调序保留失效引用，发布时聚焦首个问题。通过 Host 发布独立快照，已有作品继续绑定原快照。
- `reference/mina/apps/web/src/features/screenwriting/components/ScriptWorkbenchPage.tsx`：顶栏阶段导航、步骤条、分栏和底部工具条的排列。
- `reference/mina/apps/web/src/features/screenwriting/components/StepRail.tsx`：步骤序号、状态标记，以及切换后把当前步骤滚动到可见处。
- `reference/mina/apps/web/src/features/screenwriting/components/StageActionBar.tsx`：左侧说明、右侧唯一主操作，以及按运行状态划分的操作。
- `reference/mina/apps/web/src/features/screenwriting/components/SessionPanel.tsx`：写作卡的进度和修改意见。
- `reference/mina/apps/web/src/features/screenwriting/components/StageRunNotices.tsx`：把运行提示放在会话与稿件分栏之外。
- `reference/mina/apps/web/src/features/screenwriting/components/DocumentPanel.tsx`：稿件标题栏、放大与收起。
- `reference/mina/apps/web/src/features/series-studio/components/StageSplit.tsx`：可拖动分栏。hua 增加方向键调整。
- `reference/mina/apps/web/src/features/series-studio/components/episode/EpisodePage.tsx` 与 `domain/episode-stage.ts`：分集的资产与分镜视频阶段各对应一个托管分区，进入阶段时找到或创建分区并固定聚焦。hua 的一张画布可容纳多集，因此分区标题带集号，阶段切换放在画布左上角。

## 文字创作工作区

- 顶栏一行放返回、标题、阶段导航、分集选择、「管理分集」和「资料与设定」。阶段有当前、可进入、未解锁、需重做四种状态，数量和名称来自方法。`view.stages` 提供每个阶段的步骤进度和续写位置，界面不自行推算解锁条件。
- 「资料与设定」按作品的分集目录列出各集，可进入已解锁的分集阶段。从所属项目或独立画布读取故事资产，有人物时显示「人物」，有场景或道具时显示「设定集」。
- 第二行是当前阶段的步骤条。点击步骤查看其产出，未解锁的步骤不可点击。
- 主区左侧是画布主会话，右侧是稿件面板。没有稿件时会话占满。面板可拖动或用方向键调整宽度，可放大、收起，Esc 退出放大。会话始终挂载，切换布局不丢失输入。
- 底部任何时候只有一个主操作，由 `progress.ts` 的 `primaryAction` 按作品视图推导。
- 写作、采用和保存失败的原因与处理按钮由 `StageRunNotices.tsx` 显示在主操作上方，不放在会话或稿件面板中。放大、收起稿件或窄窗只显示一栏时都能看到并处理。

写作卡显示在会话输入框上方：说明这一步写什么，显示进度，待审时可填写修改意见，「重写」或「放弃候选稿」。候选稿在稿件面板阅读，面板收起时卡片才显示摘要和打开稿件的入口。确认只在底部工具条。填写的要求只随下一次写作发送。`conversationDock.tsx` 在会话插槽中登记位置，工作区通过 portal 渲染卡片。同一会话在画布中显示时没有写作卡。

点击主操作会先取报价再立即运行，不显示费用，也不需要批准。未设预算时，缺价模型可直接写作，稿件的「依据」页显示输入和输出 token 用量。已设预算而模型缺价时指明模型并提供设置入口，剩余额度不足时说明原因，不启动写作。重写会先放弃待审的候选稿。「放弃候选稿」只释放本次运行，保留已采用的稿件，不重新写。确认后接着写同一阶段的下一步；`view.following` 指出下一步缺前置稿时，确认后转到该前置稿，由作者发起。阶段末步确认后停下，由作者进入下一阶段。采用失败显示在原步骤，采用后的启动失败显示在下一步。助手在会话中开始写另一步时，工作区跟随过去。

只有 PLY 允许采纳且 CHN 返回同一运行的完整、成功、未应用的作品候选时，才能采用。关闭面板只解除订阅，写作继续。结果不明时主操作为「核对结果」，它查询原运行，不再派发。

## 稿件

稿件面板有「正文」「版本」「依据」三个视图，编辑器和版本差异来自 `@hua/ui-documents`。候选稿只读，可与已采用的版本比较。

在正文选中文字，点「讨论选区」或「改写选区」将选区与版本追加到当前会话，补充要求后发送。讨论不写稿。改写需先保存手动编辑，选区须能唯一对应原文。助手展示差异，经确认后追加新版本。点「刷新」或打开「版本」读取助手保存的新稿。

「版本」复用修改记录查看每步的创作历史。已采用的版本标注采用次序及写作结果或手动修改，本地写作结果可展开运行编号。恢复的作品缺少运行编号时仍可查看正文。左侧按时间列出 DOC 保存记录，右侧可看全文、与前一版的差异或与当前稿对比。勾选要处理的修改，预览撤销或重做，逐处决定重叠内容。确认时按预览所用的当前版本保存为新稿。未勾选的修改与不重叠的后续编辑保留，旧版本不变。

正文随输入写入本机草稿，停止输入 4 秒后按所见版本自动保存，短暂停顿内的输入合并为一个版本。Ctrl/Cmd+S 可立即保存。失败时保留正文，可重试。正文和候选稿共用本机字号设置，点击字号数字恢复到 13。稿件在别处改过时不覆盖，由作者在底部提示中选用最新稿或保存自己的内容。保存不等于采用：确认「采用我的修改」时以作品修订号和稿件版本调用 `amend`。恢复旧版会追加一份未采用的稿件并保留旧依据，依据过期时须先在文档中核对。依据按方法顺序标出 Host 返回的最早变化，原文变化排在步骤之前，已删集的依据标为「已删除的分集」，不能跳转。

## 恢复位置

`place.ts` 在 `localStorage` 的 `hua.playbooks.place` 保存打开的作品与位置、稿件面板布局和未保存的正文，切换面板或重启后恢复。作品或画布已不存在时回到列表。这份记录只在本机使用，不进入备份，损坏时从空记录开始。

## 画布制作入口

画布标题栏的「制作」弹窗提供分集资产、分集分镜和成片清单。

选择作品和分集后，「本集资产」「本集分镜视频」以 `canvas.edit` 的 `ensure_section` 找到或创建该集的托管分区，再以 `hua/canvas/navigate` 的 `pinned` 固定在分区内。重复点击打开同一分区，已有标题不改。分区使用作品视图中的永久集键，阶段栏和返回文字创作使用当前显示集号，删集后仍打开原分区。固定期间，本包通过 `hua.canvas.stage` 插槽在画布左上角显示阶段栏，可切换阶段，或返回文字创作中该集的成稿步骤。只有从「制作」打开的分区显示阶段栏。离开画布面板后解除固定。

成片清单载入当前画布的选版。编辑镜头顺序、裁剪、叠化、原声、配乐（输入项目音频媒体 ID）、字幕或画幅后需重新校验。草稿、提交中状态和回执由 `composeSession.ts` 按画布保留到应用关闭：提交期间关闭弹窗或离开画布，重开后不能重复提交，返回后显示原回执。提交成功后清单只读，编辑副本可另建任务。独立画布没有项目，无法提交。成片任务按项目订阅，重连补读并忽略同一任务的旧版本，关闭弹窗仅断开订阅。最近成功的成片通过 MED 原件地址播放，另存时由系统对话框确认。

## 交给助手制作

定稿后，「交给助手制作」调用 PLY 的 `handoff` 核对采纳版本，再把作品名、集号、版本和作品 ID 追加到会话输入框，由作者发送。稿件不是最新时不写入并说明原因。

在有采纳稿的步骤右侧打开「步骤历史」，可查看历次确认的正文。选择「从这里继续」或「重做这一步」后，先核对当前稿件与后续受影响的步骤，再确认。重做不会自动调用模型。未保存的编辑需先保存，作品有活动任务或内容变化时需重新预览。普通稿件「版本」页仍只处理文档修改。
