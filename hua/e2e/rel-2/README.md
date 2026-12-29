# REL-2 画布操作与 mina 逐项复核走查记录

- **hua 走查环境**：Linux Electron 完整窗口（1440 × 900、1024 × 720），中文与英文界面，亮色为主、关键画面补暗色；使用产品 profile 与本地模拟厂商连接（`asyncProviders` + `mediaImport`），覆盖真实界面操作与持久化撤销栈。
- **mina 对照环境**：从只读目录 `reference/mina` 复制离线前端（`reference/mina` 未做任何文件改动，拦截全部 `/api/*` 请求且未连接任何线上服务），同样在 1440 × 900 视口下实测并截取同操作画面。
- **设计基准**：配色、字体、圆角与左对话右画布布局遵循 [`hua/docs/design/ui-refresh.md`](../../docs/design/ui-refresh.md)，对照 mina 逐项核对操作方式、步骤数与信息完整度。

## 并排对比截图（左：mina 1440 × 900 ｜ 右：hua 1440 × 900）

| 序号 | 操作场景 | 并排对比图（左 mina / 右 hua） | 改前（主干） | 改后（本分支） | 结论与处理 |
| --- | --- | --- | --- | --- | --- |
| 01 | 新建节点菜单（双击空白 / 右键空白 / `+` 按钮） | [compare-01](compare-01-add-menu.png) | — | — | 一致且更完整：mina 提供 6 类节点；hua 提供 7 类（新增「音频」直传），菜单自动避让画布边缘 |
| 02 | 从连接点拖线到空白处新建下游节点 | [compare-02](compare-02-connect-drop.png) | — | — | 一致：按源节点输出媒体类型过滤可承接的下游生成节点，新建节点与连线可一次撤销 |
| 03 | 单选生成节点、悬浮工具条与停靠生成面板（提示词输入与 `@资产` 引用） | [compare-03](compare-03-node-selected-toolbar.png) | — | [hua-03](hua-03-node-selected-toolbar.png) | **本 PR 已补齐**：停靠面板提示词标题栏新增「插入资产」菜单与「展开编辑」大弹窗；悬浮工具条较 mina 多提供原件下载按钮；左栏自动联动 `正在说：<节点>` |
| 04 | 生视频节点首尾帧 / 参考模式、模型与参数选择、报价与运行/取消 | [compare-04](compare-04-video-composer-params.png) | — | — | **已修复**基础参数被横向截断。模型、参数和报价按可用宽度换行，保留首尾帧、参考素材与运行中取消入口 |
| 05 | 任务历史抽屉与节点下方多版本切换条 | [compare-05](compare-05-history-versions.png) | [before-05](before-05-history-versions.png) | [hua-05](hua-05-history-versions.png) | **本 PR 已修复**：修复任务历史抽屉底部与右下角视口控件重叠的问题，并隐藏 React Flow 右下角水印链接。时间跟随界面语言，等待两张缩略图解码后再截图 |
| 06 | 节点右键菜单（保存故事资产、成组、交给助手、复制、创建副本、删除） | [compare-06](compare-06-context-menu.png) | — | — | **本 PR 已修复焦点细节**：菜单项覆盖且优于 mina（支持复制节点与 `@ 交给助手`）；修复按 `Esc` 关闭菜单后焦点丢失导致画布快捷键失效的问题 |
| 07 | 拖拽框选、多选批量操作栏与节点对齐 | [compare-07](compare-07-box-select-multi.png) | [before-07](before-07-box-select-multi.png) | [hua-07](hua-07-box-select-multi.png) | **本 PR 已补齐对齐**：批量操作栏新增「对齐所选节点」（左/水平居中/右、顶/垂直居中/底、横向/纵向均匀排开，单次撤销还原）；多选「加入已有分组」跨包能力已单开 [#1163](https://github.com/HUAHUAI23/hua/issues/1163) |
| 08 | 分组容器（流程组 / 视觉组）悬浮工具条与组操作 | [compare-08](compare-08-group-toolbar.png) | — | — | 基本一致：组工具条均提供「运行本组、适应内容、运行方式切换、解组」；空组独立存在与拖入已有分组已单开 [#1163](https://github.com/HUAHUAI23/hua/issues/1163) |
| 09 | 文本节点画布内编辑与本地上传节点点击/双击行为 | [compare-09](compare-09-text-and-upload.png) | [before-09](before-09-text-and-upload.png) | [hua-09](hua-09-text-and-upload.png) | **本 PR 已修复**：文本节点由只读改为画布内直接输入编辑并接入单步撤销；上传图片/视频改为单击选中与拖动、双击全屏查看（空上传卡点击选文件）；图片裁切/标注/拼图已单开 [#1162](https://github.com/HUAHUAI23/hua/issues/1162) |
| 10 | 图片全屏查看器（原图加载、缩放、拖拽平移、`Esc` 关闭） | [compare-10](compare-10-viewer-image.png) | — | — | **本 PR 已修复**：生成图片与上传图片统一支持双击卡片或点工具条打开全屏查看器（25%–500% 缩放）；修复弹窗打开时画布抢占 `Esc` 导致首次按 `Esc` 无法关闭查看器的问题 |
| 11 | 视频查看与播放控制（Range 流式播放、进度拖动、静音与音量） | [compare-11](compare-11-viewer-video.png) | — | — | 交互方式略有取舍：mina 点卡片播放键在缩略卡内小窗播放、点工具条全屏；hua 点播放键与工具条均打开 `MediaViewer` 弹窗播放，避免低缩放下控件过小 |
| 12 | 右下角视口控件、小地图与快捷键说明弹窗 | [compare-12](compare-12-shortcuts-minimap.png) | [before-12](before-12-shortcuts-minimap.png) | [hua-12](hua-12-shortcuts-minimap.png) | **本 PR 已补齐**：快捷键弹窗补齐 `Ctrl/⌘+A` 全选、`Ctrl/⌘+C` 复制、`Ctrl/⌘+V` 粘贴节点或素材、`Esc` 取消选择及「双击或右键空白处」添加节点说明 |
| 13 | 暗色主题关键视图（选中节点、停靠面板、小地图） | [compare-13](compare-13-dark.png) | — | [hua-13](hua-13-dark.png) | **已修复**暗色下截断的分辨率，`1024x1024` 完整可见 |

## 小窗口复核

在产品 profile 下使用本地模拟厂商，从界面创建图片、视频节点。分别在有无参考图、有无报价、中英文、1440 × 900 和 1024 × 720 下检查每个基础参数的边界和点击位置，共 32 种组合。英文侧栏缩短为 `Automations`，页面标题保持 `Automation tasks`。

| 1024 × 720 英文窗口 | 截图 |
| --- | --- |
| 图片节点，已上传参考图，显示报价与完整画幅、质量 | [图片参数](hua-14-en-image.png) |
| 视频节点，参考模式，显示画幅、时长与报价 | [视频参数](hua-15-en-video.png) |
| 展开侧栏后，视频参数随面板宽度换行 | [侧栏与视频参数](hua-16-en-sidebar.png) |

第 05 项中的蓝色与黄色是模拟厂商的两张单色样本。原截图中预览尚未加载，复测时等待两张图片解码成功，核对时间文字与中文日期格式，再切换历史版本。

## 本次修复的回归覆盖

- `hua/packages/client/ui-canvas/tests/node-registry.client.spec.tsx`：覆盖文本节点画布内 `<textarea>` 编辑回调、上传节点单击选中不误触全屏、双击打开全屏查看器、空上传节点点击触发选文件、生成图片节点双击打开全屏查看器。
- `hua/packages/client/ui-canvas/tests/node-alignment.client.spec.ts`：覆盖 6 种对齐（左/水平居中/右、顶/垂直居中/底）与 2 种均匀分布（横向/纵向），以及分组移动时子孙节点刚体联动位移。
- `hua/packages/client/ui-canvas/tests/prompt-actions.client.spec.tsx`：覆盖生成面板「插入资产」菜单在光标处/末尾插入 `@资产名` 及「展开编辑提示词」弹窗双向同步。与文本节点用例分别验证本地回显后收到外部更新、冲突中继续输入以及两种版本选择。
- `hua/e2e/canvas.electron.ts`：新增桌面端端到端回归测试，串联验证无 React Flow 水印、上传节点单击选中与双击全屏（`Esc` 一次按键关闭查看器）、`Esc` 关闭右键菜单后立即 `Ctrl/⌘+A` 全选、文本节点画布内输入与撤销/重做、提示词插入 `@故事资产` 与展开编辑弹窗、任务历史抽屉不遮挡视口控件、多选顶对齐与撤销，以及快捷键弹窗文案。
