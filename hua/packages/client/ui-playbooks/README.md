# `@hua/ui-playbooks`

剧本工作台客户端插件（`hua-playbooks` 主面板与侧栏入口）。

## 职责

- 通过 `ctx.slots` 注册 `main` 面板（`PLAYBOOKS_PANEL_ID = 'hua-playbooks'`）与 `sidebar.panellist` 入口，并保留右栏当前画布会话（`hua.playbooks.conversation`）。
- 提供作品列表（书本封面、搜索、分页、空态/失败态与重试）、方法库浏览（摘要列表、快照详情、直接选用创建）、作品创建向导（标题、方法选择器、DOC 原文版本选择与缺原文跳转、分集目录编辑、防重复提交）以及已打开作品的工作台外壳视图。
- 支持与画布面板（`hua-canvas`）往返切换，以及经 `hua/playbooks/navigate` 打开指定视图或作品。
- 复用 `@hua/playbooks` 的 `PlaybooksController`（`@hua/playbooks/remote`）与 `PlaybookScriptSync`，不重复挂载 `canvasRemote` / `documentsRemote` / `layoutRemote`。

## 移植说明

以下交互细节与纯逻辑参考并适配自 mina，整体结构遵循 hua 的 Host 服务、Cordis 插件与 Session 机制：

- `reference/mina/apps/web/src/features/screenwriting/components/ScriptListPage.tsx`：书本封面几何（`PlaybookBookCover`）、搜索空态与新建作品卡片引导。
- `reference/mina/apps/web/src/features/screenwriting/components/ScriptMethodPicker.tsx`：方法选择器的防抖搜索、已选项置顶去重与分页加载更多逻辑。
