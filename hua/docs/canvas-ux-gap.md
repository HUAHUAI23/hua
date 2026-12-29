# 画布交互与 mina 的差距（2026-12-19 初稿，2026-12-29 REL-2 逐项实测复核）

产品负责人试用 Mac 包后指出：hua 的画布交互和 mina 差距很大，缺少双击新建、手动新建视频节点等。本文件最初是 B0 对照代码整理的差距清单，作为 UX-CNV、UX-ALN 系列任务的依据；2026-12-29 在界面整体升级后由 [REL-2 #1149](https://github.com/HUAHUAI23/hua/issues/1149) 对照只读离线 `reference/mina` 与当前主干逐项实测复核并更新状态。mina 路径前缀为 `reference/mina/apps/web/src/features/workflow-canvas/`（下文写作 `WC/`），hua 路径前缀为 `hua/packages/client/`。并排对比截图见 [`hua/e2e/rel-2/README.md`](../e2e/rel-2/README.md)。

**原则**：画布交互操作方式、步骤数与信息完整度对齐 mina（00 §1：把 mina 的核心能力做成插件，界面给人用），视觉色板与布局遵循 [`hua/docs/design/ui-refresh.md`](design/ui-refresh.md)（左对话、右画布，暖灰中性色板，不照搬 mina 配色）。Agent 能创建的节点，人也必须能在画布上手动创建。

## 第一轮：基础交互入口（UX-CNV，2026-12-19）

| 交互 | mina | 2026-12-19 hua 基线 | 优先级 | 任务 | 2026-12-29 主干实测复核状态（REL-2） |
|---|---|---|---|---|---|
| 右键或「新建节点」按钮打开新建菜单 | `WC/components/CanvasAddMenu.tsx` 提供 6 种：生图、生视频、本地上传、文本、节点组、流程组 | 部分：`ui-canvas/src/client/surface.tsx` 只有「生图」 | P0 | UX-CNV-1 #540 | **已对齐且更完整**：右键空白、双击空白与视口条 `+` 打开同一新建菜单，提供 7 类（生图、生视频、本地上传、音频、文本、节点组、流程组），菜单自动避让视口边缘（[`compare-01`](../e2e/rel-2/compare-01-add-menu.png)） |
| 双击空白处新建 | `WC/components/WorkflowCanvas.tsx` `handleCanvasDoubleClick` | 无 | P0 | UX-CNV-1 #540 | **已对齐**：双击空白处在落点打开新建菜单并转换画布坐标，快捷键弹窗已在 REL-2 同步注明「双击或右键空白处」（[`compare-01`](../e2e/rel-2/compare-01-add-menu.png)、[`compare-12`](../e2e/rel-2/compare-12-shortcuts-minimap.png)） |
| 从连接点拖到空白处新建下游节点 | `WC/react-flow/use-canvas-add-menu-controller.ts` `handleConnectEnd` | 无（没有 `onConnectEnd`） | P0 | [UX-CNV-2 #541](https://github.com/HUAHUAI23/hua/issues/541) | **已对齐**：从输出点拖到空白处按源媒体类型过滤下游生成节点，保留虚线预览，新建节点与连线在同一步提交并可一次撤销（[`compare-02`](../e2e/rel-2/compare-02-connect-drop.png)） |
| 手动新建生视频节点 | 新建菜单项 `video_generation` | 部分：`video-node.tsx` 能显示和运行，但只能由 Agent 创建 | P0 | UX-CNV-1 #540 | **已对齐**：新建菜单与拖线菜单均可手动新建 `video_generation`，支持首尾帧/参考切换与估价运行（[`compare-04`](../e2e/rel-2/compare-04-video-composer-params.png)） |
| 粘贴或拖入文件新建素材节点 | `WC/react-flow/use-canvas-media-import.ts` | 部分：只能在预览面板选图片 | P0 | [UX-CNV-4 #543](https://github.com/HUAHUAI23/hua/issues/543) | **已对齐**：支持拖放与 `Ctrl/⌘+V` 粘贴图片、视频、音频流式写入 `media-store` 并创建可单独撤销的 `local_upload` 节点，批量网格排布 |
| Delete 删除节点、全选 | `WorkflowCanvas.tsx` 中的删除键与 Cmd+A | 无：`deleteKeyCode={null}`，没有删除节点的 op | P0 | [UX-CNV-3 #542](https://github.com/HUAHUAI23/hua/issues/542) | **已对齐**：画布聚焦时 `Delete`/`Backspace` 批量删除选中节点与连线（带 5 秒撤销提示），`Ctrl/⌘+A` 全选可见节点；REL-2 修复了按 `Esc` 关闭节点菜单后焦点落到 `body` 导致紧接着按 `Ctrl/⌘+A` 不响应的问题 |
| 编辑页布局 | 对话是浮层（`AgentChatOverlay.tsx`），画布默认占满宽度 | 有问题：对话在右侧，最多占 53% 宽度。**产品负责人 12-19 决定改为左对话、右画布（类似 Codex），不沿用 mina 的浮层** | P0 | [UX-CNV-5 #545](https://github.com/HUAHUAI23/hua/issues/545) | **已按产品决策落地**：固定为左对话、右画布（可点顶栏「放大画布」收起左栏全宽编辑），选中节点时左栏输入框自动展示 `正在说：<节点>`，遵循 `ui-refresh.md`（[`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png)） |
| 撤销与重做覆盖增、删、移动 | `use-workflow-undo-shortcuts.ts` | 部分：撤销可能只覆盖新增生图 | P1 | [UX-CNV-3 #542](https://github.com/HUAHUAI23/hua/issues/542) | **已对齐且更细**：按连接 `origin` 隔离用户与助手撤销栈，覆盖新增、删除、移动、对齐、成组/解组、连线、表单参数及 REL-2 新增的文本节点内联编辑 |
| 文本节点、空组新建 | `TextNode.tsx`；新建菜单中的组 | 无或部分 | P1 | UX-CNV-1 #540 | **部分对齐（REL-2 修复文本编辑，空组单开 #1163）**：文本节点已在 REL-2 补齐画布内直接输入编辑与撤销（[`compare-09`](../e2e/rel-2/compare-09-text-and-upload.png)）；新建分组目前自动附带默认图片子节点、移出最后成员时组自动解散，空组独立存在已单开 [#1163](https://github.com/HUAHUAI23/hua/issues/1163) |
| 小地图、键盘缩放、缩放输入框、空格平移、拖拽框选、快捷键说明 | `CanvasViewportControls.tsx`、`KeyboardGuideDialog.tsx` | 部分：只有 −、%、+、适应窗口 | P1 | [UX-CNV-6 #544](https://github.com/HUAHUAI23/hua/issues/544) | **已对齐（REL-2 补齐快捷键条目）**：小地图、10–300% 精确输入与预设、空格拖拽平移、`Shift+F` 适应视图、左键拖拽框选均已就绪；REL-2 在快捷键弹窗中补齐了全选、复制、粘贴、`Esc` 取消选择与双击新建（[`compare-12`](../e2e/rel-2/compare-12-shortcuts-minimap.png)） |
| 节点工具条（运行、复制、删除、下载、移出组），节点复制与粘贴，手动新建音频节点 | `StructuralNodeToolbarButton.tsx` 等 | 部分或无 | P1/P2 | [UX-CNV-7 #546](https://github.com/HUAHUAI23/hua/issues/546) | **已对齐且优于 mina**：工具条提供任务历史、全屏、保存故事资产、下载原件、替换素材、移出组；右键菜单与快捷键支持 `Ctrl/⌘+C`、`Ctrl/⌘+V`、`Ctrl/⌘+D` 节点复制粘贴；新建菜单可直接导入音频文件（[`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png)、[`compare-06`](../e2e/rel-2/compare-06-context-menu.png)） |
| 已具备基线能力 | 连线与槽位校验、多选、节点运行与组运行、参数面板、版本画廊、对话面板收起与全屏画布 | 有 | — | — | **实测正常**：在当前主干全部回归通过 |

### 初稿三项「未逐一核实项」实测结论（REL-2 核实）

1. **hua 中文本节点是否另有创建入口与编辑能力**：hua 通过双击空白、右键空白和视口条 `+` 菜单统一创建 `text` 节点，且支持拖出 `reference` 引用连线到生成节点（优于 mina 的无连接点纯备注）；但主干 `TextNodeCard` 原为只读文本，**已在 REL-2 补齐画布卡片内 `<textarea>` 直接编辑与单步撤销**。
2. **节点下载按钮是否存在**：mina 悬浮工具条**没有**单节点下载按钮；hua 在生成节点（有输出时）与本地上传节点的顶部悬浮工具条均提供**原件下载按钮**（向下箭头图标）。
3. **mina 的节点复制与粘贴是否存在**：核实 `WC/` 代码与实测确认 mina **没有**画布节点复制/粘贴（仅支持粘贴外部文件）；hua **已实现完整的节点与分组层级复制（`Ctrl/⌘+C`）、粘贴（`Ctrl/⌘+V`）与创建副本（`Ctrl/⌘+D`）**，并在系统剪贴板随后复制了外部文件时自动让位给文件粘贴导入。

## 第二轮：视觉与表单全面对齐（UX-ALN，2026-12-20）

| 范围 | mina 依据 | 任务 | 依赖 | 2026-12-29 主干实测复核状态（REL-2） |
|---|---|---|---|---|
| 画布整体样式：背景、连线、选中、视口控件、保存状态 | `styles/*.css`、`components/edges/`、`CanvasViewportControls.tsx`、`SaveStatusPill.tsx` | [UX-ALN-1 #580](https://github.com/HUAHUAI23/hua/issues/580) | — | **已对齐（视觉遵循 `ui-refresh.md`）**：暖灰画布底色、贝塞尔连线悬停剪刀断开、选中描边、右上同步状态、右下视口控件条一致；**REL-2 额外移除了右下角泄漏的 `React Flow` 水印链接**（[`compare-01`](../e2e/rel-2/compare-01-add-menu.png)、[`compare-13`](../e2e/rel-2/compare-13-dark.png)） |
| 节点样式：生图、生视频、文本、上传、文档、组、连接点 | `components/nodes/` | [UX-ALN-2 #581](https://github.com/HUAHUAI23/hua/issues/581) | #580 | **已对齐**：各节点按画幅/原图比例渲染，左右单输入/单输出连接点在未连接或悬停/拖线时显隐，多结果节点下方展示版本缩略图条（[`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png)） |
| 节点操作：工具条、右键菜单、历史版本、运行控制、全屏查看 | `StructuralNodeToolbarButton.tsx`、`panels/`、`assets/NodeAssetContextMenu` | [UX-ALN-3 #582](https://github.com/HUAHUAI23/hua/issues/582) | #581 | **已对齐（REL-2 修复 3 处细节）**：① 修复上传节点单击图片即弹出全屏导致无法单击选中/拖动节点的问题，统一为**单击选中、双击全屏**（生图节点同样支持双击全屏，空上传卡支持单击选文件）；② 修复模态查看器打开时画布抢占 `Esc` 键的问题；③ 修复任务历史抽屉底部遮挡右下角视口控件的问题（[`compare-05`](../e2e/rel-2/compare-05-history-versions.png)、[`compare-09`](../e2e/rel-2/compare-09-text-and-upload.png)、[`compare-10`](../e2e/rel-2/compare-10-viewer-image.png)） |
| 快捷键与快捷键说明 | `KeyboardGuideDialog.tsx` | [UX-ALN-4 #583](https://github.com/HUAHUAI23/hua/issues/583) | — | **已在 REL-2 补齐**：快捷键均生效，REL-2 在快捷键说明弹窗补齐了 `Ctrl/⌘+A`、`Ctrl/⌘+C`、`Ctrl/⌘+V`、`Esc` 与双击空白添加节点（[`compare-12`](../e2e/rel-2/compare-12-shortcuts-minimap.png)） |
| 节点表单：停靠面板加提示词编辑器 | `components/dock/CanvasDock.tsx`、`composer/` | [UX-ALN-5a #584](https://github.com/HUAHUAI23/hua/issues/584) | #581 | **已在 REL-2 补齐提示词快捷操作**：停靠面板支持输入提示词、手写 `@资产名` 自动编码稳定键、外部并发修改冲突提示与素材槽增删排序；**REL-2 在提示词标题栏补齐了「插入资产」下拉菜单与「展开编辑提示词」大弹窗**（[`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png)） |
| 节点表单：模型参数字段 | `forms/registry/`、`forms/field-groups/` | [UX-ALN-5b #585](https://github.com/HUAHUAI23/hua/issues/585) | #584 | **已对齐且更完整**：按 `ModelParamsUi` 动态渲染画幅、分辨率、时长、数量与高级参数弹层，跨模型切换自动保留兼容参数并校验 Seedance / Veo 专属素材约束，且新增实时额度询价与来源切换（[`compare-04`](../e2e/rel-2/compare-04-video-composer-params.png)） |

## 第三轮：界面升级后 16 项重点逐项复核（REL-2，2026-12-29）

本轮在完整桌面窗口（1440 × 900，亮色 + 暗色）下对 Issue #1149 指定的 16 类操作逐一与离线 `mina` 并排实测：

| 复核项 | mina 操作与表现 | hua 实测表现 | 结论与处理方式 | 并排截图 |
|---|---|---|---|---|
| 1. 节点选中与工具条 | 单击选中节点，上方悬浮工具条展示历史、全屏、资产操作、移出组；选中单节点时底部弹出 `CanvasDock` | 单击节点（含生成图与上传图/视频）选中并展示顶部工具条（空间不足自动翻到下方），额外提供**下载原件**与上传节点**替换素材**；左栏对话同步显示 `正在说：<节点>` | **REL-2 已修复**上传节点单击误触全屏问题，现与 mina 一致单击选中 | [`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png) |
| 2. 连接点 | 节点左右单输入/单输出圆点，已连接时默认收起、悬停或拖线时显示；文本节点无连接点 | 节点左右最多各一连接点，已连接圆点自动隐藏、悬停/拖线出现；悬停或选中连线出现剪刀按钮一键断开；文本与文档节点额外支持连出 `reference` 边供生成节点引用 | **已对齐且更完整** | [`compare-02`](../e2e/rel-2/compare-02-connect-drop.png)、[`compare-07`](../e2e/rel-2/compare-07-box-select-multi.png) |
| 3. 拖线新建 | 从输出连接点拖到空白处弹出可承接该输出的下游节点菜单，带虚线连接预览 | 从输出点拖到空白处按默认模型能力过滤可选下游生成节点，自动推导首尾帧/接续/参考槽位，节点与连线一次撤销 | **已对齐** | [`compare-02`](../e2e/rel-2/compare-02-connect-drop.png) |
| 4. 双击操作 | 双击空白处打开新建菜单；双击文本节点聚焦编辑；双击图片/上传节点可放大查看 | 双击空白处打开新建菜单；**REL-2 新增**双击生成图片、上传图片或上传视频直接打开全屏 `MediaViewer`，空上传节点单击打开文件选择器 | **REL-2 已补齐**媒体双击全屏与空上传卡点击选文件 | [`compare-01`](../e2e/rel-2/compare-01-add-menu.png)、[`compare-09`](../e2e/rel-2/compare-09-text-and-upload.png)、[`compare-10`](../e2e/rel-2/compare-10-viewer-image.png) |
| 5. 右键菜单 | 空白处右键打开新建菜单；节点右键提供标题展示与「保存到全局资产库」 | 空白处右键打开新建菜单；节点右键提供「保存到故事资产 / 绑定角色声音 / 视频绑定资产、成流程组、成视觉组、重命名分组、解组、移出组、`@ 交给助手`、复制、创建副本、删除」 | **已对齐且更丰富**；**REL-2 已修复** `Esc` 关闭右键菜单后画布失焦问题 | [`compare-06`](../e2e/rel-2/compare-06-context-menu.png) |
| 6. 框选与多选 | 空白处左键拖框选中相交节点，`Ctrl/⌘/Shift` 追加选择，底部展示多选批量操作栏 | 普通视图与百节点低缩放概览均支持左键拖框与 `Ctrl/⌘/Shift` 追加选择，底部展示多选批量栏（运行、成流程组、成视觉组、移出组、对齐、删除、交给助手） | **已对齐**（多选「加入已有分组」见 #1163） | [`compare-07`](../e2e/rel-2/compare-07-box-select-multi.png) |
| 7. 复制粘贴 | 仅支持粘贴本地图片/视频文件，无画布节点复制粘贴 | 同时支持 `Ctrl/⌘+C` / `Ctrl/⌘+V` 复制粘贴节点（含分组层级）、`Ctrl/⌘+D` 创建副本，以及外部文件粘贴导入（按最近一次剪贴板标记自动判别） | **优于 mina** | [`compare-06`](../e2e/rel-2/compare-06-context-menu.png)、[`compare-12`](../e2e/rel-2/compare-12-shortcuts-minimap.png) |
| 8. 对齐 | 无内置多选对齐按钮 | 原主干多选批量栏无对齐入口（仅 Agent 有 `canvas_move_nodes`）；**REL-2 已在多选批量栏新增「对齐所选节点」菜单**（左/水平居中/右、顶/垂直居中/底、横向/纵向均匀排开，分组连带子孙节点刚体平移，一次 `Ctrl/⌘+Z` 撤销） | **REL-2 已补齐** | [`compare-07`](../e2e/rel-2/compare-07-box-select-multi.png) |
| 9. 分组 | 支持框选成组、解组、切换运行方式、运行整组、折叠，以及新建独立空组、手动拉伸组框、拖入已有分组、多选「加入分组」 | 支持框选成流程组/视觉组、解组、重命名、折叠/展开、运行本组、适应内容、切换运行方式；但暂不支持独立空组、外部节点拖入既有分组与多选「加入分组」 | 基础操作一致；跨包分组模型增强已单开「走查发现」[#1163](https://github.com/HUAHUAI23/hua/issues/1163) | [`compare-07`](../e2e/rel-2/compare-07-box-select-multi.png)、[`compare-08`](../e2e/rel-2/compare-08-group-toolbar.png) |
| 10. 快捷键 | 平移、缩放、`Shift+F` 适应窗口、`Backspace/Delete` 删除、`Ctrl/⌘+Z` / `Shift+Z` 撤销重做、`?` 快捷键弹窗 | 除覆盖 mina 全部快捷键外，额外支持 `Ctrl/⌘+A` 全选、`Ctrl/⌘+C/V` 节点复制粘贴、`Ctrl/⌘+D` 创建副本、`Esc` 关闭弹窗/面板/取消选择、`Ctrl/⌘+Enter` 提交生成 | **REL-2 已补齐**快捷键弹窗说明，并修复模态弹窗打开时画布抢占快捷键的问题 | [`compare-12`](../e2e/rel-2/compare-12-shortcuts-minimap.png) |
| 11. 提示词输入和引用 | 停靠面板输入提示词，输入 `@` 过滤资产引用，右下角提供「展开提示词编辑器」弹窗与 AI 改写小浮层；文本节点可直接在卡片内输入备注 | 停靠面板支持输入提示词与 `@资产名` 自动转稳定键；**REL-2 新增**提示词标题栏「插入资产」下拉菜单、「展开编辑提示词」大弹窗（含快捷 `@资产` 标签）及**文本节点画布卡片内直接编辑**。主输入框、弹窗和文本节点显示外部新版本，选择前输入和插入资产只改本地草稿。AI 协同统一走左侧对话栏（遵循 `ui-refresh.md` 单一助手入口，不另设局部 AI 浮层） | **REL-2 已补齐**插入资产菜单、展开编辑器与文本节点内联编辑 | [`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png)、[`compare-09`](../e2e/rel-2/compare-09-text-and-upload.png) |
| 12. 模型与参数选择 | 底部模型选择器、画幅/分辨率/数量/时长基础项与高级参数弹层，首尾帧与参考素材模式切换 | 按输入槽动态过滤兼容模型，完整展示基础参数与高级参数弹层、首尾帧互换与图片用途改写菜单，切换模型自动调用 `reconcileModelParams` 保留兼容项，并显示实时报价与计费来源 | **REL-2 已修复**基础参数横向截断，模型、参数和报价按可用宽度换行。见[英文小窗实测](../e2e/rel-2/README.md#小窗口复核) | [`compare-03`](../e2e/rel-2/compare-03-node-selected-toolbar.png)、[`compare-04`](../e2e/rel-2/compare-04-video-composer-params.png) |
| 13. 版本切换 | 节点下方缩略图切换输出版本，右侧「任务历史」抽屉查看历次任务并可切换回跟随最新 | 节点下方缩略图条切换可见版本（保留正在编辑的提示词草稿），「任务历史」抽屉切换历史版本同步恢复对应提示词并支持「使用最新结果」解除固定；下游节点自动提示「素材已更新」 | **REL-2 已修复**抽屉遮挡视口控件与中文界面显示英文时间。截屏前确认两张预览均已解码 | [`compare-05`](../e2e/rel-2/compare-05-history-versions.png) |
| 14. 运行与取消 | 支持单节点运行、整组运行与自此向下重跑；**运行中无取消按钮** | 支持单节点生成、重跑下游（含裁剪后计划预检与合计询价）、多选批量运行、整组运行；生成面板、视频卡片与流程组标题栏均提供**取消运行**按钮，且崩溃恢复后对结果未知任务阻止盲目重跑以免重复扣费 | **优于 mina** | [`compare-04`](../e2e/rel-2/compare-04-video-composer-params.png)、[`compare-08`](../e2e/rel-2/compare-08-group-toolbar.png) |
| 15. 图片工具（裁切、标注、拼图） | 实测 `WC/` 与全屏查看器均**无**裁切、标注、拼图工具 | 当前主干画布与 `MediaViewer` 同样**无**裁切、标注、拼图工具（需导出外部处理再重传） | 涉及非破坏性派生媒体、查看器与 Agent 对等工具，已单开「走查发现」[#1162](https://github.com/HUAHUAI23/hua/issues/1162) | [`compare-09`](../e2e/rel-2/compare-09-text-and-upload.png)、[`compare-10`](../e2e/rel-2/compare-10-viewer-image.png) |
| 16. 视频查看 | 点击视频节点中央播放键在卡片内挂载小窗 `<video controls>` 播放，点击顶部工具条「全屏」打开全屏播放器 | 点击视频节点中央播放键、双击上传视频或点击顶部工具条「全屏」均打开 `MediaViewer` 弹窗播放器（支持 HTTP Range 流式播放、进度条拖拽、时长展示、静音与音量滑杆、`Esc` 关闭） | **有意交互取舍**：统一在弹窗播放器观看，避免画布缩小后卡片内原生控件过小难点按 | [`compare-11`](../e2e/rel-2/compare-11-viewer-video.png) |

### REL-2 本次直接修复项汇总

1. **文本节点画布内直接编辑**：扩展 `UpdateCanvasNodeRequest` / `toNodePatch` / `updateNode` 支持 `text` 节点，`TextNodeCard` 在可编辑画布内渲染 `nodrag nopan nowheel` `<textarea>`，接入 `pendingEdits` 与按连接 `origin` 撤销/重做。
2. **上传节点与生成图片节点的单击/双击手势统一**：已有媒体的 `UploadCard` 单击不再抢跳全屏查看器（恢复单击选中与直接拖拽节点），改为双击图片/视频打开全屏 `MediaViewer`；`ImageCard` 同步支持双击图片打开全屏 `MediaViewer`；空 `UploadCard` 支持单击直接调起文件选择。
3. **提示词「插入资产」与「展开编辑」**：`GenerationComposer` 通过 `PromptAssetsContext` 注入当前工作区故事资产列表，在提示词标题栏提供「插入资产」菜单（在光标处或末尾插入 `@资产名` 并自动编码稳定引用键）与「展开编辑提示词」大弹窗。
4. **多选节点对齐与均匀分布**：新增纯函数模块 `node-alignment.ts` 并在多选批量操作栏接入「对齐所选节点」菜单（左对齐、水平居中、右对齐、顶对齐、垂直居中、底对齐、横向均匀排开、纵向均匀排开），通过既有 `canvas.edit({ op: 'move', positions })` 批量提交，分组移动时子孙成员同步平移，单步可撤销。
5. **快捷键弹窗补齐与焦点隔离修复**：`ViewportControls` 快捷键弹窗补齐 `Ctrl/⌘+A`、`Ctrl/⌘+C`、`Ctrl/⌘+V`、`Esc` 与「双击或右键空白处」；修复 `Esc` 关闭右键/新建菜单后未归还画布焦点的问题；修复全屏 `MediaViewer` 或 `<dialog open>` 等模态层打开时背景画布抢占 `Esc` 及编辑快捷键的问题。
6. **任务历史抽屉避让与水印清理**：收紧 `NodeHistoryRail` 最大高度以避让右下角 `ViewportControls`；为 `<ReactFlow>` 启用 `proOptions={{ hideAttribution: true }}` 移除右下角 `React Flow` 外链水印。按界面语言格式化任务时间。
7. **窄窗布局**：停靠面板按整个参数控件换行，侧栏英文入口用 `Automations`，管理页标题仍为 `Automation tasks`。
8. **外部编辑冲突**：展开弹窗和文本节点保留草稿，用户选择前不回写。弹窗内可直接查看并选择新版本，插入资产与键盘输入共用写入判断。

### 跨包与架构项后续跟踪（已单开「走查发现」Issue，待 B0 排期）

- [#1162 走查发现：画布与媒体查看器缺少图片裁切、标注与拼图工具](https://github.com/HUAHUAI23/hua/issues/1162)
- [#1163 走查发现：画布分组不支持空组创建、拖入已有分组与多选加入分组](https://github.com/HUAHUAI23/hua/issues/1163)
