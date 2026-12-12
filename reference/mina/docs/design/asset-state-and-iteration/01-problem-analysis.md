# 01 — 问题分析：三条链路的二次交互实证行为

本文记录**当前代码的实际行为**（2026-08-31，分支 `piu`），不是设想。
每条结论都可在给出的 file:line 处验证。后续文档的所有设计都以本文为依据。

---

## 1. 决定「第二次会怎样」的四层机制

### 1.1 运行层：同一 thread 串行排队，不并发

`chat.service.ts:385-409`：每个 thread 一个 drain 循环，
`claimNextAssistantRun` 一次取一条。第二条消息永远在第一条**跑完之后**
才开始，它看到的是第一次已经落库的资产与文档。不会互相踩。

### 1.2 上下文层：历史按链路切片

`agent/core/context/chain-history.ts` 的 `historyForChain` 只保留
「assistant 回复属于本链路」的轮次（含其前面的 user 消息）。剧集 thread
里四个阶段的对话混在一起，但抽资产的第二次只看到抽资产的历史。
三条链路都开了 `scopeToChain: true`。

### 1.3 文档层：`documentTarget` 既是读也是写

`chain-context.ts:144`：只要 run 带了 `documentTarget`，那个 slot 的
**当前版本**一定会被读进上下文（不管 `contextNeeds` 声没声明）。
写则看链路有没有吐 `document` part：`chat.service.ts:593` 找不到
document part 就不落地。

| 链路 | documentTarget | 读 | 写 |
|---|---|---|---|
| `assets.extract` | `episode_script` | 读剧本 | **不写**（无 document part） |
| `writing.storyboard` | `storyboard` | 读当前分镜表 | **整篇覆盖**，version+1 |
| `production.storyboard_to_video` | `storyboard` | 读当前分镜表 | **不写** |

### 1.4 产物层：文档是覆盖，plan 是追加

这是最关键的不对称。

- 文档走 `story-documents.service.ts` 的 `saveFromRun` → `replaceContent`，
  一份文档一个 slot，第二次覆盖第一次并留 revision。
- plan 走 `chains/shared/plan-result.ts` 的 `persistPlanResult` → 每次
  一个**新 planId**；画布节点 id 由
  `plan-graph-to-canvas.ts:60` 的 `planProjectionElementId(kind, plan.id, ...)`
  哈希派生，planId 变了 id 就全变；
  `workflow-yjs-commands.ts:351` 的 `insertPlanSubgraph` 只按 node id 去重。

**⇒ plan 类链路第二次 = 画布上多一整套新节点，旧的原地不动。**

---

## 2. `assets.extract` 第二次

源文本判定：`chain.ts:106`，消息 ≥500 字用消息本身，否则用本集剧本文档。
阶段按钮文案很短，所以按钮触发永远走剧本。

1. **重复实体被硬过滤**。`delta.ts:26` 的 `normalizeExtraction` 用**全量
   scope**（不是被 `ASSET_INDEX_LIMIT = 400` 截断的 manifest）按 `name`
   和 `refKey` 小写精确匹配丢弃。不会出现同名重复资产。
2. **`updates` 整段覆盖**。`story-assets.service.ts:501`
   `updateAsset(..., { description: operation.description })`，不是合并 diff。
3. **出图目标集合**：`chain.ts:212-220` = 本次被动过的资产中
   `asset.images.length === 0` **或** 本次有 `update_description` 的那些。

三种结果：

| 情形 | 结果 |
|---|---|
| 完全没变化 | `operations` 空 → `targets` 空 → 只回 `asset_changes` + 「创建 0 / 更新 0」摘要，**无 plan part，画布不动** |
| 模型改了几条描述（哪怕只是润色） | 这些资产**即使已有图**也重新进 targets → 新 image plan → 画布多出新出图节点，旧节点还在；`updateProductionRecipe` 覆盖资产的制作配方 |
| 剧本改过、有新人物 | 正常增量新增 |

`episode-assets.service.ts:90` 的 `recordExtractedLinks` 是 upsert，
重复记录无副作用。

### 2.1 缺口：出图失败的资产补不回来

第一次建了资产但出图失败/没跑，第二次抽取**不会**为它补出图计划——它已
存在，被 delta 过滤掉，不在 `touchedRefKeys` 里，`images.length === 0`
这个条件根本轮不到它。只能走资产卡片的 remake。

### 2.2 缺口：手动新增资产没有确定性通道

用户说「补一个角色 王李」：`chain.ts:132` 会把这句话包成
`Instruction for this extraction:` 送进去，但——

- `sourceText` 仍是剧本全文，`selectAssetContext` 的 `focusText` 也是剧本，
  指令进不了排序信号；
- 输出协议硬写「不要发明文本中不存在的实体」，提示词包还有「三个都不成立
  就不要新增」。剧本里没有王李时，模型大概率丢进 `unresolved`；
- `unresolved` 被 normalize 收下后**没有任何 UI 消费**，用户只看到「创建 0」，
  看不到「它拒绝了，因为剧本里没有」。

`assets.curation`（`resultKind: 'asset_changes'`，操作集 create/update/bind）
本来就是这条确定性通道，但工作台没有任何入口绑它——资产阶段的
`StageBinding` 写死 `assets.extract`。

---

## 3. `writing.storyboard` 第二次

1. 上下文带上 `## 当前分镜表（vN）`（`chain-context.ts:144` 因 documentTarget
   加载，`renderContextDocuments` 渲染）；历史里的旧分镜被
   `documentParts: 'reference'` 折叠成
   `[previous storyboard output omitted: N characters]`，避免同一文档出现两遍。
2. 输出协议要求「已有镜头的 id 必须原样保留，新增分配新 id」
   （`writing/storyboard/prompt.ts`）。
3. `storyboard-protocol.ts` 的 `ensureStoryboardShotIds` 只做**补缺**——给
   没有 id 的头部补新 id，**不会恢复模型丢掉的 id**。
4. `saveFromRun` **整篇覆盖**当前 storyboard 文档，version+1，旧版进
   `story_document_revisions`。

⇒ 第二次是「在当前分镜表上重写」，不是从剧本重新起草。唯一的软保护是
输出协议那句话；模型不听就断，没有服务端强制校验。

### 3.1 缺陷：selection 读写范围错位（数据破坏）

`StoryboardTab.tsx:60` 在文本视图选中一段就把 `selection` 塞进 stage binding。
但分镜链路用的是 `renderContextDocuments` 而不是 `documentWorkingText`
（后者只在 `chains/shared/streaming-text-executor.ts:84` 用）——模型看到
全文、按协议返回**整份分镜表**，而 `saveFromRun` 会把这整份 splice 进
选区（`series/document-splice.ts`）。文档被塞成两份。
切回表格视图时 `selection` state 也没清。

---

## 4. `production.storyboard_to_video` 第二次

1. 源永远是**当前分镜表全文**（`chain.ts:109`，消息不含 `#shot` 就读文档）。
   **没有「只编译未生成的镜头」这条路径**：
   `storyboard-join.ts:125` 的 `ungeneratedShotIds()` 已实现但**全仓无人调用**。
2. N 个镜头**全部重新扇出** N 次模型调用。
3. section 面板自动投影（`AgentPlanCard.tsx:138` 的 `autoProject`）。
   幂等账本 `projectedPlanItemKeys` 的 key 是 `planId:itemKey`
   （`use-insert-plan.ts:31`），第二次是新 planId → **全部判定为未投影 → 全量插入**。
4. 画布上于是有两套视频节点，shotRef 相同。`storyboard-join.ts:84-90` 的
   map 后写覆盖先写，新节点排在 node order 末尾，**镜头表跟着新的走**。

### 4.1 后果

- 旧节点表里完全看不见（同 shotId 被 map 覆盖，连 `orphanNodeIds` 都算不到）。
- 但它还在画布上、还在 section 里。`EpisodeCanvasStageBar` 的
  「运行本区」用 `compileSelectionRunTargets(nodes, [sectionNodeId])`
  会把**新旧两套都跑一遍**，视频生成费用直接翻倍。
- 「tidy 整理」按钮存在，正是因为这些批次会堆成一列。

### 4.2 缺口：资产池没有按集收窄

| 链路 | 资产池 |
|---|---|
| `writing.storyboard` | `episodeScopedAssets(context)` |
| `production.storyboard_to_video` | `context.storyAssets`（**整个项目**） |

`storyboard-to-video/chain.ts` 的 `deterministicPool` 和
`selectShotAssetContexts` 都传全项目池。名字匹配命中的是对的人，但
`REMAINDER_RANK` 的填充位从全项目按库序取——第 20 集编译时前 19 集的
路人甲会挤占 `assetContextLimit`。集数越多越糟。

---

## 5. 资产状态：管道通了，语义没通

### 5.1 图生图机制存在

`compile-asset-image-plan.ts:83-108`：资产已有图时
`variants = variantForExistingImage(...)` 收缩成一条，节点挂
`mediaObjectSlot(asset, existingImage)` 走**图生图**，
`assetBinding.role = 'reference'`、`isPrimary = false`（不抢主图）。

### 5.2 但有三个断点

1. **抽取协议没有「新状态」这个动作**。`AssetCurationOperation` 只有
   `create_asset / update_description / bind_image / bind_voice`。模型唯一
   出口是把新服饰整段覆盖进 `description`，抹掉上一集造型。而提示词包
   `assets.extract.md` 明确要求「把身份不变项和状态可变项分开」——协议
   不给字段，模型只能违背它。
2. **回落错了**。`variantForExistingImage` 找第一个非 anchor 变体，找不到
   就用 `variants[0]`；而 `image-prompt-rules.ts` 的 `normalizeImagePlan`
   会把第一条强制命名成 `identity_anchor` 并经 `ensureCharacterTurnaround`
   追加三视图转面指令。⇒ 模型没显式给变体时，「更新状态」实际跑的是
   「拿旧主图图生图重做一张三视图设定图」。
3. **回绑不写 profile**。`use-story-asset-auto-binding.ts` 调
   `bindStoryAssetImage(id, { isPrimary, mediaObjectId, role })`——没有
   `profile`。而 `asset-manifest.ts` 的 `buildAssetManifest` 正是靠
   `profile.framing / faceVisibility / viewAngle / tags` 渲染 `[...]` 标签的。
   AI 生成的图在 manifest 里是 `img_a1b2 (primary) | img_9f3c | img_77ab`
   ——三个 id，零语义。

### 5.3 选图只有一条路径

`reference-resolver.ts`：

- `@img_9f3c` → 精确那张
- `@char_lihua` → `primaryImage(asset)` = `isPrimary` 那张，否则 `images[0]`

分镜写作阶段拿的是 `mode: 'index'`（`asset-manifest.ts` 的 `buildAssetIndex`
只有 type/refKey/name），**物理上写不出 `@img_xxx`**。到了
`storyboard_to_video`，模型有 full manifest 能看到 img_，理论上可选，但
提示词包 `production.storyboard_to_video.md` 的「资产引用与跨镜一致性」写着：

> 每个镜头指定一个主参考…**同一角色在所有镜头里保持同一张主参考**。

这句在跨镜一致性上对，在**状态变化**上正好相反。加上 manifest 无状态标签，
模型最省力的做法是一律写 `@char_lihua` → 全落 primary → **永远是第一集的
干净造型**。

---

## 6. 自由画布的现存问题

- **完全没有幂等**。`use-insert-plan.ts` 只在有 section 时传 `projectionId`
  （`sectionNodeId ? { projectionId: plan.id, sectionNodeId } : {}`），
  自由画布走 `createStoreId()` 随机 id ——「全部插入」点两次就是双份节点，
  连工作台那个失效的账本都没有。
- **文档能力完全没有**。`story-documents.service.ts` 的 `requireTargetSlot`
  对非 master/batch 文档要求 `episodeId`，自由画布拿不到文档槽。
  但 `schema.ts:1059-1061` 的 `story_documents_scope_doc_uidx`
  （`where episode_id is null and script_batch_id is null`）**已经存在**，
  表结构上是合法的——挡住的只有服务层那一句校验。
- **`ShotRef.episodeId` 必填**（`episode.schemas.ts:110-113`），
  `storyboard-to-video/chain.ts` 的 `context.episode && shot.shotId` 因而
  不打标。镜头身份被绑死在「集」上。

---

## 7. 运行去重缺失

阶段按钮只 disable 在 `stageAction.isRunning`（createMessage 那个几十毫秒
的 HTTP 请求）。`use-stage-run-activity.ts` 的 `useStageRunActivity` 已实现，
但只有 `StudioPage` 和 `EpisodeScriptTab` 接了；`StoryboardTab` 和
`EpisodeCanvasStageBar` 没接。连点两次 = 两个 run 排队跑完。

---

## 8. 死代码与失效机制清单

| 位置 | 状态 |
|---|---|
| `storyboard-join.ts:125` `ungeneratedShotIds()` | 已实现，**全仓无调用** |
| `storyboard-join.ts:98` `orphanNodeIds` | 已计算，**全仓无消费者**；且同 shotId 旧节点算不进去 |
| `NodeGroupNodeConfig.projectedPlanItemKeys` | 按 planId 键控，**跨轮次必然失效** |
| `EntityExtraction.unresolved` | 已解析落库，**无 UI 呈现** |
| `assets.curation` 链路 | 完整实现，**工作台无入口** |
| `useStageRunActivity` | 已实现，**两个关键位置未接** |
| `StoryAssetImageProfile` | 字段齐全，**AI 路径从不写入** |
