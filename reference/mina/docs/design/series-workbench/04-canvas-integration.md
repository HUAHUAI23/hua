> **更新**：镜头 ↔ 视频节点的关联已改为画布级 `shotBindings`，节点只保留来源 `origin`，见 [11-shot-bindings.md](11-shot-bindings.md)。下文的 `shotRef` 描述为历史设计。

# 04 — 画布重构清单

回答两个问题：画布要做哪些升级；分镜表如何在画布呈现。
指导立场（README S2）：**画布是承载层，工作台是投影**。凡是「时间轴」
「阶段」「表格」这类流程形态都留在工作台 UI，不进 Yjs——画布只多
两样东西：绑定元数据（shotRef / assetBinding）和一个可选的文档展示
节点。

## 1. 一集在画布上的形态

`production.storyboard_to_video` 插入后，一集画布长这样（全部由现有
机制承载）：

```text
[document_ref: 本集剧本]   [document_ref: 分镜表]        ← M6 可选节点
[node_group: 本集资产]                                    ← extract 链投放的图像节点
  [img: 小红·三视图(assetBinding)] [img: 城堡废墟] ...
[flow_group: Shot 1 (shotRef)]  [flow_group: Shot 2 (shotRef)]  ...  ← 横向时序排布
  [img: 首帧(可选)] → [video: shotRef]
```

- **每 shot 一个 `flow_group`**：现有容器，天然获得组内 DAG 执行
  （首帧图 → 视频）与整组运行；group config 与 video 节点 config 均带
  `shotRef`（组给分镜表定位用，节点给运行事实 join 用）。
- **不新增 timeline/episode 容器节点**。集与画布是 1:1（episodes.workflow_id），
  「这是第几集」是画布外部的事实；组间顺序即 shotNumber 顺序，由插入
  布局表达。

## 2. 合约与插入链路升级（M3）

1. `VideoGenerationNodeConfigSchema` / `FlowGroupNodeConfigSchema`
   += `shotRef?`（02 篇）。普通画布用户不感知；validateCanvas 不校验
   shotRef 指向（文档漂移不能让画布失效——自由层原则）。
2. `PlanNode(video)` / `PlanGroup` += `shotRef?`；
   `plan-graph-to-canvas.ts` 把 shotRef 写进节点/组 data；
   `insertPlanSubgraph` 不变（仍是一次 Yjs 事务、一步 undo）。
3. **顺序布局**：现有插入布局按网格铺开；storyboard plan（items 带
   shotRef 且连续）改用「每 shot 一列、按 shotNumber 横向排」的时序
   布局，读起来就是一条分镜带。纯 `plan-graph-to-canvas` 内的布局
   策略函数，不引入新机制。
4. **重复插入语义**：再次生成分镜视频并插入时，同 shotRef 的旧组不
   删除（自由层不丢东西），新组插在下方；分镜表 join 取「最新绑定」
  （按节点创建序）。旧组的清理是用户在画布上的自由操作。

## 3. 画布运行时的复用重构（M3，工作台的地基）

现状：`WorkflowCanvasPage` 把「页面 chrome + Yjs sync + store 生命周期
+ 事件流 + React Flow 渲染」耦在一个路由组件里。工作台集页面需要同一
运行时但不同 chrome。拆分：

```text
features/workflow-canvas/host/CanvasHost.tsx（新）
  职责：useWorkflowYjsSync + useWorkflowEventStream + store 生命周期
        + useStoryAssetAutoBinding + <WorkflowCanvas/> 渲染
  Props：workflowId、chrome 开关（头部/返回链接/保存 pill 由调用方渲染）
WorkflowCanvasPage = 全屏 chrome + CanvasHost（现有路由不变）
工作台集页面    = 工作台 chrome + CanvasHost（画布 tab）
```

约束：canvas store 是模块级单例，同一时刻只挂一个 CanvasHost。
工作台集页面与 `/canvas/$workflowId` 是不同路由，天然互斥；集页面内
四个 tab 共享同一次挂载（切 tab 不重连 Yjs）——这是「点分镜行 →
定位视频表单」能直接用 store 的前提。

新增 store action：

```ts
focusNode(nodeId): void   // 选中 + setCenter 视口动画（React Flow API）
```

分镜表行点击 = `focusNode(boundNodeId)`；表单联动零新代码——选中
节点后现有 composer（`ComposerContext kind:'node'`）就是那个视频表单。

## 4. 资产重制走画布节点路径（已决策，M5）

「重新制作某资产」不走 standalone 任务，而是**在当前集画布插入一个
图像节点并运行**——与 `assets.extract` 首次投放完全同一条机制：

```text
资产卡表单提交
  → 客户端在本集画布插入 image 节点（taskDraft = 表单值，
    config.assetBinding = { storyAssetId, role, isPrimary? }，
    归入本集「资产」node_group，无组则创建）
  → 现有 isolated-node run 端点运行
  → 现有 use-story-asset-auto-binding 任务成功自动回绑、清 binding
  → PATCH production_recipe 快照
```

收益：画布完整记录每次制作（统一「生成都发生在画布上」的心智模型），
协作者经 Yjs 免费看到进度；工程上删除了「standalone 任务 + 手动回绑」
这条本要新建的路径，auto-binding hook 无需下沉改造。

节点归属规则：插进**当前所在集**的画布（第 2 集重做小红，节点落第
2 集画布，不动第 1 集）。堆积由用户画布自由清理。无画布挂载的入口
（如项目级资产全页）v1 不提供重制，只做浏览与管理，重制引导进集页。

## 5. `document_ref` 节点（M6，可选）

只读文档卡节点：`config = { documentId }`，渲染 story_document 的
标题 + 版本 + 正文摘要（@ref 渲染为 chip），点击跳工作台对应 tab。
非执行、无 media slots（与 local_upload 同类）。价值：满足「一集的
全部内容可以用画布承载展示」的完整性——剧本与分镜表也能出现在画布
上。风险低（纯展示），但非闭环必需，故排最后。

## 6. 明确不做

- 不做画布内表格/时间轴节点；不做 shot 专用节点类型（video + shotRef 足够）。
- 不让服务器写画布内容；plan 插入仍全部客户端。
- 不给 shotRef 做画布级一致性校验或级联删除。
- 不改 Yjs 所有权、房间协议、group 执行语义。
