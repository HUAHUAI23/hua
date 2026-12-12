# 09 — 画布落点重构：section 组、隔离视图与文档引用

> 导航修订（2026-09-08）：常规进入分集默认打开剧本，阶段完成度只影响状态展示。自由浏览通过 `returnTab` 查询参数携带返回位置：资产 → 资产，分镜视频 → 分镜；其他阶段返回对应标签，无参数时回到剧本。分集自由画布只显示一个“返回工作台”入口；普通画布返回项目列表。列表和相邻集导航清除旧标签，显式标签导航按新入口重新初始化页面。

> 落点与边界修订（2026-09-08，已实现）：资产与分镜 section 创建时避让已有内容，解析旧 section 和插入导致的扩容也会消除 section 间重叠。计划按真实横竖比例计算节点/流程组尺寸，组内列/行间距为 112/96，条目间距为 112/144，行宽上限 2100；自由画布与资产重制共享换行和同级空位查找。
>
> 手工插入由 Yjs 命令上下文的 `focusedSectionNodeId` 限制在当前过滤组，覆盖菜单、素材、连线和聊天计划。组外坐标先限制到组内，再寻找空位；计划内部父子关系保留。自动投影继续遵守显式 section 目标与 `meta.planProjections` 台账。
>
> 拖动子节点接近边缘时，渲染层保留留白并向四个方向扩容，逐级更新内外分组。左/上扩容会补偿兄弟节点的相对坐标，保持其绝对位置；所有受影响帧在松手时一次提交到 Yjs。渲染节点移除原生 `extent/expandParent`，持久文档仍使用 `parentId + extent: parent`，并对 React Flow 内部坐标滞后及结束事件的旧坐标做补偿。浏览器交互回归入口为 `playwright.canvas-ui.config.ts`，使用真实 React Flow、生产拖动处理器与本地 Yjs 文档。

> 状态说明（2026-08-27）：本文的画布分区研究继续保留，但 §7 中基于
> `finalize/finalizedVersion` 的文档落点方案已被当前产品规则取代。总剧本分集、
> 集内抽资产和分镜生成都直接读取最新保存版本，不再要求用户定稿。

> 交互修订（2026-08-28，实施后）：集页面**不再有「流水线 / 画布」视图开关**。
> 四个阶段各自决定自己的界面形态：`剧本` 与 `分镜` 是文档面，`资产` 与
> `分镜视频` **就是画布本身**（钉住的 section 隔离视图 + section 聊天面）。
> 随之落定的四条：
>
> 1. **隔离是钉住的**（`sectionFocusPinned`）。工作台阶段没有「退出隔离」，
>    面包屑与退出按钮只在 `/canvas` 路由出现；集画布全貌走
>    `/canvas/$workflowId`（集页头新增入口）。
> 2. **section 聊天面自动投影 plan**。section 面板里对话是唯一操作面，等
>    用户手点「插入」会让画布空着；幂等由 section 组上的
>    `config.projectedPlanItemKeys` 台账保证（§5.1），插入元素 id 由
>    `projectionId + itemKey` 派生，所以重复投影不产生重复节点。
> 3. **画布不能提供的动作上移到阶段工具条**：资产库栏开关、整组运行
>    （section 组在隔离态是背景板，它自己的工具条够不着）、阶段链动作、
>    按分镜顺序导出。资产库从独立 tab 变成资产阶段的可收起左栏。
> 4. **`document_ref` 是活引用**，不再钉版本、不再显示 drift：卡片读当前
>    文档，`config.version` 只是最后一次投影时的记录。

状态：设计稿 v1（2026-08-27）。本篇修订 04 篇未落地的部分，并新增
三件东西：**section 容器组**、**画布隔离视图（focus）**、**document_ref
文档引用节点**。04 篇的立场（画布是承载层）不变，本篇是它的兑现方案。

读者：本仓库工程实现者。落地步骤见 `10-implementation-plan-v2.md`。

---

## 1. 为什么要这一篇

M1–M5 已交付，但实测下来流水线与画布是**两套东西**：

| 阶段 | 产物 | 现在落在哪 | 应该落在哪 |
|---|---|---|---|
| 剧本规范化 | master_script | 项目级文档 | 项目级文档（不变） |
| 定稿分集 | episodes | 每集一张画布 | 每集一张画布（不变） |
| 集内剧本 | episode_script | 服务端文档 | 文档 **+ 集画布上一个引用节点** |
| 抽资产 | 图像节点 | **散落在画布上，无身份** | 集画布的 `资产 section 组` |
| 分镜表 | storyboard | 服务端文档 | 文档 **+ 集画布上一个引用节点** |
| 分镜转视频 | 视频节点 | **散落在画布上，无身份** | 集画布的 `分镜 section 组` |

根因有两个，都能在代码里指出来：

**根因 A — 编译器不产跨 item 的容器。**
`PlanGroupSchema` 的 `group` 只作用于**单个 PlanItem**
（`compile-asset-image-plan.ts:139` 每个资产一个 `flow_group`）。
04 篇 §1 画的 `[node_group: 本集资产]` 这个跨 item 的外层容器，
编译器不产、`plan-graph-to-canvas.ts` 也不建，从来没有实现过。
于是插进画布的是一堆无身份的散节点，工作台无从做「这一组一键运行 /
按顺序导出 / 只看这一组」。

**根因 B — 文档产物在画布上没有落点。**
`document_ref` 节点在 04 篇 §5 被排为 M6 可选，至今未实现
（全仓 `grep document_ref` 零命中）。剧本与分镜表生成或推进后，集画布上
没有任何东西证明它们存在。

---

## 2. 新增立场

延续 README §3 的编号。

**S6 — 落点按产物形态选容器，产物身份一律进画布。**

- 资产与视频的产物**本身就是画布原生对象**：要跑、要连边、要当别的
  节点的输入。它们必须在画布里，否则要重造一套运行与连边 UI。
- 剧本与分镜表的产物是**文档**。它对画布的唯一价值是「存在证明 +
  入口 + 溯源」，一个只读引用节点即满足。

因此四个阶段落成两种模式：

| 阶段 | 编辑面 | 画布落点 |
|---|---|---|
| 剧本（集内） | 工作台文档面板 | `document_ref(episode_script)` |
| 资产抽取 | **focus 画布** + section 聊天面 | `node_group(section: episode_assets)` |
| 分镜表 | 工作台文档面板 + 分镜表 | `document_ref(storyboard)` |
| 分镜转视频 | **focus 画布** + section 聊天面 | `node_group(section: episode_shots)` |

一集画布读下来就是完整台账：

```text
[doc_ref 本集剧本 · v7 已保存]      [doc_ref 分镜表 · v3 已保存]

[node_group「本集资产」section:episode_assets]
   [img 小红]  [img 城堡]  [flow_group「小红三视图」[img→img→img]]  ...

[node_group「本集分镜」section:episode_shots]
   [flow_group shot1 [img 首帧 → video]]  [flow_group shot2 [...]]  ...
```

**S7 — 三层身份，各有唯一 SSOT。**

| 层 | 实体 | SSOT | 投影 |
|---|---|---|---|
| 项目 | `projects` + `master_script` | 服务端 | 项目页画布网格、工作台阶段 1 |
| 集 | `episodes`（1:1 `workflows`） | `episodes.title` | `workflow.name`、时间轴卡、集页标题 |
| section | `node_group.config.section` | 画布 Yjs | 资产 tab / 分镜 tab 的列表投影 |

总剧本**不落画布**：它是项目级的（`scope: project`，无 `episodeId`），
没有对应画布；它的产物是「分集」，而分集的落点就是每集一张画布——
已经落了。硬塞进第 1 集画布会造出「第 1 集画布里有个与第 1 集无关的
节点」。

---

## 3. 集与画布的身份和命名

### 3.1 现状与缺陷

`episodes.workflowId` 与画布 1:1（`episode.schemas.ts`，注释即
「One canvas per episode; created empty on the server」）。画布名在
创建时由 `EpisodesService.canvasName()` 生成：

```ts
// episodes.service.ts
private canvasName(episodeNumber: number, title: string): string {
  return `E${episodeNumber} · ${title}`.slice(0, MAX_CANVAS_NAME_CHARS)
}
```

**缺陷**：这个名字**只在创建时写一次**。

- `updateEpisode()` 改 `episodes.title`，**不改 workflow.name** →
  时间轴显示新名，项目页画布卡显示旧名。
- 项目页 `PATCH /workflows/:id` 改 workflow.name，**不回写
  episodes.title** → 反向漂移。

用户在项目页看到的画布网格，和在工作台看到的分集时间轴，是同一批
东西的两种呈现，名字必须一致。

### 3.2 设计：episodes.title 是 SSOT，workflow.name 是投影

```text
episodes.title  ──(派生 `E{n} · {title}`)──▶  workflows.name
     ▲                                              │
     └──────────(项目页重命名回写)───────────────────┘
```

**规则**

1. `EpisodesService.updateEpisode()` 在改 title 后，调用
   canvasFactory 端口重命名画布。方向与创建一致（series → workflows
   经注入端口），不引入 workflows → series 的反向依赖。
2. 端口扩一个方法（`dependencies.ts` 里现有的 `createEpisodeCanvas`
   旁边）：

   ```ts
   interface EpisodeCanvasFactory {
     createEpisodeCanvas(accountId, projectId, name): Promise<{ workflowId: string }>
     renameEpisodeCanvas(accountId, workflowId, name): Promise<void>   // 新增
   }
   ```

3. 重命名不是事务性的（两个 repository）。约定：**先改 episode，再改
   画布名**；画布重命名失败只记日志不回滚——名字漂移是可自愈的
   （下次改名或后台对账修正），而回滚会让用户的改名凭空消失。
4. **项目页对「集画布」的重命名走回 `PATCH /episodes/:id`**，不走
   `PATCH /workflows/:id`。判定在客户端做：项目详情已经能列出该项目
   的 episodes（`listEpisodes(projectId)`），按 `workflowId` join 即可，
   **不需要改 `WorkflowSummarySchema`**。
5. 项目页画布卡对集画布加一个 `第 N 集` 徽标，并在卡菜单里多一个
   「在工作台中打开」（跳 `/studio/$projectId/$episodeId`）。默认点击
   仍进 `/canvas/$workflowId`——画布就是画布，这是 S1 的立场。

### 3.3 集号与画布顺序

`episodeNumber` 是集的序，画布网格按项目自己的排序（现有拖拽排序）。
两者**不强制同步**：用户可以在项目页把某集画布拖到别处。集号只在
工作台时间轴里有意义。名字里带 `E{n}` 前缀已经足够表达顺序。

---

## 4. 组语义：不对称嵌套不变量

### 4.1 规则

section 组要能容纳「每资产一个 flow_group」「每 shot 一个 flow_group」，
因此需要一层嵌套。但嵌套必须是**不对称**的：

```text
合法父子边（穷举）
  root        → node_group      容器组永远顶层
  root        → flow_group      独立流程组（现状）
  node_group  → flow_group      ← 唯一新增
  node_group  → 叶子节点        （现状）
  flow_group  → 叶子节点        （现状）

非法
  flow_group  → 任何 group      流程组是严格的执行 scope，不装容器
  node_group  → node_group      容器不套容器
```

一句话：**流程组严格不可嵌套；容器组可容纳流程组。**

放在 contracts 里作为唯一真值来源，让校验 / 拖拽 / 转换 / plan 插入
四处共用：

```ts
// packages/contracts/src/modules/canvas/group-conversion.ts
export const canParentWorkflowGroup = (
  childType: WorkflowNodeType,
  parentType: WorkflowNodeType | undefined,
): boolean => {
  if (!isWorkflowGroupNodeType(childType)) return true      // 叶子随便挂
  if (parentType === undefined) return true                 // 组可在顶层
  return childType === 'flow_group' && parentType === 'node_group'
}
```

### 4.2 这条规则的业界依据

这不是妥协，是节点编辑器的标准分层：

| 系统 | 纯视觉容器 | 执行/封装单元 |
|---|---|---|
| Blender | **Frame** — 官方描述「visual containers... don't contribute or restrict any functionality of the node tree」 | **Node Group** — 有 IO 接口、可复用 |
| Unreal Blueprint | **Comment box**（按 C 框住选区，纯组织） | **Collapsed Graph**（有输入输出的子图） |
| ComfyUI | Group（框选/整体移动） | **Subgraph**（1.24+，进入编辑 + breadcrumb） |
| 本仓库 | **node_group**（+ section meta） | **flow_group**（run scope） |

共性：**视觉容器可以套执行单元，执行单元不套任何东西**。Blender 的
Frame 可以框住 Node Group，反过来 Node Group 内部是独立 node tree。

### 4.3 底层已经是嵌套安全的（已验证）

放开这条规则的代价远比看起来小，因为几何、执行、重挂三条链路本来
就是按 parentId 链写的：

| 机制 | 位置 | 状态 |
|---|---|---|
| 运行 scope 解析 | `apps/api/.../workflows/graph.ts` `isDescendantOf` / `findNearestFlowGroupId` | 沿 parentId 链任意深度，**已正确** |
| 组几何自适应 | `group-graph-commands.ts:194` `fitGroupsToChildren` | 已按 `nodeDepth` 从深到浅处理，**为嵌套写的** |
| 绝对坐标 | `getAbsoluteWorkflowNodePosition` / `parentChain` | 递归，**已正确** |
| 解组 | `workflow-yjs-commands.ts:391` `ungroupGraphNode` | 已处理 `groupNode.parentId`（子节点重挂到祖父），**已正确** |
| 子流程渲染 | React Flow v12 `parentId` | 原生支持任意层 |

**已验证 — 一键运行整组零代码。** 对 `node_group > flow_group >
[首帧图 → 视频]` 结构直接跑现有 `compileSelectionRunTargets`：

```text
选中 section        → ['vid1','vid2']    每 shot 一个 target，不是每节点一个
选中内层 shot1      → ['shot1']          单独跑某一镜仍是整组语义
section + shot1     → ['shot1','vid2']   不重复调度
资产组（多变体 flow_group + 单图散节点）→ ['ref','solo']
4 pass / 0 fail
```

机制：`compileSelectionRunTargets` 把 node_group 展开成可执行后代，
video 节点的 upstream closure 吃掉同组首帧图（`redundantUpstreamIds`），
服务端 `resolveRunTarget` 再各自 resolve 回自己的 flow_group scope。

**已验证 — 唯一拦路的是一行校验。** 同一结构喂给
`collectWorkflowCanvasGraphViolations`：

```text
[ "Workflow group node shot1 must be top-level; nested groups are not supported." ]
```

### 4.4 要改的四处策略 + 一个陷阱

| 位置 | 改动 |
|---|---|
| `canvas-graph-validation.ts:48` | 「group 不能有 parent」→ `canParentWorkflowGroup(...)` |
| `group-graph-commands.ts:322` `canAttachNodeToGroup` | `if (isWorkflowGroupNode(node)) return false` → 同一判定；**保留**下一行的环路守卫 |
| `group-graph-commands.ts:23` | `canCreateNestedWorkflowGroup` 布尔删除，语义已被函数取代 |
| `group-attach-policy.ts:43` | 现在对 group 节点直接 `return undefined`；改为 flow_group 拖拽时候选只保留 node_group |

**陷阱 —— `convertGroupNodeType`（`workflow-yjs-commands.ts:438`）。**
`convertWorkflowGroupNodeType` 完全没有结构校验。放开嵌套后它有两个
方向会把 Yjs 文档直接写成非法态：

- 含 flow_group 子组的 section 组 → 转 flow_group ⇒ `flow_group > flow_group`
- section 里的 flow_group → 转 node_group ⇒ `node_group > node_group`

而 `validateWorkflowCanvasGraph` 在 prod 只 `console.error` 后继续跑。
必须在 `convertGroupNodeType` 前置守卫，并让
`StructuralGroupNodeShell` 的转换按钮相应禁用（带 tooltip 说明）。

**React Flow 硬约束 —— parent 必须排在 children 之前**（官方文档：
「it is critical that parent nodes appear before their children in the
nodes array」）。depth-1 时插入顺序天然满足，depth-2 不再天然。
在投影入口补一次稳定拓扑排序即可，纯前端，不改 Yjs 语义。

---

## 5. section 容器组

### 5.1 合约

**不新增节点类型。** `node_group` 已经是纯结构容器（不执行、不参与
DAG、可容纳子节点），行为与所需的「UI 节点」完全一致。新增节点类型
要波及 6 处判别联合（contracts schema、`flow-types.ts`、
`flow-adapters.ts`、`nodeTypes` map、`CanvasAddMenu`、
`group-conversion`，以及 API `graph.ts` 的 `isGroupNode`），换来的行为
却一模一样。加一个判别字段是零破坏的：

```ts
// packages/contracts/src/modules/canvas/canvas.schemas.ts
export const CanvasSectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('episode_assets'), episodeId: z.string().min(1) }),
  z.object({ kind: z.literal('episode_shots'),  episodeId: z.string().min(1) }),
])

export const NodeGroupNodeConfigSchema = z.object({
  note: z.string().optional(),
  /** Marks this group as a pipeline stage's output container. */
  section: CanvasSectionSchema.optional(),
})
```

### 5.2 唯一性与追加

**每集每种 kind 至多一个 section 组。** 第二次抽资产往同一组追加，
不新建组。理由：

- 「一键运行整组」「按顺序导出」的含义必须明确，两个「本集资产」组
  会让这两个动作无所适从。
- 与 03 篇的 append-only 分集语义一致。

这修订 04 篇 §2.4「同 shotRef 的旧组不删除，新组插在下方」——那条
针对的是**每 shot 的 flow_group**，仍然成立；section 组是它们外面的
容器，唯一。

解析函数（纯函数，可测）：

```ts
// features/workflow-canvas/domain/canvas-sections.ts（新）
export const findSectionGroup = (
  nodes: readonly WorkflowCanvasNode[],
  section: CanvasSection,
): NodeGroupCanvasNode | undefined
```

命中规则：`nodeType === 'node_group' && config.section?.kind === kind
&& config.section.episodeId === episodeId`。多个命中时取
`nodeOrder` 最靠前的一个（确定性），并在 dev 下 `console.warn`。

**用户删掉了 section 组怎么办？** 重建。这是自由创作层的立场
（04 篇 §2「文档漂移不能让画布失效」）：工作台按 section 查不到组就
新建一个，历史节点留在原地不迁移。

### 5.3 插入链路

现有链路（不变）：

```text
AgentPlanCard → useInsertPlanItems → planItemsToCanvasInsert
              → canvasStore.insertPlanSubgraph（一次 Yjs 事务、一步 undo）
```

新增的只有「归属」一步，全部在客户端：

```ts
// use-insert-plan.ts
const sectionNodeId = ensureSectionGroup(section)   // 查不到就在同一事务里建
const conversion = planItemsToCanvasInsert(selected, nodes, { sectionNodeId })
```

`planItemsToCanvasInsert` 的改动：

1. 收到 `sectionNodeId` 时，item 的顶层节点/组挂 `parentId = sectionNodeId`
   + `extent: 'parent'`，坐标转成相对 section 的。
2. 布局原点从「画布内容右侧」（`bounds.right + INSERT_MARGIN_X`）改成
   「section 组内已有子节点的下一个空位」。
3. `isShotSequence` 的横向时序布局保持不变，只是基准点变成 section 内。
4. 插入后对 section 组跑一次 `fitGroupsToChildren`，让框自适应。

**服务端零改动。** 编译器不需要知道 section 的存在——归属是画布侧
的事，符合「服务器永不写画布内容」。

### 5.4 一键运行与顺序导出

**一键运行**：选中 section 组 → 现有 `compileSelectionRunTargets` →
现有 `onRunSelection`。§4.3 已验证。UI 上把
`StructuralGroupNodeShell` 现有的 Play 按钮在 section 组上换个标签
（「运行本组 (N)」）即可。

**按分镜顺序导出**：

- **顺序不存 meta。** section 的 meta 只有 `{ kind, episodeId }`。
  顺序 = storyboard 文档 parse 出的 shot 顺序，节点靠 `shotRef.shotId`
  join——`storyboard-join.ts` 已经在做这件事，导出复用它。
  存顺序会与文档细调后的真实顺序漂移。
- **传输**：现在只有 `GET /media-objects/:id/content`（302 到预签名
  URL）。浏览器不允许一次触发 N 个下载，前端 zip 对几十个 8s 视频会
  OOM。采用**服务端流式打包**：边从 S3 拉边写 response，内存恒定
  （见 §9 调研）。
- 端点：`POST /episodes/:id/exports`，body 给 mediaObjectId 有序清单
  （客户端算好顺序，服务端只负责按序打包 + 校验每个对象的读权限），
  文件名 `01_shot-1.mp4`。

---

## 6. 画布隔离视图（focus）

### 6.1 形态

进入资产阶段或分镜转视频阶段时，画布进入 **focus 态**：只渲染该
section 组及其后代，其余全部隐藏；添加菜单按 section 类型收窄；
顶部一条 breadcrumb 显示「本集画布 / 本集资产」，点击退出回全画布。

这是 **isolation 模式**（Illustrator 隔离模式、Figma frame 聚焦），
**不是 subgraph**（ComfyUI/Blender/UE 那种独立子图 + IO 端口）。
区别是决定性的：

| | isolation | subgraph |
|---|---|---|
| 数据 | 同一份文档，只过滤渲染 | 子图是独立图，有 IO 契约 |
| 协作 | 协作者在全局视图实时看到 focus 里的操作 | 需要子文档同步协议 |
| 成本 | 一个投影过滤器 | 端口契约 + 复用实例 + 嵌套栈 |

我们要的是前者。后者会把「同一块画布的两种视图」退化成「两份数据」，
正是 README S2 要避免的。

### 6.2 实现：用 React Flow 内建的 `hidden`

节点与边都有内建 `hidden` 布尔，官方性能篇就是拿它做折叠分支的。
相比「过滤 nodes 数组」：

- section 组与子节点的 parentId 链完整保留 → 不需要换算绝对坐标，
  也不会因为父节点缺席而算错位置；
- `measured` 尺寸保留 → 退出 focus 不重新测量、不闪；
- 不需要操心 parent-before-child 顺序；
- 边同样有 `hidden`，跨界边直接隐藏。

**唯一接线点**是投影漏斗。`WorkflowCanvas.tsx:327 useHydrateFlowRender()`
是全仓唯一一处把 canvas store 灌进渲染 store 的地方：

```text
useCanvasStore.nodes/edges
  → flowRenderStore.hydrateFromDocument({ nodes, edges, selectedNodeIds })
  → flowNodes/flowEdges → <ReactFlow>
```

在 `hydrateFromDocument` 投影完成后加：

```ts
const focus = useCanvasUiStore.getState().focusedSectionNodeId
if (focus) {
  const inScope = collectSubtreeIds(nodes, focus)   // 含 section 自身
  flowNodes = flowNodes.map((n) => inScope.has(n.id) ? n : { ...n, hidden: true })
  flowEdges = flowEdges.map((e) =>
    inScope.has(e.source) && inScope.has(e.target) ? e : { ...e, hidden: true })
}
```

进入：`fitView({ nodes: [{ id: sectionNodeId }], padding: 0.1 })`
（官方支持只传 `{id}`）。退出：清标志位后 `fitView` 回原视口，
复用 `react-flow/canvas-viewport-focus.ts` 现有的视口动画。

### 6.3 必须处理的三件事

1. **选择守卫（唯一真风险）。** `hidden` 只影响渲染，节点仍在 store
   里。框选 / `Cmd-A` / `Delete` 必须显式排除 hidden 节点，否则用户
   在 focus 态全选删除会连带删掉画布外的内容。落在
   `utils/canvas-selection-policy.ts`，并补一条 spec。
2. **添加菜单收窄。** `CanvasAddMenu` 的 options 按 section.kind 过滤：
   `episode_assets` → `image_generation` + `local_upload`；
   `episode_shots` → `video_generation`（+ `image_generation` 作首帧）。
   该组件已经在按上下文过滤 options，加一个维度。
3. **section 组自身的 chrome。** focus 态下它是背景板：隐藏 header
   拖拽把手与 NodeResizer，禁用拖动，避免用户把「正在看的这个框」
   拖走。

### 6.4 写回语义不变

focus 只发生在投影层。拖拽、新增、删除、运行全部走同一套 Yjs
commands 与 run 端点。**`compileSelectionRunTargets` 读的是
`useCanvasStore.nodes`（全量文档）而非 flowNodes**，所以 focus 态下
「运行选区」的语义与全画布一致——这是正确的，不要改。

单例 canvas store 不受影响：focus 是 `canvas-ui-store` 的一个字段，
与 CanvasHost 互斥挂载的约束无关。

---

## 7. `document_ref` 节点

### 7.1 为什么是引用而不是副本

**不要用 `text` 节点存正文副本。** `TextNodeConfigSchema` 是 Yjs 里
的裸字符串，复制一份进去有三个问题：

1. 文档改了画布不跟 → 两个真值来源；
2. 每集两万字 × 每次推进一个节点 → Yjs 文档膨胀（`story_documents`
   上限 500 000 字符）；
3. 违反 S5 的所有权划分（documents 服务端写，画布客户端写）。

正确形态是 **transclusion（按引用嵌入）**：存指针，渲染时取内容。
这是 Notion sync block / Obsidian block reference / TiddlyWiki
transclusion 的同一套模型——「资源只存一份，在多处按引用复用」
（见 §9 调研）。

```ts
// canvas.schemas.ts
export const DocumentRefNodeConfigSchema = z.object({
  documentId: z.string().min(1),
  docType: StoryDocumentTypeSchema,        // episode_script | storyboard
  /** The saved version pinned when advancing the next stage. */
  version: z.number().int().positive(),
})
```

新增节点类型 `document_ref`：非执行、无 media slots、无 handles，
与 `local_upload` 同类。这个**值得**新增类型——渲染、语义、config
全是新的，没有可复用的现存类型（与 section 组的情况正好相反）。

### 7.2 触发时机：推进下一阶段时固定最新保存版本

总剧本的分集动作仍可使用既有的 `finalizedVersion` 兼容字段；集内剧本和
分镜表不要求单独定稿。资产抽取和分镜转视频始终读取动作发生时的最新
保存版本，CTA 发送普通 chat message，并携带对应的 `documentTarget`：

| CTA | 语义 |
|---|---|
| 「抽取本集资产 →」 | 固定当前 `episode_script.version` → 发 `assets.extract` |
| 「生成分镜视频 →」 | 固定当前 `storyboard.version` → 发 `production.storyboard_to_video` |

**不要选「每次落库都更新节点」**：文档是反复对话逐版逼近的
（03 篇 §2），每回一版就动一次画布会让画布变成噪音源。

### 7.3 落点规则

- **每集每种 docType 至多一个节点**，按 `docType` upsert：再次推进
  只更新 `version`，不堆新节点。与 section 组的唯一性规则一致。
- 写入方：**客户端**。推进 CTA 成功发送后，在本集画布 upsert 当前版本。
  服务端不写画布，与 `use-story-asset-auto-binding` 同一模式。
- 卡片渲染：标题、`v{version}`、正文摘要（@ref 渲染为 chip）、
  「打开」按钮跳工作台对应 tab。
- **漂移提示**：画布节点保留被固定的版本，文档查询返回更新版本时显示
  `document.version > ref.version` 的 drift 提示。

### 7.4 布局

`plan-graph-to-canvas.ts` 的插入原点是 `bounds.right + INSERT_MARGIN_X`
（「永远往右铺」）。doc_ref 若放左上角会把后续 plan 插入越推越右。

约定集画布的固定版式：

```text
y = 0     doc_ref 行（横向排列，固定高度）
y = 240   section 组区（垂直堆叠，每个组内部自己布局）
```

section 组的布局基准从 doc_ref 行**下方**起算，不参与「往右推」的流。
用户后续自由拖动不受限制——这只是首次落点的默认值。

---

## 8. 聊天面：surface descriptor

### 8.1 现状比预期好

- `AgentMessageCard` / `AgentChatComposer` 已有
  `surface: 'canvas' | 'stage'`，`'stage'` 会剥掉 thread 切换、链选择
  器、画布资源与设置入口，并换 placeholder。
- **结果卡按 part 类型分发，不按面板分发**
  （`AgentMessageBubble.tsx:230-285`）：`document` → 文稿卡、
  `plan` → PlanCard、`asset_changes` → 资产卡、`episode_changes` →
  分集卡。资产抽取与分镜转视频的结果呈现**已经写好了**，换面板照样
  渲染。
- `stageBinding` 已把 documentTarget 作为上下文传入。

### 8.2 设计：把 `surface` 从枚举升成 descriptor

两个 section 面板彼此也不同（资产面板要能贴参考图、CTA 是「补一个
资产」；分镜面板不需要附件、CTA 是「编译未生成的镜」）。继续加枚举
值会让 `AgentChatComposer` 里现有的 `surface === 'canvas' && ...`
裂变成三路条件。

```ts
// features/workflow-canvas/agent-chat/domain/chat-surface.ts（新）
export interface AgentChatSurface {
  kind: 'canvas' | 'stage' | 'section'
  /** section: the only chain this panel runs; no picker is shown. */
  chainKey?: ChainKey
  /** section: where an inserted plan lands. */
  sectionNodeId?: string
  attachments: 'any' | 'images' | 'none'
  showChainPicker: boolean
  showThreadHistory: boolean
}
```

**红线：不为这两层新开 AI 通道。** README S3 是固定决策——一切走
chat thread + chain runtime。定制只发生在「呈现 + 输入约束」层，
`useStageAction`「按钮 = 一条预置消息」的路径原样复用（其注释：
*"The button is a preset, never a private channel."*）。

### 8.3 thread 归属

focus 画布里的聊天面**沿用集级同一个 thread**，与 08 篇 P2 一致
（「历史都在一起」）。代价是 transcript 里剧本讨论与资产讨论混排，
用一个按 `chainKey` 的轻过滤条解决，不拆 thread——否则一集会散成
四条会话，「这个资产当初为什么这么抽」要跨会话翻。

---

## 9. 相关技术调研

**容器 vs 执行单元的分层**（支撑 §4.1）
- [Blender Frame Node](https://docs.blender.org/manual/en/latest/interface/controls/nodes/types/layout/frame.html)：
  frames 是「visual containers to hold nodes within the editor」，
  明确「don't contribute or restrict any functionality of the node tree」。
- [Blender Node Groups](http://builder.openhmd.net/blender-hmd-viewport-temp/compositing/types/groups.html)：
  封装 + 可复用，与 frame 是两个正交概念。
- [Unreal: Comments](https://dev.epicgames.com/documentation/unreal-engine/comments-in-unreal-engine)
  / [Managing complexity in Blueprints](https://www.unrealengine.com/de/blog/managing-complexity-in-blueprints)：
  comment box 纯组织；collapsed graph 才有 IO 与层级。

**隔离视图 vs 子图**（支撑 §6.1）
- [ComfyUI Subgraph](https://docs.comfy.org/interface/features/subgraph)
  / [官方发布](https://blog.comfy.org/p/subgraph-official-release)：
  1.24+ 提供进入编辑 + breadcrumb 导航 + 嵌套栈。可借鉴的是
  **breadcrumb 返回条**，不借鉴其独立子图数据模型。
- [React Flow — Sub Flows](https://reactflow.dev/learn/layouting/sub-flows)：
  `parentId` 任意层嵌套；明确要求 parent 排在 children 之前。
- [React Flow — Parent/Child Relation 示例](https://reactflow.dev/examples/grouping/parent-child-relation)：
  拖拽动态挂载/卸载 + 绝对↔相对坐标换算，与
  `group-attach-policy.ts` 现有实现同构。
- [React Flow — Performance](https://reactflow.dev/learn/advanced-use/performance)：
  `hidden` 的官方用法（折叠分支）。

**按引用嵌入而非复制**（支撑 §7.1）
- [Transclusion（Wikipedia）](https://en.wikipedia.org/wiki/Transclusion)
  与 [Single source of truth](https://en.wikipedia.org/wiki/Single_source_of_truth)：
  「资源只存一份，在多处按引用复用；更新自动反映到所有引用处」。
- [Obsidian block reference 讨论](https://forum.obsidian.md/t/block-reference/674)：
  block 级引用保持单一真值来源的实践与代价（过度 transclusion 会让
  内容脱离上下文难读）——对应我们只在**集画布**引用**本集**文档，
  不做跨集引用。

**流式打包导出**（支撑 §5.4）
- [Streaming and Bundling S3 Files with Node.js Streams + AWS SDK v3](https://medium.com/@efagenevalentine/streaming-and-bundling-s3-files-efficiently-with-node-js-and-aws-sdk-v3-e8076f257be6)
- [Zip files on S3 with Lambda and Node](https://dev.to/lineup-ninja/zip-files-on-s3-with-aws-lambda-and-node-1nm1)
- [archiver vs yazl 对比](https://npm-compare.com/adm-zip,archiver,node-zip,yauzl,yazl,zip-lib)：
  `archiver` 分块处理适合 web server/API 流式响应；`yazl` 更轻，
  适合只需基础 zip 的场景。本仓库建议 `archiver`（直接 pipe 到 Hono
  的 response stream）。

---

## 10. 明确不做

- **不做画布内表格/时间轴节点**；不做 shot 专用节点类型
  （`video_generation` + `shotRef` 足够）。
- **不把文档编辑器塞进画布节点**。两万字剧本需要整宽可读列、章节
  折叠、版本下拉、只读锁；画布节点是固定框 + pan/zoom 语境。若将来
  要「在画布里编辑剧本」，正确做法是**双击 doc_ref 打开同一个全屏
  文档面板**——节点是入口，编辑面不变。因此现在这条路将来也不浪费。
- **不做 subgraph**（独立子图 + IO 端口 + 复用实例）。
- **不让服务器写画布内容**；plan 与 section 归属全部客户端。
- **不给 section / shotRef 做画布级一致性校验或级联删除**。用户删组
  就重建，删节点就当没有——自由创作层不惩罚用户。
- **不为 section 面板新开 AI 通道**。
- **不在 v1 支持画布里出现两个同 kind 的 section 组**（解析取第一个 +
  dev warn，不做合并 UI）。
