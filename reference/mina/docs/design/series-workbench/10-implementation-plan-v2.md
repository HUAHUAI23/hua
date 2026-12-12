# 10 — 画布落点重构：工程落地计划

> 历史施工说明（2026-08-27）：本文件不是当前可执行方案包。N4 的旧定稿
> 接线已被“后续链永远读取最新保存版本”规则废弃；实施画布文档节点时必须以
> `09-canvas-projection.md` 顶部的修订说明和当前代码为准。

对应设计：`09-canvas-projection.md`。本篇是可直接执行的施工单。

**零数据库变更。** 全部改动落在 contracts / 画布客户端 / 工作台 UI，
外加两处服务端小改（画布重命名端口、导出端点）。`finalizedVersion`
列作为历史兼容字段保留，现行集内推进不依赖 finalize 路由。

依赖主线：`N0` 独立 → `N1 → N2 → N3` 是核心修复主线 →
`N4` 依赖 N1 → `N5` 依赖 N3 → `N6` 依赖 N5 → `N7` 依赖 N3。

| # | 内容 | 依赖 | 规模 |
|---|---|---|---|
| N0 | 集名与画布名的 SSOT 修复 | — | 小 |
| N1 | 契约地基（嵌套不变量 / section / document_ref） | — | 小 |
| N2 | 放开不对称嵌套 | N1 | 中 |
| N3 | **section 组 + plan 归属**（核心修复） | N2 | 中 |
| N4 | 推进时固定版本 + document_ref 节点 | N1 | 中 |
| N5 | 画布隔离视图（focus） | N3 | 中 |
| N6 | 聊天面 surface descriptor + section 面板 | N5 | 中 |
| N7 | 按分镜顺序导出 | N3 | 中 |

每个里程碑结束时 `bun run check` 必须全绿
（`typecheck && test && build`）。改 i18n 后先跑 `bun run i18n:compile`。

---

## N0 — 集名与画布名的 SSOT 修复

**问题**：`EpisodesService.canvasName()` 只在创建时写一次画布名。
`updateEpisode()` 不改 workflow.name；项目页 `PATCH /workflows/:id`
不回写 `episodes.title`。两个名字双向漂移。

**设计**：`episodes.title` 是 SSOT，`workflow.name` 是派生投影
`E{n} · {title}`（09 篇 §3.2）。

### 改动

**`apps/api/src/modules/series/episodes.service.ts`**
- `EpisodeCanvasFactory` 接口加 `renameEpisodeCanvas(accountId, workflowId, name)`。
- `canvasName()` 从 private 提升为模块导出的纯函数（测试要单独覆盖
  截断行为，`MAX_CANVAS_NAME_CHARS`）。
- `updateEpisode()`：写完 episode 后，若 `input.title !== undefined`
  则调用 `renameEpisodeCanvas(accountId, updated.workflowId,
  canvasName(updated.episodeNumber, updated.title))`。
  **失败只记日志，不回滚**——名字漂移可自愈，回滚会让用户的改名凭空
  消失。

**`apps/api/src/app/dependencies.ts:280`**
- 在现有 `createEpisodeCanvas` 旁实现 `renameEpisodeCanvas`：
  `workflowsService.updateWorkflow(workflowId, { name }, accountId)`。

**`apps/web/src/features/projects/hooks/use-project-detail-controller.ts`**
- 增加 `listEpisodes(projectId)` 查询，构造
  `Map<workflowId, EpisodeWithFacts>`。
  **不改 `WorkflowSummarySchema`**——join 在客户端做。

**`apps/web/src/features/projects/components/projects-page.tsx`**
- 画布卡：命中 episode 时显示 `第 N 集` 徽标。
- 重命名：命中 episode 时走 `PATCH /episodes/:id`（`{ title }`），
  否则维持现有 `PATCH /workflows/:id`。输入框初值用
  `episode.title`（不带 `E{n} · ` 前缀），避免用户把前缀编进标题。
- 卡菜单新增「在工作台中打开」→ `/studio/$projectId/$episodeId`。
  默认点击仍进 `/canvas/$workflowId`（S1：画布就是画布）。

**i18n**：`projects_episode_badge`、`projects_open_in_studio`
（en + zh-Hans 两份，键数须保持一致）。

### 测试

- `apps/api/src/modules/series/episodes.service.test.ts`
  - 改 title → factory 的 `renameEpisodeCanvas` 收到 `E{n} · {新标题}`
  - 只改 synopsis → 不触发重命名
  - `renameEpisodeCanvas` 抛错 → `updateEpisode` 仍返回成功
  - `canvasName` 超长截断到 `MAX_CANVAS_NAME_CHARS`
- `FakeSeriesRepository` 侧的 canvasFactory 假实现补 `renameEpisodeCanvas`。

### 验收

改集名后，项目页画布卡、工作台时间轴、集页头三处显示一致；
在项目页重命名集画布，回到时间轴看到同一个名字。

---

## N1 — 契约地基

### 改动

**`packages/contracts/src/modules/canvas/group-conversion.ts`**

```ts
export const canParentWorkflowGroup = (
  childType: WorkflowNodeType,
  parentType: WorkflowNodeType | undefined,
): boolean => {
  if (!isWorkflowGroupNodeType(childType)) return true
  if (parentType === undefined) return true
  return childType === 'flow_group' && parentType === 'node_group'
}
```

**`packages/contracts/src/modules/canvas/canvas.schemas.ts`**

- `WorkflowNodeTypeSchema` 加 `'document_ref'`。
- 新增 `CanvasSectionSchema`（`episode_assets` | `episode_shots`，
  各带 `episodeId`）。
- `NodeGroupNodeConfigSchema` 加 `section?: CanvasSectionSchema`。
- 新增 `DocumentRefNodeConfigSchema`
  （`documentId` / `docType` / `version`）。
- `WorkflowNodeDataSchema` 判别联合加 `document_ref` 分支
  （只有 `title` + `config`，无 mediaView / mediaSlots，与
  `local_upload` 同形）。
- `WorkflowCanvasNodeSchema` 的 `superRefine` 不变
  （parentId ↔ extent 的配对约束对新类型同样适用）。

> `document_ref` 引用 `StoryDocumentTypeSchema`，注意 canvas 模块
> 已经在 import `../series/episode.schemas`（ShotRef），同向依赖，
> 不产生环。

### 测试

`packages/contracts` 下新增 `group-conversion.spec.ts` 用例：
6 条合法边 + 2 条非法边（`flow_group > flow_group`、
`node_group > node_group`）。

### 验收

`bun run typecheck` 全绿。新增判别分支后，所有 switch/if 链的
穷尽性检查会把需要跟进的地方全部暴露为类型错误——这是刻意的，
N1 只补 contracts，编译错误留给 N2/N4 修。

---

## N2 — 放开不对称嵌套

### 改动

| 文件 | 改动 |
|---|---|
| `domain/canvas-graph-validation.ts:48` | 「group 不能有 parent」→ `canParentWorkflowGroup(node.data.nodeType, parent?.data.nodeType)`，报错文案改为说明唯一合法嵌套边 |
| `domain/group-graph-commands.ts:322` `canAttachNodeToGroup` | `if (isWorkflowGroupNode(node)) return false` → 换成同一判定；**保留**末行 `isDescendantOfWorkflowNode` 环路守卫 |
| `domain/group-graph-commands.ts:23` | 删除 `canCreateNestedWorkflowGroup`；`canGroupNodesAtParent` 改为「父为 undefined 或父是 node_group」 |
| `react-flow/group-attach-policy.ts:43` | 现在对 group 节点 `return undefined`；改为：node 是 `flow_group` 时候选只保留 `node_group`，node 是 `node_group` 时仍返回 undefined |
| `sync/yjs/workflow-yjs-commands.ts:438` `convertGroupNodeType` | **前置守卫**（见下） |
| `components/nodes/StructuralGroupNodeShell.tsx` | 转换按钮在守卫不通过时禁用 + tooltip |
| `render/flow-render-store.ts` `hydrateFromDocument` | 投影前做一次稳定拓扑排序：parent 恒在 children 之前 |

**convertGroupNodeType 守卫**（09 篇 §4.4 的陷阱）：

```ts
// 转成 flow_group 前：该组不得有任何 group 子节点
// 转成 node_group 前：该组的父不得是 node_group
```
不通过则静默 return（与该命令现有的失败风格一致），UI 已提前禁用。

**拓扑保序**：`replaceNodeOrder` 按传入数组顺序写 Yjs `nodeOrder`，
depth-1 时插入顺序天然满足 parent-before-child，depth-2 不再天然。
React Flow 官方要求 parent 必须排在 children 之前，因此在投影入口
统一保序——纯前端，不改 Yjs 语义，也不改写文档。

### 测试

- `domain/canvas-graph-validation.spec.ts`：
  `node_group > flow_group > leaf` 合法；
  `flow_group > flow_group`、`node_group > node_group` 各报一条违规。
- `domain/group-graph-commands.spec.ts`：`canAttachNodeToGroup` 三态。
- `react-flow/group-attach-policy` 新增 spec：拖 flow_group 命中
  node_group ✓ / 拖 node_group 不命中任何组 ✓。
- `sync/yjs/workflow-yjs-commands.spec.ts`：两个方向的转换守卫。
- `render/flow-render-store.spec.ts`：depth-2 fixture 投影后
  parent 索引 < child 索引。
- `domain/selection-run-targets.spec.ts`：把已验证的四条落成用例
  （见 09 篇 §4.3）。

### 验收

`/canvas` 路由行为与性能基线不变（现有 spec 全绿）；手动验证：
可以把一个 flow_group 拖进 node_group，拖不进另一个 flow_group；
解组一个含 flow_group 的 node_group，子组正确重挂到顶层。

**回滚**：把 `canParentWorkflowGroup` 的返回值改成
`parentType === undefined` 即恢复禁止嵌套，其余代码无需回退。

---

## N3 — section 组 + plan 归属（核心修复）

这是解决「产物没落画布」的最小闭环，**完全不碰画布交互与 UI 布局**。

### 新建

**`apps/web/src/features/workflow-canvas/domain/canvas-sections.ts`**

```ts
export const findSectionGroup(nodes, section): NodeGroupCanvasNode | undefined
export const collectSectionMemberIds(nodes, sectionNodeId): string[]   // 后代闭包
export const sectionTitle(section, m): string                          // i18n 标题
```
命中规则：`node_group` 且 `config.section` 的 `kind` + `episodeId`
全等。多命中取 `nodeOrder` 最靠前者并在 dev 下 `console.warn`。

**`apps/web/src/features/workflow-canvas/domain/canvas-sections.spec.ts`**

### 改动

**`store/slices/graph-slice.ts` + `sync/yjs/workflow-yjs-commands.ts`**
- 新增命令 `ensureSectionGroup(section, title): string`
  —— 查到就返回 id；查不到则在**同一 Yjs 事务**里创建一个带
  `config.section` 的 `node_group` 并返回 id。

**`agent-chat/plan/plan-graph-to-canvas.ts`**
- `planItemsToCanvasInsert(items, existingNodes, options?)` 新增
  `options.sectionNodeId`。
- 有 sectionNodeId 时：
  1. item 的顶层节点/组挂 `parentId = sectionNodeId` + `extent: 'parent'`；
  2. 布局原点从 `bounds.right + INSERT_MARGIN_X` 改为「section 内已有
     子节点的下一个空位」；
  3. `isShotSequence` 的横向时序布局保持，基准点变为 section 内；
  4. 返回的 nodes 数组保证 section 组（若新建）排在其子节点之前。

**`agent-chat/plan/use-insert-plan.ts`**
- `useInsertPlanItems` 接受 `section?: CanvasSection`；
  插入前 `ensureSectionGroup`，把 id 透传给转换函数。
- 仍是**一次 Yjs 事务、一步 undo**（`insertPlanSubgraph` 不变）。

**调用方**（决定 section 归属）
- `EpisodeAssetsTab` / 资产 plan 卡 → `{ kind: 'episode_assets', episodeId }`
- `ShotPlanInsertBar` / `StoryboardTab` → `{ kind: 'episode_shots', episodeId }`
- **画布路由（非集画布）的 plan 插入不传 section**，行为与今天完全一致。

**`domain/asset-remake.ts`**（资产重制走画布节点路径，04 篇 §4）
- 插入的图像节点同样归入 `episode_assets` section 组。

**`components/nodes/StructuralGroupNodeShell.tsx`**
- section 组的 Play 按钮标签换成「运行本组 (N)」，N =
  `compileSelectionRunTargets(nodes, [sectionId]).length`。
- section 组显示一个小徽标（资产 / 分镜），与普通 node_group 区分。

**i18n**：`workflow_canvas_section_assets_title`、
`workflow_canvas_section_shots_title`、
`workflow_canvas_run_section`（en + zh-Hans）。

### 测试

- `canvas-sections.spec.ts`：查找命中 / 未命中 / 多命中取首个。
- `plan-graph-to-canvas.spec.ts`：
  - 传 sectionNodeId → 所有顶层项挂到该 parent，坐标为相对值；
  - 不传 → 与今天的快照完全一致（**防回归**）；
  - shot 序列在 section 内仍横向排布；
  - 返回数组里 section 组在子节点之前。
- `workflow-yjs-commands.spec.ts`：`ensureSectionGroup` 幂等
  （连续两次返回同一 id，不产生第二个组）。

### 验收

从空的集画布走一遍：抽资产 → 画布出现「本集资产」组，图像节点在组
内；再抽一轮 → 追加到**同一个组**，不新建组；转视频 → 出现「本集
分镜」组，每 shot 一个 flow_group 横向排布；选中「本集分镜」组点运行
→ 每 shot 一个 run，首帧图不被重复调度。

---

## N4 — document_ref 节点（集内动作固定最新保存版本）

### 4a. 集内推进动作（不调用 finalize）

**`components/episode/EpisodeScriptTab.tsx`**
- CTA「抽取本集资产 →」：直接发送带
  `documentTarget:{ docType:'episode_script', episodeId }` 的
  `assets.extract` 消息，并固定当前保存版本。

**`components/episode/StoryboardTab.tsx`**
- CTA「生成分镜视频 →」：直接发送带
  `documentTarget:{ docType:'storyboard', episodeId }` 的
  `production.storyboard_to_video` 消息，并固定当前保存版本。

文档面板保留版本号与保存冲突提示；集内不显示单独的定稿按钮。

### 4b. document_ref 节点

**新建 `components/nodes/DocumentRefNode.tsx`**
- 只读卡：图标 + 标题 + `v{version}` + 摘要两行（@ref 渲染为 chip）
  + 「打开」按钮。
- 无 handles、无 NodeResizer、不参与运行。
- 漂移提示：当前文档 `version > config.version` 时显示 drift 状态。

**改动**
| 文件 | 改动 |
|---|---|
| `domain/flow-types.ts` | 加 `DocumentRefFlowNodeData` / `DocumentRefFlowNode`，并入 `WorkflowFlowNode` 与 `WorkflowFlowNodeTypes` |
| `react-flow/flow-adapters.ts` | `toFlowNode` 加 `document_ref` 分支；`flowNodeDimensions` 给固定尺寸 |
| `components/WorkflowCanvas.tsx` | `nodeTypes` 注册 `document_ref` |
| `domain/canvas-node-types.ts` | `createWorkflowCanvasNode` 加分支 + `DOCUMENT_REF_NODE_FRAME` |
| `components/CanvasAddMenu.tsx` | **不加**入添加菜单——它只由工作台推进动作产生，用户手动加一个空引用无意义 |
| `domain/selection-run-targets.ts` | 无需改（非可执行类型自然被过滤） |
| `apps/api/.../workflows/graph.ts` | `isExecutableNode` / `isGroupNode` 无需改；确认 `validateFlowGroup` 不会因新类型报错 |

**新建 `features/series-studio/hooks/use-document-ref-node.ts`**
- 监听工作台推进动作成功发送；若当前画布是该集画布，则按
  `docType` upsert document_ref 节点（存在则更新指针与 `version`）；
- 首次落点按 09 篇 §7.4 的版式：doc_ref 行在 `y=0`，section 组区从
  `y=240` 起。
- 模式对齐 `use-story-asset-auto-binding`：**客户端写画布，服务端不写**。

### 测试

- `flow-adapters.spec.ts`：document_ref 投影快照。
- `canvas-graph-validation.spec.ts`：document_ref 节点通过校验；
  带 parentId 时 extent 约束仍生效。
- 新建 `use-document-ref-node` 的纯函数部分（upsert 决策）抽成
  `domain/document-ref-placement.ts` 单独测：
  不存在 → 新建；存在且版本更旧 → 更新 version；存在且同版本 → 不写。
- web 侧补充 CTA 携带 `documentTarget` 且不调用 finalize 的行为断言。

### 验收

集内剧本点「抽取本集资产 →」后，集画布顶部出现固定当前保存版本的
剧本引用卡片；继续对话细调剧本后卡片保留旧版本并显示 drift，再次推进
时更新到新版本，**画布上仍只有一个剧本卡**。

---

## N5 — 画布隔离视图（focus）

### 改动

**`store/canvas-ui-store.ts`**
- state 加 `focusedSectionNodeId: string | undefined`；
- actions 加 `enterSectionFocus(nodeId)` / `exitSectionFocus()`；
- `resetCanvasSession()` 里清空（切画布必须退出 focus）。

**`render/flow-render-store.ts` `hydrateFromDocument`**
- 投影完成后按 09 篇 §6.2 打 `hidden`：scope 内可见，scope 外
  节点与跨界边全部 `hidden: true`。
- `useHydrateFlowRender`（`WorkflowCanvas.tsx:327`）再订阅一次
  `canvas-ui-store` 的 `focusedSectionNodeId`，变化时重新投影。

**`utils/canvas-selection-policy.ts`（关键守卫）**
- 框选、`Cmd-A`、`Delete` 的候选集统一排除 hidden 节点。
  这是 hidden 方案唯一的真实风险：不做守卫，用户在 focus 态全选删除
  会连带删掉画布外的内容。

**`components/CanvasAddMenu.tsx`**
- focus 态按 section.kind 收窄 options：
  `episode_assets` → `image_generation` + `local_upload`；
  `episode_shots` → `video_generation` + `image_generation`。

**`components/nodes/StructuralGroupNodeShell.tsx`**
- section 组在 focus 态作为背景板：隐藏 header 拖拽把手与
  NodeResizer，`draggable: false`。
- 非 focus 态时，section 组 header 上加一个「进入」按钮 →
  `enterSectionFocus`。

**新建 `components/CanvasFocusBreadcrumb.tsx`**
- focus 态时渲染在画布左上：`本集画布 / 本集资产  [退出]`。
- 借鉴 ComfyUI subgraph 的 breadcrumb 返回条（09 篇 §9）。

**`react-flow/canvas-viewport-focus.ts`**
- 进入：`fitView({ nodes: [{ id: sectionNodeId }], padding: 0.1 })`；
- 退出：恢复进入前记录的 viewport。

### 测试

- `flow-render-store.spec.ts`：
  focus 下 scope 内节点无 hidden、scope 外 `hidden: true`、
  跨界边 `hidden: true`、组内边可见；
  退出后全部恢复。
- `canvas-selection-policy` spec：focus 态 select-all 不含 hidden。
- `canvas-viewport-focus.spec.ts`：进入/退出的视口参数。

### 验收

在集画布点「本集资产」组的「进入」→ 只剩资产节点，添加菜单只给图像
与上传；`Cmd-A` + `Delete` 只影响组内；退出后画布完整恢复且视口回到
原处；另开一个浏览器窗口以协作者身份观察，能实时看到 focus 里的
增删改（因为写回走的是同一套 Yjs 命令）。

---

## N6 — 聊天面 surface descriptor + section 面板

### 改动

**新建 `agent-chat/domain/chat-surface.ts`**
- `AgentChatSurface` 类型（09 篇 §8.2）+ 三个预设构造器
  `canvasSurface()` / `stageSurface()` / `sectionSurface(kind, nodeId)`。

**`agent-chat/components/AgentChatComposer.tsx`**
- `surface?: 'canvas' | 'stage'` → `surface: AgentChatSurface`；
  现有的 `surface === 'canvas' && ...` 三处条件改读 descriptor 字段
  （`showChainPicker` / `attachments` / placeholder key）。

**`agent-chat/components/AgentMessageCard.tsx`**
- 同上；`closable` / thread history 也从 descriptor 读。
- **结果卡不动**：`AgentMessageBubble` 按 part 类型分发的逻辑保持
  原样，section 面板自动获得 plan 卡 / 资产卡。

**`series-studio/components/StageChatPanel.tsx`**
- 透传 descriptor；focus 态下用 `sectionSurface(...)`。

**`series-studio/components/episode/EpisodePage.tsx`**
- 资产 tab / 分镜转视频入口切到 focus 画布 + section 聊天面。
- 分镜 tab 的表格保留（它是文档的结构化投影）；点「生成分镜视频」、
  plan 插入完成后**直接切进 shots section 的 focus 画布**。
  表格行 ↔ shot flow_group 是 1:1，`focusCanvasNode` 已有，两个视图
  互跳自然。

**thread**：沿用集级同一个 thread（08 篇 P2）。transcript 加一个按
`chainKey` 的轻过滤条，不拆 thread。

### 测试

- `chat-surface.spec.ts`：三个预设的字段矩阵。
- 现有 agent-chat spec 全绿（画布路由零回归）。

### 验收

资产 focus 画布里的聊天面没有链选择器（只跑 `assets.extract`）、
可以贴参考图；分镜 focus 面板不接受附件；两者的结果卡与今天一致；
`/canvas` 路由的聊天面板行为完全不变。

---

## N7 — 按分镜顺序导出

### 服务端

**`apps/api/src/modules/series/series.routes.ts`**
- `POST /episodes/:id/exports`
  - body：`{ items: [{ mediaObjectId, filename }] }`（有序）
  - 授权：`AccessAuthorizer` 解出 episode 的 owner；再逐个校验
    mediaObject 的读权限（复用
    `collaborationResourceAccess.resolveMediaReadAccount`）
  - 响应：`Content-Type: application/zip` + `Content-Disposition`，
    **流式**写出。

**新建 `apps/api/src/modules/series/episode-export.service.ts`**
- 用 `archiver` 边从 S3 拉边 pipe 到响应流，内存恒定
  （09 篇 §9 调研）。
- 单个对象拉取失败：写一个 `_errors.txt` 进 zip，不中断整包。
- 上限保护：条目数与总字节数上限，超限返回 413。

> 依赖新增 `archiver`（root `catalog`）。若不想引入依赖，退化方案是
> 返回有序的预签名 URL 清单 + 前端逐个下载，但体验差，仅作备选。

### 客户端

**`series-studio/domain/storyboard-join.ts`**
- 复用现有 join，导出「按 shot 顺序的 mediaObjectId 清单」。
  **顺序不存 meta**——现算，避免与细调后的文档漂移。

**section 组工具条 / 分镜 tab**
- 「导出全部视频」按钮：算清单 → POST → 触发下载。
- 未生成的 shot 从清单中剔除并在按钮上标注 `(N/M)`。

**i18n**：`series_studio_export_shots`、`series_studio_export_partial`。

### 测试

- `episode-export.service.test.ts`：顺序、命名（`01_shot-1.mp4`）、
  单个失败不中断、超限 413。
- `storyboard-join.spec.ts`：补「导出清单按 shotNumber 有序、跳过
  未生成」用例。

### 验收

一集全部 shot 生成完成后点「导出全部视频」，得到一个 zip，内部文件
按分镜顺序命名；对话细调分镜表调整顺序后再导出，顺序跟着变。

---

## 验证命令

```bash
bun run i18n:compile     # 改过 messages/*.json 后必须先跑
bun run typecheck        # turbo typecheck（bunx tsc 会漏掉过期的 API 声明）
bun run test
bun run check            # typecheck + test + build，推送前跑
bun run check:boundaries # API 模块边界
```

---

## 风险与备忘

1. **`convertGroupNodeType` 写出非法结构**（N2）。这是本次改动里最容易
   漏且后果最重的一处：`validateWorkflowCanvasGraph` 在 prod 只
   `console.error` 后继续跑，非法结构会静默进 Yjs 文档并同步给协作者。
   守卫 + UI 禁用 + spec 三处都要落。
2. **focus 态的选择守卫**（N5）。不做就会出现「在资产视图里全选删除，
   删掉了整张画布」。
3. **单例 canvas store**（04 篇 §3 遗留）。focus 是 UI store 字段，不
   触碰该约束；但工作台与 `/canvas` 路由仍互斥挂载，不要在集页面同时
   挂两个 CanvasHost。
4. **plan 插入的回归面**（N3）。`planItemsToCanvasInsert` 是画布路由
   与工作台共用的。**不传 section 时的输出必须与今天逐字节一致**，
   spec 里要有这条快照断言。
5. **i18n 键数对齐**。`en.json` 与 `zh-Hans.json` 当前各 1154 键，
   新增必须两边同步，否则 `i18n:compile` 报错。
6. **性能**。section 组不增加节点量级；focus 用 `hidden` 而非卸载，
   节点仍在 store 中，超大画布下可配合现有
   `flow-performance-policy.ts` 的 `onlyRenderVisibleElements` 阈值。
7. **不做的事**见 09 篇 §10，尤其：不把文档编辑器塞进画布节点、
   不做 subgraph、不让服务端写画布。
