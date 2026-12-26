# `@hua/ui-playbooks`

文字创作客户端插件（`hua-playbooks` 主面板与侧栏入口）。

## 职责

- 项目画布在作品详情的「成片」区载入当前画布选版。打开作品后固定画布，重连时原画布失效或变更项目需重新选择。编辑镜头顺序、裁剪、叠化、原声、配乐（输入项目音频媒体 ID）、字幕或画幅后需重新校验。同一作品切换分集或步骤时保留草稿和提交回执。提交成功后清单只读，编辑副本可另建任务。独立画布没有项目，无法提交。

- 通过 `ctx.slots` 注册 `main` 面板（`PLAYBOOKS_PANEL_ID = 'hua-playbooks'`）与 `sidebar.panellist` 入口，并保留右栏当前画布会话（`hua.playbooks.conversation`）。
- 提供作品列表（书本卡片、末尾的「新建作品」卡片、搜索、分页、失败重试）、方法库浏览、新建作品弹窗和分集稿件工作台。
- 画布列表或方法列表刷新失败时，只要当前画布未变，方法编辑弹窗保留草稿并提供重试。重试不会发布方法。
- 经 `hua/playbooks/navigate` 打开指定视图或作品。没有指定画布时使用画布面板最近显示的那张（`hua/canvas/changed`），可从标题旁的「所属画布」切换。打开作品后才显示右栏会话并绑定该画布的主会话，列表和作品订阅使用对应项目或独立画布作用域。作品首次读取使用回执的阶段、步骤和集号。每次打开方法卡片都按回执 ID 显示详情并预选创建方法，即使列表尚未加载到该页，或用户已手动改选其他方法。
- 复用 `@hua/playbooks` 的 `PlaybooksController`（`@hua/playbooks/remote`）与 `PlaybookScriptSync`，不重复挂载 `canvasRemote` / `documentsRemote` / `layoutRemote`，候选正文与进度依赖 `@hua/ui-reference` 挂载的 `remote.chains`。

## 作品列表与新建

创作中与已归档分开展示。卡片直接展示作品摘要中的标题、原文简介、更新时间和可选集数。鼠标悬停或键盘聚焦后可重命名、归档、取消归档或确认删除。工作台内的「管理分集」支持改标题、增集和确认删集。

新建弹窗填写标题、故事或原文和写作方法。只有方法含分集阶段时才显示集数和详情页的分集选择。不分集的方法沿用服务要求的一条目录记录，忽略原文和草稿中的集数。粘贴的内容与作品通过 `createFromText` 一并提交。新作优先使用从方法库指定的选择，其次用当前项目或独立画布的默认方法。没有默认选择时使用内置方法。集数取原文写明的最大值，其次取方法首个分集阶段的批次，分集标题一律为「第 N 集」。

弹窗内容按作用域保存，关闭或创建失败后仍在。原样重试沿用请求 ID，修改草稿后换用新 ID。选「已有文档」时记住所选文档，列表刷新换序后不变，文档失效时提示重新选择。提交期间表单不可编辑。

## 方法库

打开卡片查看阶段、步骤指导和模块正文。内置方法与助手共用同一份中英文原文，保留跨集参考，选择「复制后修改」后保存为「我的版本」并设为默认。修改步骤时保留阶段指导、开场白和成果名称，分集配置随步骤顺序和范围更新。直接用内置方法新建作品不会在目录里多出副本。菜单还可以直接复制、重命名、设置或恢复默认、导出和删除。默认方法需要先取消默认才能从菜单删除。删除方法不影响已有作品。选择 JSON 文件后先检查内容并展示名称、说明和步骤，确认后新增方法。卡片、模块列表和预览与画布提示词共用 ui-kit 组件。

## 移植说明

- `reference/mina/apps/web/src/features/screenwriting/components/PlaybookLibraryPage.tsx` 提供阶段封面、末尾新建卡片、常驻菜单和 JSON 下载交互。

成片编辑参考 mina 的 `production/panels/EditPanel.tsx` 和 `production/editing/EditTimeline.tsx` 中的片段换序、入出点和只读交互。工作台用毫秒输入框与上下移按钮，没有移植源文件。

以下交互细节与纯逻辑参考并适配自 mina，整体结构遵循 hua 的 Host 服务、Cordis 插件与 Session 机制：

- `reference/mina/apps/web/src/features/screenwriting/components/ScriptListPage.tsx`：书本封面几何（`PlaybookBookCover`）、卡片版式、归档切换与悬停操作、搜索空态、新建作品卡片，以及新建弹窗的字段顺序和草稿保留。
- `reference/mina/apps/api/src/modules/screenwriting/method-pack/free-creation.ts`：内置方法的梗概、大纲、细纲、正文阶段划分。指令文字为 hua 重写。
- `reference/mina/apps/web/src/features/screenwriting/components/ScriptMethodPicker.tsx`：方法选择器的防抖搜索、已选项置顶去重与分页加载更多逻辑。
- `reference/mina/apps/web/src/features/screenwriting/components/method-editor-ui.tsx`：方法编辑弹窗保留标题和发布操作，正文独立滚动。
- `reference/mina/apps/web/src/features/screenwriting/components/StepSequenceEditor.tsx`：步骤增删、上下移及首尾禁用。阶段也可拖动标题调序。第一个逐集步骤决定后续批次的起点。删除和调序保留失效引用，发布时聚焦首个问题。通过 Host 发布独立快照，已有作品继续绑定原快照。
- `reference/mina/apps/web/src/features/screenwriting/components/StepRail.tsx`：当前步骤标记与抽屉展开时滚动定位。
- `reference/mina/apps/web/src/features/series-studio/components/episode/EpisodePage.tsx` 与 `domain/episode-stage.ts`：分集的资产与分镜视频阶段各对应一个托管分区，进入阶段时找到或创建分区并固定聚焦。hua 的一张画布可容纳多集，因此分区标题带集号，阶段切换放在画布左上角。
- `reference/mina/apps/web/src/features/screenwriting/components/ScriptHistoryReader.tsx`：切换版本时重置正文滚动位置、保留换行、读取失败时重试。

## 分集阶段

定位到某一集时，作品详情顶栏提供「本集资产」和「本集分镜视频」。点击后以 `canvas.edit` 的 `ensure_section` 找到或创建该集的托管分区，再以 `hua/canvas/navigate` 的 `pinned` 打开画布并固定在分区内。分区使用作品视图中的永久集键，阶段栏和返回工作台使用当前显示集号。删集后仍打开原分区，已有标题不改。已删集的依据标为「已删除的分集」，不能跳转。

固定期间，本包通过 `hua.canvas.stage` 插槽在画布左上角显示阶段栏，可切换阶段，或返回文字创作中原来的阶段、步骤和集号。只有从工作台打开的分区显示阶段栏。离开画布面板后解除固定。

## 分集与版本

按阶段、集号和步骤定位。依据栏按方法顺序标出 Host 返回的最早变化，原文变化排在步骤之前。窄窗通过「阶段与步骤」「依据与审阅」展开侧栏，跳转后焦点回到稿件标题。

「在文档中编辑」通过 `hua/documents/navigate` 打开指定 DOC，保存、未保存切换和冲突处理由文档面板负责。工作台可将任一历史版本与当前稿并排对读。恢复按当前版本号调用 `restoreVersion`，保留旧依据并追加未确认稿。工作台分列采纳稿和未确认稿的依据，将 DOC 的当前稿变化纳入最早失效点排序，依据过期时须先在文档中核对并同步。确认采纳时才以作品修订号和所见稿件版本调用 `amend`。

成片页按项目订阅最近任务，重连补读并忽略同一任务的旧版本。关闭工作台仅断开订阅。失败可编辑清单副本重试，最近成功的成片通过 MED 原件地址播放，另存时由系统对话框确认。

当前步骤待审时，展开「查看候选差异」会按画布会话读取本次链结果，并与已采纳的文档版本比较。对比省略两端相同的整行，显示中间变化范围、依据版本与费用。首次候选显示全文。此面板只读，不调用链应用或工作台采纳接口。

## 写作与交接

工作台在画布主会话就绪后自动列出实际输入的位置与版本、语言、写入目标和采纳方式。点击「开始写作」时重新读取，任一项变化时只更新说明，供用户查看。切换步骤、修订变化或收到文档更新后自动刷新输入。未设预算时，缺价模型可直接写作，结果显示输入和输出 token 用量。已设预算时可填写价格后重新读取。剩余额度不足时说明本次未启动，提示调整预算后重试。

工作台通过画布主会话读取已挂载的 CHN 订阅。只有 PLY 允许采纳且 CHN 返回同一运行的完整、成功、未应用的作品候选时，才能采纳。后台写作失败或中断时，即使 PLY 先清空活动运行，当前步骤仍按原链 ID 显示错误码和已用费用。关闭面板只解除订阅。重开后「核对结果」查询原运行，不再派发。「交给导演」调用 PLY 的 handoff，显示核对后的文档 ID 与采纳版本，过期时禁用。

沿用 mina 的 `ScriptCheckpointPanel.tsx` 版本对读和 `StageActionBar.tsx` 按运行状态显示操作、忙时禁用的交互，数据来自 hua 的 PLY、CHN 和 DOC。
