# mina 关键流程基准截图（1440 × 900，浅色 / 深色）

供 hua 界面任务（#795–#801、#809）做并排视觉与交互对照使用。所有图片均从只读基线 `reference/mina/apps/web` 复制到临时目录后，通过 Vite 本地渲染真实组件并由 Playwright 注入模拟 `/api/**` 数据采集。

## 采集说明

- **采集方式**：仅启动 `@mina/web` 前端开发服务器（未启动后端 API 或 Yjs 协作服务），通过 Playwright 拦截 `/api/**` 与 WebSocket，使用 mina 自带的 test harness 与真实路由组件（如 `/account/ai-credentials`、`/script/:scriptId`、`/chat`、`/chat/presets`、`/projects/:projectId/story-assets`、`/agents/s/:sessionId`）渲染。
- **画布说明**：使用 `apps/web/src/test-harnesses/canvas-runtime/index.html`（该 harness 内置将模拟 HTTP 快照写入本地 Y.Doc 的逻辑，无需启动协作服务端）；深色截图同步切换了 `.react-flow` 子树上的 `.dark`/`.light` 类，并禁用过渡动画避免抓到中间帧。
- **数据安全**：全部账号、名称、密钥占位符与预览图均为本地模拟数据（合成 SVG 占位图），不包含任何真实密钥、账号或用户内容。
- **规格**：1440 × 900 PNG，`deviceScaleFactor: 1`，共 36 个界面状态 × 浅/深色 = **72 张**；单张最大约 169 KB（均低于 300 KB）。
- **已核查的局限**：
  - `script-stage-*.png` 中左侧会话区未挂载真实流式消息（显示阶段步骤指引卡与底部输入框；阶段 4 的单集正文为模拟 Markdown 稿），右侧真实 Slate 稿件编辑器与顶栏阶段导航、步骤条、底栏 `StageActionBar` 均完整渲染。
  - `script-revision-diff-*.png` 使用 `editor` harness 的 checkpoint 视图，左侧历史列表未 mock 完整接口，因此显示「历史加载失败，重试」，右侧核心左右对照 diff 区域完整渲染。
  - `controls-form-select-*.png` 使用 `settings-controls` harness，界面为中英混排的控件测试页，用于对照通用下拉（`SelectField`）、密码显隐输入框与进度条样式。
  - `chat-attachments-*.png` 与 `chat-generation-cards-*.png` 来自同一 Agent 会话页面，区别在于右侧参考片面板的滚动位置（分别突出分镜表/附件上下文与顶部参考片开关/审批卡片）。
  - `chat-attachments-*.png` 与 `reference-panel-*.png` 是同一画面（参考片面板逐镜拆解视图），仅计时数字不同，不是两种界面状态。
  - 节点选中态只采集了生图节点（`canvas-node-selected`）和生视频节点（`canvas-video-*`），没有文本、上传和分组节点的选中态。
  - `script-checkpoint-confirm-*.png` 与 `script-revision-diff-*.png` 底栏的「Current output」「Historical output」按钮和下一步名称「Archetype」是 `editor` harness 的测试文案（`test-harnesses/editor/CheckpointHarness.tsx`），不是正式界面文案。

## 索引

### 画布（对应 #795 UX-FIX-1、#801 UX-FIX-7）

| 状态 | 浅色 / 深色文件 | 对应 mina 源文件 | 对应 hua 任务 |
| --- | --- | --- | --- |
| 各类节点默认状态（分组、上传、生图、生视频、文本、底部 Dock、缩放条） | `canvas-nodes-default-{light,dark}.png` | `features/workflow-canvas/components/WorkflowCanvas.tsx`、`components/nodes/*`、`components/dock/CanvasDock.tsx` | #795、#801 |
| 连接点悬停：指针停在「清晨庭院」节点右边缘外侧的连接点热区，已连接（默认隐藏）的右侧圆点显现；未连接的左侧圆点默认即显示。只悬停节点主体不会让已连接的圆点出现 | `canvas-node-hover-{light,dark}.png` | `features/workflow-canvas/components/nodes/WorkflowNodeHandles.tsx`、`styles/react-flow-overrides.css` | #795 |
| 节点选中与生图编辑器 | `canvas-node-selected-{light,dark}.png` | `features/workflow-canvas/components/nodes/MediaGenerationNode/ImageGenerationNode.tsx`、`composer/*` | #795 |
| 连线拖拽过程（虚线预览与吸附） | `canvas-connecting-{light,dark}.png` | `features/workflow-canvas/components/edges/WorkflowFloatingConnectionLine.tsx`、`WorkflowConnectionLine.tsx` | #795 |
| 拖线释放后插入节点菜单 | `canvas-add-menu-{light,dark}.png` | `features/workflow-canvas/components/CanvasAddMenu.tsx` | #795、#801 |
| 节点右键菜单（保存到全局资产库） | `canvas-context-menu-{light,dark}.png` | `features/workflow-canvas/assets/NodeAssetContextMenu.tsx` | #795 |
| 视频节点 · 首尾帧模式 | `canvas-video-frames-{light,dark}.png` | `features/workflow-canvas/composer/blocks/VideoInputMedia.tsx`、`domain/video-input-policy.ts` | #795 |
| 视频节点 · 参考素材模式 | `canvas-video-reference-{light,dark}.png` | `features/workflow-canvas/composer/blocks/VideoInputMedia.tsx`、`components/media-slots/MediaSlotList.tsx` | #795 |

### 剧本工作台（对应 #799 UX-FIX-5、#800 UX-FIX-6）

| 状态 | 浅色 / 深色文件 | 对应 mina 源文件 | 对应 hua 任务 |
| --- | --- | --- | --- |
| 剧本列表（书本卡片 + 新建剧本卡片） | `script-list-{light,dark}.png` | `features/screenwriting/components/ScriptListPage.tsx` | #799 |
| 新建剧本弹窗 | `script-create-dialog-{light,dark}.png` | `features/screenwriting/components/ScriptListPage.tsx`、`ScriptMethodPicker.tsx` | #799 |
| 剧本方法库 | `script-methods-{light,dark}.png` | `features/screenwriting/components/PlaybookLibraryPage.tsx` | #799 |
| 工作台 · 阶段 1（梗概） | `script-stage-synopsis-{light,dark}.png` | `features/screenwriting/components/ScriptWorkbenchPage.tsx`、`StepRail.tsx`、`SessionPanel.tsx`、`DocumentPanel.tsx`、`StageActionBar.tsx` | #800 |
| 工作台 · 阶段 2（故事圣经） | `script-stage-bible-{light,dark}.png` | `features/screenwriting/components/ScriptWorkbenchPage.tsx`、`DocumentPanel.tsx` | #800 |
| 工作台 · 阶段 3（分集大纲） | `script-stage-episodes-{light,dark}.png` | `features/screenwriting/components/ScriptWorkbenchPage.tsx`、`EpisodeScopePicker.tsx` | #800 |
| 工作台 · 阶段 4（分集剧本，第 1 集单集正文） | `script-stage-screenplay-{light,dark}.png` | `features/screenwriting/components/ScriptWorkbenchPage.tsx`、`DocumentPanel.tsx`、`EpisodeScopePicker.tsx`、`StageActionBar.tsx` | #800 |
| 检查点确认栏（待确认态） | `script-checkpoint-confirm-{light,dark}.png` | `features/screenwriting/components/StageActionBar.tsx`、`ScriptCheckpointPanel.tsx`、`test-harnesses/editor/CheckpointHarness.tsx` | #800 |
| 改稿 / 修改记录左右对照 Diff | `script-revision-diff-{light,dark}.png` | `features/screenwriting/components/ScriptHistoryReader.tsx`、`ScriptReviewDialog.tsx` | #800 |

### 模型连接（对应 #797 UX-FIX-3、#798 UX-FIX-4）

| 状态 | 浅色 / 深色文件 | 对应 mina 源文件 | 对应 hua 任务 |
| --- | --- | --- | --- |
| 连接列表 · 空态 | `models-connections-empty-{light,dark}.png` | `features/account/components/ai-credentials-panel.tsx` | #798 |
| 连接列表 · 已有连接与用途切换 | `models-connections-list-{light,dark}.png` | `features/account/components/ai-credentials-panel.tsx` | #798 |
| 新建连接 · 第 1 步（选用途） | `models-connect-step1-{light,dark}.png` | `features/account/components/ai-connection-dialog.tsx` | #797 |
| 新建连接 · 第 2 步（选厂商） | `models-connect-step2-{light,dark}.png` | `features/account/components/ai-connection-dialog.tsx` | #797 |
| 新建连接 · 第 3 步（填密钥与连接信息） | `models-connect-step3-{light,dark}.png` | `features/account/components/ai-connection-dialog.tsx` | #797 |
| 测试连接 · 成功 | `models-test-success-{light,dark}.png` | `features/account/components/ai-credentials-panel.tsx` | #797、#798 |
| 测试连接 · 失败（401） | `models-test-failure-{light,dark}.png` | `features/account/components/ai-credentials-panel.tsx` | #797、#798 |
| 编辑连接弹窗 | `models-edit-dialog-{light,dark}.png` | `features/account/components/ai-connection-dialog.tsx` | #797 |
| 删除连接确认弹窗（被删的是该用途唯一可用的连接，「确认删除」为禁用态，不是普通删除确认的样式） | `models-delete-confirm-{light,dark}.png` | `features/account/components/ai-credentials-panel.tsx` | #798 |

### 素材、预设与通用表单控件（对应 #796 UX-FIX-2）

| 状态 | 浅色 / 深色文件 | 对应 mina 源文件 | 对应 hua 任务 |
| --- | --- | --- | --- |
| 素材库列表（图片、文本与上传卡片） | `assets-library-{light,dark}.png` | `features/assets/components/asset-library-page.tsx`、`asset-library-cards.tsx` | #796 |
| 新建素材（含拖入参考图文件选择器） | `assets-create-dialog-{light,dark}.png` | `features/assets/components/asset-library-dialogs.tsx`、`asset-file-picker.tsx` | #796 |
| 编辑文本素材弹窗 | `assets-edit-dialog-{light,dark}.png` | `features/assets/components/TextAssetDialog.tsx`、`AssetTagsEditor.tsx` | #796 |
| 删除确认弹窗（故事资产批量删除 AlertDialog） | `assets-delete-confirm-{light,dark}.png` | `features/story-assets/components/story-assets-board.tsx`、`packages/ui/src/components/alert-dialog.tsx` | #796 |
| 预设（提示词库）管理页 | `presets-manager-{light,dark}.png` | `features/free-chat/components/presets/PresetLibraryPage.tsx`、`PresetRail.tsx`、`PresetEditor.tsx` | #796 |
| 通用表单控件与下拉菜单展开 | `controls-form-select-{light,dark}.png` | `packages/ui/src/components/select-field.tsx`、`password-input.tsx`、`test-harnesses/settings-controls/main.tsx` | #796 |

### 对话与参考片（对应 #801 UX-FIX-7、#809 UX-FIX-8）

| 状态 | 浅色 / 深色文件 | 对应 mina 源文件 | 对应 hua 任务 |
| --- | --- | --- | --- |
| 对话空态 | `chat-empty-{light,dark}.png` | `features/free-chat/components/EmptyConversation.tsx`、`FreeChatComposer.tsx` | #801 |
| 对话中的附件与参考片分镜区 | `chat-attachments-{light,dark}.png` | `features/workflow-canvas/agent-chat/components/AgentAttachmentChip.tsx`、`agent-capabilities/production/panels/ReferencePanel.tsx` | #801、#809 |
| 生成任务与审批卡片（含参考片顶部开关） | `chat-generation-cards-{light,dark}.png` | `features/agent-session/components/*`、`agent-capabilities/production/panels/ReferencePanel.tsx` | #801、#809 |
| 参考片面板（逐镜拆解视图） | `reference-panel-{light,dark}.png` | `features/agent-capabilities/production/panels/ReferencePanel.tsx`、`reference-span.tsx` | #809 |

### 提示词包补拍（#845）

`prompts-{list,editor}-{1440,1100}-{light,dark}.png` 为高 900 像素的列表、分镜编辑器，共 8 张，另计于上方最初的 72 张。临时副本启动 mina Web 的 Vite，挂载原版 `PromptPackagesSection`、主题、中文语言与登录上下文，向查询缓存填入模拟的内置包、个人包和两个分镜模块。通过列表打开个人包，点击「分镜表创作」后拍摄。未启动 API、未使用真实账户。

### 写作方法编辑页补拍（#847）

`script-editor-{collapsed,expanded,references,modules}-{light,dark}.png` 为 1440 × 900 的步骤折叠、展开、选择参考和选择模块，共 8 张。在临时副本中通过 Vite 挂载原版 `PlaybookEditorPage`、中文语言与主题，把 mina 内置「短剧创作」的阶段和模块作为可编辑副本填入查询缓存。展开「梗概」的第二步后，分别点击「添加参考」和「添加模块」。未连接后端或模型。
