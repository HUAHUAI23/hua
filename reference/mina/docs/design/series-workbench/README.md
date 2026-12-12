# 长剧工作台（Series Workbench）设计

状态：讨论稿 v1（2026-08-26）。目标读者：本仓库工程实现者。
本目录是「剧本规范化 → 风格绑定 → 分集 → 资产抽取/生成 → 分镜表 → 分镜转视频」
流水线工作台的整体工程设计。V1/V2 agent 架构见
`docs/design/agent-collaboration/`；本设计不推翻其中任何固定决策。

---

## 1. 问题

当前标准工作流（剧本规范化 → 抽资产 → 生成分镜挂 @ref → 转视频）完全
跑在「画布 + 聊天」的自由形态上。对长剧（多集）生产它有四个缺口：

1. **没有流程形态**：四步链路存在，但用户必须自己知道顺序、自己在聊天里
   逐条触发、自己管理中间产物（剧本文稿只活在聊天消息里）。
2. **没有集（episode）概念**：项目只有画布列表；「一集」既没有身份，
   也没有时间轴，也没有按集过滤资产的能力。
3. **文稿没有落点**：writing 链输出 document part 后只存在于聊天历史，
   不可编辑、不可作为下一步链路的稳定输入。
4. **分镜表没有结构化交互**：storyboard 文档与画布视频节点之间没有绑定，
   无法做「点分镜行 → 定位视频表单」。

## 2. 固定决策（继承，不再讨论）

- 自由创作层 + 确定性编译层；chain 即包；durable run。
- 一切 AI 处理走 chat thread + chain runtime，不建第二套 AI 通道。
- 服务器永不写画布内容（Yjs 客户端所有）；plan 由客户端插入。
- @ref 资产引用协议；AssetScope（project | workflow）。
- 不引入 LangChain/LangGraph 等框架。

## 3. 本设计的核心立场

**S1 — 长剧 = 项目的一种工作方式，不是新容器。**
工作台绑定现有 `projects` 行。每一集 = 项目内的一张画布（workflow）
+ 一行 `episodes`。资产本来就是 project scope，跨集共享天然成立，
零迁移。

**S2 — 领域数据三件套 + 一个承载层。**
`story_documents`（新）、`story_assets`（现有）、`episodes`（新）是
服务端领域数据；画布（Yjs）是承载与自由创作层。工作台 UI 和画布 UI
是**同一份数据的两种投影**：集页面直接挂载该集画布的 Yjs sync 与
canvas store，流水线视图（剧本 / 资产 / 分镜表）和画布视图之间切换
只是投影切换，不是数据切换。

**S3 — AI 复用：链目录只加一条。**
工作台各阶段各自持有 chat thread（项目级或集级），发消息 = 触发链。
新增链仅 `writing.episode_breakdown`（剧本定稿 → 结构化分集）；
`writing.screenplay` / `assets.extract` / `writing.storyboard` /
`production.storyboard_to_video` 原样复用，只增强上下文装配与结果落点。

**S4 — 分镜没有第三张表。**
storyboard document 是分镜 SSOT；shot 结构由共享 parser（contracts）
解析；画布视频节点用 `shotRef` 绑定 shot。分镜表 UI = 文档解析结果
与节点绑定关系的 join 投影。

**S5 — 文稿由服务端落库。**
plan 插画布是客户端驱动（Yjs 客户端所有）；documents 是服务端数据，
所以 writing 链带 `documentTarget` 时由服务端在 run 提交事务里落
`story_documents` 新版本。两者不矛盾：落点归属权决定谁来写。

## 4. 流水线 ↔ 链路映射

每一层文本产物都支持「反复对话 → 逐版逼近终稿」：总剧本在阶段 1 粗
处理，分集后进入每一集可继续对话细调该集剧本，分镜表同样可对话细调
——机制统一为 documentTarget 消息 + 隐含读取现稿 + version 递增
（03 篇 §2），与画布聊天的反复校对是同一条通道。

| 工作台阶段 | 触发链 | 输入 | 输出 | 落点 |
|---|---|---|---|---|
| 1. 导入并规范化（多轮） | `writing.screenplay`（复用） | 用户剧本 + 必填单集时长 + 可选参考集数 | AI 语义分析后生成 `<mina-outline>` + `<mina-script>` document part；导入批次带 batch 元数据 | `story_documents(master_script)` + 聊天批次索引 |
| 2. 风格绑定 | `style.bind`（复用） | 第一批规范化剧本 + 风格对话/参考图 | 项目级 Style Profile | `style_profiles(project)`，后续批次不参与 |
| 3. 分集 | `writing.episode_breakdown`（新） | 最新规范化 master_script | episode 列表（JSON 协议） | 只追加 `episodes` + 每集画布 + `story_documents(episode_script)` |
| 4a. 集内资产抽取 | `assets.extract`（复用） | episode_script | asset_changes + plan | `story_assets` + `episode_assets` + 画布图像节点（assetBinding） |
| 4b. 资产重制 | 无链（表单直提任务） | 资产 production recipe 表单 | image task | 任务成功后 bind 回资产（复用绑定 API） |
| 5. 生成分镜表 | `writing.storyboard`（复用） | episode_script + 本集资产 index | storyboard document | `story_documents(storyboard)` |
| 6. 分镜转视频 | `production.storyboard_to_video`（复用） | storyboard document | PlanGraph（item 带 shotRef） | 客户端插入本集画布 |

## 5. 总览

```mermaid
flowchart LR
  subgraph workbench [长剧工作台 /studio/:projectId]
    S1[剧本阶段<br/>master_script + 项目级 thread]
    S2[风格绑定<br/>style.bind + Style Profile]
    S3[分集工作列表<br/>episodes（无对话框）]
    S4[集页面<br/>剧本/资产/分镜/画布 四投影 + 集级 thread]
  end
  subgraph domain [服务端领域数据]
    D1[(story_documents)]
    D2[(episodes)]
    D3[(story_assets + episode_assets)]
  end
  subgraph runtime [现有运行时（不变）]
    C[chain runtime<br/>durable run / compiler / plan]
    T[task system]
    Y[画布 Yjs<br/>客户端所有]
  end
  S1 -- chat 消息 --> C
  S3 -- chat 消息 --> C
  C -- documentTarget 落库 --> D1
  C -- episode_breakdown apply --> D2
  C -- curation apply --> D3
  C -- PlanGraph --> S3
  S3 -- 客户端插入 --> Y
  S3 -- 表单直提 --> T
  T -- 成功回绑 --> D3
```

## 6. 文档索引

- `01-domain-model.md` — 域模型：Episode / StoryDocument / EpisodeAsset / Shot 身份
- `02-data-model.md` — schema 与 contracts 变更
- `03-chain-and-document-runtime.md` — 链路复用与增强、新链、documentTarget、项目级 thread
- `04-canvas-integration.md` — 画布重构清单：shotRef、plan 透传、CanvasHost、document_ref 节点
- `05-frontend-architecture.md` — 路由、工作台 feature 结构、表单/聊天/资产组件复用
- `06-implementation-plan.md` — 里程碑与验收
- `07-engineering-map.md` — 工程组织图：新建/改动文件清单、接线点、测试位置
- `08-ui-interaction.md` — UI 交互设计：每屏布局、CTA 链、状态语义
- `09-canvas-projection.md` — **画布落点重构**：section 容器组、不对称
  嵌套不变量、隔离视图（focus）、`document_ref` 文档引用节点、集名
  SSOT。修订 04 篇未落地的部分
- `10-implementation-plan-v2.md` — 09 篇的施工单：N0–N7 里程碑、逐文件
  改动、测试与验收（零数据库变更）

## 7. 决策记录（2026-08-26 两轮讨论后全部定案）

1. **shot 身份**：协议稳定 id（`#shot N [sh_xxxx]`）进 v1；
   原设计为 `shotRef = { episodeId, shotId }`，现已按
   `docs/design/asset-state-and-iteration/03-projection-identity.md` §5 修订为
   `{ documentId, shotId }`；id 不面向用户 → 01 篇 §5。
2. **资产重制**：走本集画布节点路径（插节点 + assetBinding + 现有
   auto-binding 回绑），画布完整记录每次制作 → 04 篇 §4。
3. **documentTarget**：message 级参数；隐含读取现稿；每层（总剧本/
   分集剧本/分镜表）反复对话逐版逼近终稿 → 03 篇 §2。
4. **分集只追加，不重跑**（2026-08-27 修订）：AI 分集参数前移到导入
   规范化（单集时长必填、参考集数可选）；定稿分集直接使用规范化稿的现有集边界。已有集号始终
   跳过，不提供重新分集或强制重排。只有当前批次全部落库后才能继续
   导入下一批；需要从头处理时显式清除规范化稿与分集记录，画布和项目
   资产保留 → 03 篇 §3、08 篇 §1。
5. **分集页无对话框**（2026-08-27 修订）：episode worklist 是纵向列表，
   不挂载 stage chat；对话只在剧本阶段或具体集页面出现。
6. **集页面画布投影**：内嵌 CanvasHost，四 tab 共享一次挂载 → 04 篇 §3。

## 9. 第三轮修订（2026-08-27，集内剧本交互）

- 集详情的剧本 tab 复用总剧本的文档面板与聊天编辑模式：聊天可调整全文，
  编辑器选区可触发只改选区的 `documentTarget.selection`。
- 集内没有单独的“定稿”状态或确认弹窗。手工保存、聊天修订都会形成当前
  `episode_script` 最新版本；资产抽取和分镜链始终读取该版本。
- 分集列表页保持纯工作列表，不显示对话框；需要修改某集时进入该集详情。

## 8. 第二轮修订（2026-08-27，实测后）

M1–M5 交付后实测发现流水线与画布是两套东西：抽资产与分镜转视频的
产物散落在画布上没有身份，剧本与分镜表的产物在画布上没有落点。
09/10 两篇是这个问题的设计与施工单，新增两条立场：

- **S6 — 落点按产物形态选容器，产物身份一律进画布。** 资产与视频的
  产物本身就是画布原生对象（要跑、要连边），落 `node_group` +
  `section` meta；剧本与分镜表的产物是文档，落只读的 `document_ref`
  引用节点（transclusion，不是副本）。总剧本项目级，不落画布。
- **S7 — 三层身份各有唯一 SSOT。** 项目 / 集（`episodes.title` 是
  SSOT，`workflow.name` 是派生投影 `E{n} · {title}`，双向重命名回写）
  / section（画布 Yjs）。

同时确立**不对称嵌套不变量**：流程组（`flow_group`）严格不可嵌套，
容器组（`node_group`）可容纳流程组；唯一合法嵌套边是
`node_group → flow_group`。业界同构：Blender Frame vs Node Group、
Unreal Comment box vs Collapsed Graph。

## 10. 第四轮修订（2026-08-28，09/10 实施后）

集页面取消「流水线 / 画布」视图开关。阶段即形态：`剧本`、`分镜` 是文档面，
`资产`、`分镜视频` 就是本集画布钉在对应 section 上的隔离视图，右侧是该
section 的聊天面。理由：同一个阶段有两种视图，用户要先决定「看哪一面」才能
干活，而这两个阶段的产物本来就只在画布上。细则见 09 篇顶部的交互修订。

- [11 · 镜头绑定](11-shot-bindings.md)：镜头 ↔ 视频节点的一对一关系存于画布 `shotBindings`，取代节点上的 `shotRef`。
