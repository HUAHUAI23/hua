# 05 — 前端架构

## 1. 路由与入口

```text
/studio/$projectId                 长剧工作台：阶段 1（剧本）+ 阶段 2（风格绑定）+ 阶段 3（分集时间轴）
/studio/$projectId/$episodeId      集页面：剧本 | 资产 | 分镜 | 画布 四个投影 tab
```

- 入口：项目卡片与项目详情页加「长剧工作台」动作；任何项目都可进
  （episodes 为空则从阶段 1 开始）——不给 project 加 kind 字段，
  工作台是视图不是类型。
- 集画布在 `/canvas/$workflowId` 照常可开；画布头部在该画布属于某集时
  显示「返回工作台」链接（episodes.workflow 反查，一次 query）。
- 顶部阶段导航（参考示例图的 `1.剧本大纲 / 2.资产库 / 3.分集视频`
  分段形态）：`剧本 → 风格绑定 → 分集 → （进入某集后）集内 tab`，遵循
  docs/ui-design.md 的 segmented control 与 ink 主按钮规范。

## 2. feature 目录

```text
apps/web/src/features/series-studio/
├── api/
│   ├── episodes.client.ts / story-documents.client.ts / episode-assets.client.ts
│   └── studio-keys.ts                  # query keys（含 locale 无关的稳定 key）
├── domain/
│   ├── episode-stage.ts                # EpisodeWithFacts -> 推导阶段（纯函数+spec）
│   ├── storyboard-join.ts              # parser 输出 ⋈ shotRef 节点 ⋈ 运行事实（纯函数+spec）
│   └── document-refs.ts                # 文档 @ref -> 资产 chip 提取（复用 ReferenceTokenRegex）
├── components/
│   ├── StudioPage.tsx                  # 阶段 1+2 骨架
│   ├── script/    ScriptStage.tsx, DocumentPanel.tsx, DocumentEditor.tsx
│   ├── timeline/  EpisodeTimeline.tsx, EpisodeCard.tsx, BreakdownBar.tsx
│   └── episode/   EpisodePage.tsx, EpisodeTabs.tsx,
│                  EpisodeScriptTab.tsx,
│                  EpisodeAssetsTab.tsx, AssetProductionCard.tsx,
│                  StoryboardTab.tsx, ShotTable.tsx, ShotFormPanel.tsx,
│                  EpisodeCanvasTab.tsx        # 即 CanvasHost + 工作台 chrome
└── hooks/
    ├── use-studio-thread.ts            # (projectId|workflowId, purpose) 查找/懒建阶段 thread
    ├── use-episode-overview.ts
    └── use-story-document.ts
```

复用而非新造（关键）：

| 需求 | 复用自 |
|---|---|
| 阶段聊天 dock | `workflow-canvas/agent-chat/*` 全套（消息流、plan 卡、run 时间轴、composer、链选择器）。组件当前从 workflowId 建 thread，参数化为 `threadScope: { workflowId } | { projectId }` |
| 资产卡表单 | `MediaTaskFormProvider`（draft 模式）+ forms registry + 成本预估 |
| 分镜行表单 | `MediaTaskFormProvider`（node 模式，选中节点即表单）+ composer blocks |
| 资产板 | `story-assets/components/story-assets-board`（已 scope-aware），加 episode 过滤 props |
| 画布 tab | `workflow-canvas/host/CanvasHost`（04 篇） |
| 文档 @ref chip | contracts `ReferenceTokenRegex` + 资产摘要查询 |
| 媒体渲染 | `MediaImage` / `MediaVideo` 稳定内容端点 |

## 3. 阶段 1 — 剧本规范化

主区域是 master_script 文档面板和项目级 conversation（purpose=series_script，
默认链 `writing.screenplay`，消息自动携带
`documentTarget:{docType:'master_script'}`）。导入结果同时写入 AI outline
元数据；右侧输出索引将每次导入显示为独立的只读批次文件。

- 每轮回复落新版本，文档面板收 `chat.document.updated` 即刷新；
  用户可直接手工编辑（PUT + expectedVersion）。
- 「开始分集」主按钮 = 发一条 `writing.episode_breakdown` 消息，直接消费
  规范化稿已有的 AI 集边界，不再打开集数/单集时长参数弹窗。收到
  `episode_changes` part → invalidate episodes → 时间轴出现，阶段导航切到 3。
- 导入弹窗只负责输入原始文本、必填单集时长和可选参考集数；参考集数留空时
  由 AI 根据剧本语义决定集数。当前批次的集全部落库后，才显示继续导入。

## 4. 阶段 2 — 风格绑定

项目级 `series_style` thread 是独立聊天框。首次生成和清除重生成都把第一批
规范化剧本作为唯一剧本上下文，右侧展示项目 Style Profile；追加批次不会进入
风格上下文。该聊天框通过组件参数显式固定 `style.bind`，提交和链标签均不读取
画布遗留的全局链选择；thread purpose 只做会话隔离，不替代消息级 chainKey。

## 5. 阶段 3 — 分集时间轴

`EpisodeTimeline`：纵向可滚动的 episode worklist，不使用固定宽度横向卡片，
也不挂载聊天 dock。桌面按表格列展示集号、标题/梗概、制作进度和目标时长；
移动端改为两行紧凑布局。每行点击进入集页面，长列表只在列表主体纵向滚动，
页面宽度保持稳定。

## 5. 集页面 — 四投影 tab + 常驻聊天 dock

页面挂载即：CanvasHost（该集画布，即便当前 tab 不是画布——Yjs/store/
事件流一次连接四 tab 共享）+ 集级 thread 聊天 dock（可收起）。剧本 tab
进入时默认打开该聊天 dock，保持与外部总剧本相同的对话式编辑入口。

### 剧本 tab
episode_script 文档 + @ref chip（hover 资产卡预览，点击跳资产 tab 并
定位）。集内剧本细调就在本 tab 的聊天 dock 里进行（`writing.screenplay`
+ documentTarget episode_script，逐版升级）；聊天可以针对全文或编辑器选区，
选区操作会把范围传给同一条链。手工保存或聊天回复后，当前最新版本立即
作为后续抽资产、生成分镜的输入，不存在额外的集内定稿按钮。
「重新抽取本集资产」按钮 = 发 `assets.extract` 消息。

### 资产 tab
- 默认「本集」（episode_assets join），switch 切「全部」（project scope
  全量board）——product 语义见 01 篇 §4。
- `AssetProductionCard`：资产描述/属性 + 图集（主图标记）+ 制作表单。
  表单初值 = `production_recipe`（无 recipe 时按 generation profile
  默认）。「重新制作」= 在本集画布插入带 assetBinding 的图像节点并
  运行（04 篇 §4，已决策）：卡片状态跟随节点运行事实（画布已挂载，
  node-runtime-store 免费），成功后 auto-binding 回绑、invalidate
  资产查询、PATCH recipe 快照。卡片带「在画布中查看」定位到该节点。
- 「加入本集」/「移出本集」manual membership 操作。

### 分镜 tab
- 左：`ShotTable` = `storyboard-join.ts` 的产物行（顺序镜号展示、
  时长、正文摘要、绑定节点状态：未生成/排队/生成中/成功/失败——
  join 键是 shotId，运行事实来自 node-runtime-store，画布已挂载所以
  免费；缺 id 的行显示「未绑定」+ 手动重关联动作）。
- 无 storyboard 文档时空态 = 「生成分镜表」（发 `writing.storyboard`
  消息，documentTarget=storyboard）；文档可手工编辑，也可继续在聊天
  dock 里对话细调（同链同 documentTarget，现稿迭代升版）。
- 「生成分镜视频」= 发 `production.storyboard_to_video` 消息 → plan
  卡完成后在工作台内确认插入（复用 `useInsertPlanItems`，CanvasHost
  在场所以可直接插）→ shot 行获得绑定。
- 行点击 → `focusNode(shotRef 节点)` → 右侧 `ShotFormPanel` 渲染该
  节点的视频表单（node 模式，图片/提示词已由链填好），可改可跑
  （现有 isolated-node run 端点）。「在画布中查看」切画布 tab 并保持
  视口定位。

### 画布 tab
CanvasHost 全幅渲染。与 `/canvas` 路由能力一致（自由增删、聊天、
选区执行）；顶栏保留工作台返回与阶段导航。

## 6. 状态与事件

- 服务端状态一律 React Query；key 挂 episodeId/documentId；项目剧本 thread
  直接消费 `chat.document.updated`，失效对应文档与 episodes 查询；集页继续
  使用 thread/workflow 事件流，无新 WS 通道。
- 工作台自身 UI 状态（当前 tab、dock 折叠、分镜选中行）一个小
  zustand store（`series-studio/store`），不进 URL 的只留内存。
- i18n：全部新 copy 走 `useMessages()` 语义 key；两 locale 同步补。
- 设计规范：ui-design.md 的 token/型阶/密度全部适用；分镜表是典型
  `text-caption` 密表 + hairline 行分隔的场景；阶段导航用 segmented。
