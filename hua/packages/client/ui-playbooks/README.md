# `@hua/ui-playbooks`

剧本工作台客户端插件（`hua-playbooks` 主面板与侧栏入口）。

## 职责

- 通过 `ctx.slots` 注册 `main` 面板（`PLAYBOOKS_PANEL_ID = 'hua-playbooks'`）与 `sidebar.panellist` 入口，并保留右栏当前画布会话（`hua.playbooks.conversation`）。
- 提供作品列表（书本封面、搜索、分页、空态/失败态与重试）、方法库浏览（摘要列表、快照详情、直接选用创建）、作品创建向导（标题、方法选择器、DOC 原文版本选择与缺原文跳转、分集目录编辑、防重复提交）以及已打开作品的工作台外壳视图。
- 画布列表或方法列表刷新失败时，只要当前画布未变，方法编辑弹窗保留草稿并提供重试。重试不会发布方法。
- 支持与画布面板（`hua-canvas`）往返切换，以及经 `hua/playbooks/navigate` 打开指定视图或作品。按来源画布保留右栏会话，列表和作品订阅使用对应项目或独立画布作用域。作品首次读取使用回执的阶段、步骤和集号。每次打开方法卡片都按回执 ID 显示详情并预选创建方法，即使列表尚未加载到该页，或用户已手动改选其他方法。
- 复用 `@hua/playbooks` 的 `PlaybooksController`（`@hua/playbooks/remote`）与 `PlaybookScriptSync`，不重复挂载 `canvasRemote` / `documentsRemote` / `layoutRemote`。

## 移植说明

以下交互细节与纯逻辑参考并适配自 mina，整体结构遵循 hua 的 Host 服务、Cordis 插件与 Session 机制：

- `reference/mina/apps/web/src/features/screenwriting/components/ScriptListPage.tsx`：书本封面几何（`PlaybookBookCover`）、搜索空态与新建作品卡片引导。
- `reference/mina/apps/web/src/features/screenwriting/components/ScriptMethodPicker.tsx`：方法选择器的防抖搜索、已选项置顶去重与分页加载更多逻辑。
- `reference/mina/apps/web/src/features/screenwriting/components/method-editor-ui.tsx`：方法编辑弹窗保留标题和发布操作，正文独立滚动。
- `reference/mina/apps/web/src/features/screenwriting/components/StepSequenceEditor.tsx`：步骤增删、上下移及首尾禁用。阶段也可拖动标题调序。第一个逐集步骤决定后续批次的起点。删除和调序保留失效引用，发布时聚焦首个问题。通过 Host 发布独立快照，已有作品继续绑定原快照。
