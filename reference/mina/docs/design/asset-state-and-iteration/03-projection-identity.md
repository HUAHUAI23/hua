# 03 — 投影身份（Projection Identity）

对应立场 **S2**、**S3**、**S6**，决策 **D2**。

---

## 1. 病根：画布产物没有身份

文档产物有身份（doc slot + shotId），所以第二次是「覆盖 v1 得到 v2」。
画布产物没有——`plan-graph-to-canvas.ts:60` 的
`planProjectionElementId(kind, projectionId, ...)` 拿 **runId 派生的
planId** 做哈希种子，每轮必变，于是每轮全量新建。

> **同一个镜头的视频节点，第一次和第二次编译出来的应该是同一个东西。**
> 今天它们是两个。

## 2. `PlanItem.identity`

由链路自己声明领域身份：

```ts
PlanItemSchema = {
  key, title, status, nodes, edges, report, group?,
  identity: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('shot'),          documentId: id, shotId: shotId }),
    z.object({ kind: z.literal('asset_variant'), variantId: id }),
  ]).optional(),
}
```

| 链路 | identity | 迭代形态 |
|---|---|---|
| `production.storyboard_to_video` | `{ kind:'shot', documentId, shotId }` | 收敛（upsert） |
| `assets.extract` | `{ kind:'asset_variant', variantId }` | 收敛（upsert） |
| `production.single_shot` | **不声明** | 发散（每轮新建） |

`single_shot` 不声明不是遗漏。它的链路注释已经写明意图：
> prior thread messages stay visible so the user can iterate on a shot
> conversationally.

你在自由画布上调一个镜头、跑三轮拿三个版本并排比较，**这是功能**。
无脑铺 upsert 会让第二轮原地覆盖第一轮，探索能力直接被毁。见 §6。

## 3. 节点 id 派生

```ts
// 有 identity：稳定派生，跨轮次一致
planProjectionElementId('node', identityKey(item.identity), node.key)

// 无 identity：随机，每轮新建
createStoreId('node')
```

`identityKey()` 把判别联合序列化成稳定字符串（`shot:{documentId}:{shotId}`
/ `asset_variant:{variantId}`）。哈希函数沿用现有 `projectionHash`。

**这同时修好自由画布**：今天 `use-insert-plan.ts` 只在有 section 时传
`projectionId`，自由画布走随机 id ——「全部插入」点两次就是双份。改为
按 identity 派生后，有 identity 就有幂等，与有没有 section 无关。

## 4. `insertPlanSubgraph`：skip → upsert

今天 `workflow-yjs-commands.ts:351` 的
`nodesToInsert = remappedNodes.filter((node) => !currentNodeIds.has(node.id))`
命中已有 id 就**跳过**。跳过不是我们要的语义——重新编译应该**更新**。

改为三段式：

```text
identity 命中已有节点，且该节点仍带 planItemRef（chain 所有）：
    更新   prompt / mediaSlots / taskDraft / title
    保留   position / width / height / parentId
    保留   该节点已有的 run 历史与媒体输出
    标记   outputStale = true（若该节点已有成功输出）

identity 命中已有节点，但 planItemRef 已被清除（用户手改过）：
    不覆盖 prompt
    记入本次插入报告的 skippedHandEdited[]，UI 明示「这 N 镜你手改过，本轮跳过」

identity 未命中：
    新建

文档里已消失的 identity（当前节点有、本轮 plan 没有）：
    标记 orphan，交给 UI 提示清理；不自动删除
    —— 用户可能还想看那一版的输出
```

### 4.1 `outputStale` 标记

prompt 更新了但画面还是旧的，用户会困惑。三种策略里：

| 策略 | 结论 |
|---|---|
| 保留输出 + 标记 stale | **采用** |
| 保留输出、不标记 | 用户困惑，不知道该不该重跑 |
| 清空输出 | 毁掉已完成的工作，**绝不可行** |

节点上加 `config.outputStale?: boolean`，节点卡片与镜头表显示「提示词已
更新，输出为旧版」，并把这些节点作为「重新运行」的默认选中集。

### 4.2 手改保护 `planItemRef`

这是文档层 `sourceChainKey: null` 标记手改（`story-documents.service.ts`
的 `saveDocument`）在画布上的对应物。

```ts
ImageGenerationNodeConfigSchema / VideoGenerationNodeConfigSchema += {
  planItemRef?: { planId: string; identityKey: string }
}
```

- chain 投影写入节点时带上；
- 用户在 `ShotFormPanel` / 节点表单里改 prompt 时**清除**它
  （`ShotFormPanel` 走 `MediaTaskFormProvider`，手改 prompt 是真实存在的路径）。

不要用字符串 diff 判定手改——那既贵又不准。

### 4.3 连带删除

`projectedPlanItemKeys` 账本整套删除：

- `NodeGroupNodeConfigSchema.projectedPlanItemKeys`
- `MAX_PROJECTED_PLAN_ITEM_KEYS`
- `use-insert-plan.ts` 的 `partitionPlanItemsByProjection` / `planItemProjectionKey`

identity 本身就是幂等键，账本是它的劣化替代品（按 planId 键控，跨轮次
必然失效）。

### 4.4 `orphanNodeIds` 变得可用

今天 `storyboard-join.ts:98` 的 `orphanNodeIds` 计算了但无人消费，而且
同 shotId 的旧节点在 `nodeByShotId` 里被后写覆盖，连孤儿都算不上。
upsert 之后同 shotId 只有一个节点，`orphanNodeIds` 就真正等于「文档里
已经没有这一镜了」，可以接到镜头表的清理提示上。

### 4.5 item 内的节点集收缩

一个 PlanItem 的节点集在两轮之间可能**变少**，upsert 必须处理这种情况。

典型场景（见 [`02`](./02-asset-state-model.md) §11.5）：第一轮资产无图，
`characterImageFallback` 为每镜补了一个 `image_generation` 节点，item 的
节点集是 `[fallback-image, video]`；补完图后重跑，fallback 不再触发，
节点集变成 `[video]`。

```text
identity 命中，且本轮 plan 的节点集缺少某个上一轮存在的节点：
    该节点标记为 item 内 orphan
    不自动删除（它可能已经跑出过输出，用户或许还想留着）
    在插入报告里列出，UI 给「清理」动作
```

判定依据是节点的 `planItemRef.identityKey` 与节点 key 的组合——同一个
identity 下、本轮 plan 没有的 nodeKey。用户手改过的节点（`planItemRef`
已清除）永不进入这个集合。

## 5. `ShotRef` 迁移（D2）

```ts
// packages/contracts/src/modules/series/episode.schemas.ts
ShotRefSchema = z.object({
  documentId: id,      // 取代 episodeId
  shotId: z.string().regex(StoryboardShotIdRegex),
})
```

今天 `episodeId: id` 必填，把「镜头身份」绑死在「集」上。后果：自由画布
即使分镜文本里有合法 `[sh_xxxx]`，`storyboard-to-video/chain.ts` 的
`context.episode && shot.shotId` 也不打标，上面的 upsert 幂等直接失效。

**身份的宿主应该是文档，不是集。** 分镜表本来就是一份文档，shotId 本来
就是文档内的 id，两者天然同构；「集」只是文档的一种归属方式，需要时通过
`story_documents.episodeId` 反查。

影响面：

- `withShotRef()` 改用 `context.documents.storyboard?.id`；
- `storyboard-join.ts` 的 join 键不变（仍是 shotId），只是来源节点的
  `shotRef.documentId` 用于校验节点属于当前文档；
- `use-episode-shots.ts` 按 documentId 过滤，而不是 episodeId；
- `CanvasSection` 保持不变（它是 UI 分区，不是身份）。

## 6. 收敛与发散（S6）

```text
工作台   = 收敛型迭代   一个镜头一个节点，反复改进它       → upsert
自由画布 = 发散型迭代   一个想法多个变体，并排比较挑一个   → 每轮新建
```

**判定规则只有一条**：

```text
identity 由「产物有没有稳定的身份宿主」决定，不由 UI 位置决定。

  single_shot                       → 不声明 identity → 每轮新建（发散）
  storyboard_to_video + 无分镜文档   → 无 documentId  → 每轮新建（发散）
  storyboard_to_video + 有分镜文档   → 有 documentId  → upsert（收敛）
  assets.extract                     → variantId 天然稳定 → upsert（收敛）
```

发散和收敛不是两套逻辑，是同一条规则的两个后果。用户把分镜「固定」下来
的那一刻（见 [`05-hosts-and-scopes.md`](./05-hosts-and-scopes.md) §5），
行为自动从发散切成收敛，因为产物有了身份。

## 7. 自动投影策略不变

`AgentPlanCard.tsx` 的 `autoProject` 仍只在 section 面板为真（工作台）。
自由画布保持手动「插入」——三个变体先看再决定插哪个，这对发散型迭代是
正确的。upsert 只改变「插入时怎么落」，不改变「什么时候插」。
