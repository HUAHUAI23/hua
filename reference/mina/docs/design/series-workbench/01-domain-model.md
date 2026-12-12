# 01 — 域模型

## 1. 实体与关系

```text
account
└── project（现有；工作台绑定它，不新建容器）
    ├── story_assets（现有；scope = project，全部集共享）
    ├── style_profiles / generation_profiles（现有；不变）
    ├── story_documents（新）
    │     ├── master_script         （每项目一份当前稿）
    │     ├── episode_script × N    （每集一份，episode_id 定位）
    │     └── storyboard × N        （每集一份，episode_id 定位）
    ├── episodes（新）
    │     └── workflow_id ──► workflows（现有；一集一画布，画布仍是普通项目成员）
    ├── episode_assets（新；集 ↔ 资产 的使用关系，不是所有权）
    └── chat_threads（现有；新增 project_id，工作台各阶段各持 thread）
```

要点：

- **episode 不拥有资产**。资产所有权仍在 project scope；`episode_assets`
  只回答「这一集用到了哪些资产」，驱动集页面默认过滤（本集 / 全部 switch）。
- **episode 拥有一张画布**。该画布是普通的项目成员画布：可以从项目页
  直接打开、可以协作、可以自由加节点。工作台不锁画布形态。
- **文档单向指向集**：`story_documents.episode_id` 定位集内文档；
  `episodes` 不存文档外键，避免双向同步。

## 2. StoryDocument

一份「当前稿」+ 单调递增 `version`。修订历史第一版不做独立表——
剧本迭代过程本来就完整活在 chat thread 里（每轮 document part 都在），
`source_message_id` 让任何版本可回溯到产生它的那条消息。
后续真的需要 diff/回滚时再补 `story_document_revisions` 追加表。

| 字段 | 语义 |
|---|---|
| `scope_type/scope_id` | 与 story_assets 完全相同的多态 scope（project \| workflow）。独立画布也因此免费获得文档能力 |
| `doc_type` | `master_script` \| `episode_script` \| `storyboard` |
| `episode_id` | 集内文档必填；master_script 为空 |
| `format` | `markdown` \| `screenplay` \| `storyboard`（storyboard 即现有 `#shot` 协议文本） |
| `content` | 协议文本本体。**可包含 @ref**——reference grammar 在文档层同样成立，前端渲染为资产 chip |
| `version` | 每次落库 +1；乐观并发（写入携带 expectedVersion） |
| `source_thread_id / source_message_id` | 由链落库时记录；手工编辑时为空 |

唯一性：每 `(scope, doc_type, episode_id)` 一份当前文档。

## 3. Episode

| 字段 | 语义 |
|---|---|
| `project_id` + `episode_number` | 集身份；`unique(project_id, episode_number) where deleted_at is null` |
| `title / synopsis` | breakdown 链产出，可编辑 |
| `duration_target_seconds` | 目标时长（规范化阶段确定的「一集多长」） |
| `workflow_id` | 一集一画布，`unique`。由 breakdown apply 服务端创建**空** workflow（创建空画布行是普通 API 行为，不违反「服务器不写画布内容」） |

**集的阶段状态是推导的，不落库**：

```text
剧本    有 episode_script 文档
资产    episode_assets 非空 且 关键资产有主图
分镜    有 storyboard 文档
成片    画布上带 shotRef 的视频节点覆盖了 storyboard 的 shot 且任务成功
```

推导来自已有事实（文档存在性、资产绑定、节点运行事实流），避免第二份
需要维护一致性的状态机。时间轴 UI 按推导结果着色。

## 4. EpisodeAsset

`(episode_id, story_asset_id, source)`，source ∈ `extracted | manual`。

写入路径：

1. `assets.extract` 在集级 thread 里运行时，把本次 delta 的
   **created + updated + mentioned** 三类 refKey 全部 upsert 进本集
   membership——第 2 集提到第 1 集造好的小红，小红即进入第 2 集的
   「本集资产」，这正是产品要求的默认视图语义。
2. 用户在集资产页手动勾选/移除（source=manual；移除只删关系行）。

## 5. Shot 身份（S4 立场的展开）

分镜的 SSOT 是 storyboard 文档。不建 `episode_shots` 表，理由：表会
成为「文档编辑后必须同步」的第二 SSOT，而文档协议本身可解析、已被
production 链消费。

**已决策（2026-08-26）：协议携带稳定 shot id。** 产品确认分镜文本会被
反复对话细调，序号漂移是常态而非边缘情形，所以镜头身份不能靠序号。

协议（在现有 `#shot` 协议上加一段 id 语法）：

```text
#shot 3 [sh_x7k2]
duration: 12s
---
<正文，可含 @refs>
```

- id 由 `writing.storyboard` 首轮生成时分配（短随机 `sh_[a-z0-9]{4,8}`）；
  修改型对话的输出协议要求**保留现有 id、新镜头分配新 id、删除的镜头
  连行删除**——绑定随对话迭代自然存活。
- 共享 parser 落在 contracts（web/api 同一实现），产出
  `{ shotId, shotNumber, duration, body }[]`；`shotNumber` 是文档内
  顺序号，仅作展示排序。parser 容忍缺 id 的行（手工编辑破坏 id 不报
  错），缺 id 的 shot 在分镜表显示为「未绑定」，可手动重关联。
- 画布绑定：plan item/group/video 节点携带
  `shotRef = { episodeId, shotId }`，插入时写进节点 data。
- 分镜表 UI = parser 输出 ⋈ 画布上 shotRef 匹配的节点（含运行事实）。
  > 修订：`docs/design/asset-state-and-iteration/03-projection-identity.md` §5 已将
  > `shotRef` 改为 `{ documentId, shotId }`，镜头身份宿主从“集”迁到“文档”。
- **id 不面向用户**：工作台与画布 UI 只显示顺序镜号；文档编辑器把
  `[sh_*]` 段淡化为只读装饰。

## 6. 权限与计费

- 全部新资源（episodes / story_documents / episode_assets）走
  `CollaborationAccessAuthorizer`，authority 资源就是所属 project：
  viewer 可读，editor 可写，无新角色。
- 工作台触发的链 / 任务沿用 owner-pays：项目级 thread 归属 owner
  account（与共享画布 thread 同规则）；资产重制任务计费在提交者所选
  账户语义不变（现有 OperationGuard 链路）。
