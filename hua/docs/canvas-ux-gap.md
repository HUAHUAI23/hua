# 画布交互与 mina 的差距（2026-12-19）

产品负责人试用 Mac 包后指出：hua 的画布交互和 mina 差距很大，缺少双击新建、手动新建视频节点等。本文件是 B0 对照代码整理的差距清单，作为 UX-CNV 系列任务的依据。mina 路径前缀为 `reference/mina/apps/web/src/features/workflow-canvas/`（下文写作 `WC/`），hua 路径前缀为 `hua/packages/client/`。

**原则**：画布交互以 mina 为准（00 §1：把 mina 的核心能力做成插件，界面给人用）。Agent 能创建的节点，人也必须能在画布上手动创建。

| 交互 | mina | hua | 优先级 | 任务 |
|---|---|---|---|---|
| 右键或「新建节点」按钮打开新建菜单 | `WC/components/CanvasAddMenu.tsx` 提供 6 种：生图、生视频、本地上传、文本、节点组、流程组 | 部分：`ui-canvas/src/client/surface.tsx` 只有「生图」 | P0 | UX-CNV-1 #540 |
| 双击空白处新建 | `WC/components/WorkflowCanvas.tsx` `handleCanvasDoubleClick` | 无 | P0 | UX-CNV-1 #540 |
| 从连接点拖到空白处新建下游节点 | `WC/react-flow/use-canvas-add-menu-controller.ts` `handleConnectEnd` | 无（没有 `onConnectEnd`） | P0 | [UX-CNV-2](https://github.com/HUAHUAI23/hua/issues/541) |
| 手动新建生视频节点 | 新建菜单项 `video_generation` | 部分：`video-node.tsx` 能显示和运行，但只能由 Agent 创建 | P0 | UX-CNV-1 #540 |
| 粘贴或拖入文件新建素材节点 | `WC/react-flow/use-canvas-media-import.ts` | 部分：只能在预览面板选图片 | P0 | [UX-CNV-4](https://github.com/HUAHUAI23/hua/issues/543) |
| Delete 删除节点、全选 | `WorkflowCanvas.tsx` 中的删除键与 Cmd+A | 无：`deleteKeyCode={null}`，没有删除节点的 op | P0 | [UX-CNV-3](https://github.com/HUAHUAI23/hua/issues/542) |
| 编辑页布局 | 对话是浮层（`AgentChatOverlay.tsx`），画布默认占满宽度 | 有问题：对话在右侧，最多占 53% 宽度（`ui-layout/src/client/panel.module.css`）。**产品负责人 12-19 决定改为左对话、右画布（类似 Codex），不沿用 mina 的浮层** | P0 | [UX-CNV-5](https://github.com/HUAHUAI23/hua/issues/545) |
| 撤销与重做覆盖增、删、移动 | `use-workflow-undo-shortcuts.ts` | 部分：撤销可能只覆盖新增生图 | P1 | [UX-CNV-3](https://github.com/HUAHUAI23/hua/issues/542) |
| 文本节点、空组新建 | `TextNode.tsx`；新建菜单中的组 | 无或部分 | P1 | UX-CNV-1 #540 |
| 小地图、键盘缩放、缩放输入框、空格平移、拖拽框选、快捷键说明 | `CanvasViewportControls.tsx`、`KeyboardGuideDialog.tsx` | 部分：只有 −、%、+、适应窗口 | P1 | [UX-CNV-6](https://github.com/HUAHUAI23/hua/issues/544) |
| 节点工具条（运行、复制、删除、下载、移出组），节点复制与粘贴，手动新建音频节点 | `StructuralNodeToolbarButton.tsx` 等 | 部分或无 | P1/P2 | [UX-CNV-7](https://github.com/HUAHUAI23/hua/issues/546) |
| 已具备 | 连线与槽位校验、多选、节点运行与组运行、参数面板、版本画廊、对话面板收起与全屏画布 | 有 | — | — |

未逐一核实的项：hua 中文本节点是否另有创建入口、节点下载按钮是否存在、mina 的节点复制与粘贴是否存在。各任务实现时先核实。
