# 02 — 资产状态模型（Asset → Variant → Image）

对应立场 **S1**、决策 **D1 / D3 / D5**。

---

## 当前实现与验收

资产保存身份，状态保存造型或内容变化，一个状态可以保留多张图片。主图决定默认引用，补充图可独立使用。图片的构图、角度和用途写在描述和标签中。下文的早期表结构和迁移草案仅用于说明设计背景，实际字段以 contracts 和数据库 schema 为准。

- 默认按状态检查人物、场景、道具的主图。已有图会复用，描述或风格过期会标记原因。分镜的新拍摄角度不会自动产生补图任务。有明确补图需求时可单独规划。
- 上传照片先按状态筛选，再由图片规划模型根据要求选择底图、参考图或忽略。底图排在第一位，换装可继承人物身份图，场景和道具可引用出镜人物。恢复计划时保留已选输入、用途和顺序。
- `ImageRequest.operation` 区分创建、编辑和重画。`resultPolicy` 决定图片去向。改图默认进入候选，`replace=false` 保留当前主图。选择 `additional` 会新增补充图。明确选择 `primary` 并确认后可以换主图，原图仍然可用。
- 入库图片各自拥有独立的 `@img`。候选在采用前由任务和输出序号定位。采用、上传或另选主图会改变选择版本，迟到的生成结果不能覆盖之后的选择。
- `renderKey` 用于命名补充需求、定位计划及校验版本。一个状态可以保存多张使用相同键的图片。状态引用按主图解析，图片引用按文件解析。
- 计划通过计划 ID 和条目标识查询同步回执。生成中、已入库或等待采用的任务不会重复计费。单独的改图计划必须按计划 ID 确认。计划的完成状态与后来上传的无关图片相互独立。

### 生成与恢复

已有数据库切换版本时，先停止旧版本写入，在配置了目标库的环境中执行 `cd apps/api && bun run db:upgrade:image-plan-purpose`，再启用新版本。脚本只回填缺少用途的资产计划，保留已有标记和时间戳，可重复执行，无需改表。运行时按 `imagePurpose` 查询，未回填的旧计划无法通过用途筛选找到。

手动整组和 Agent 补图都会复用已选图片。整组操作跳过独立改图、重画、待同步和待采用的节点。缺少可用来源时，只暂停依赖它的分支。其余节点使用当前选中的素材文件，替换仅写入运行快照，不改协作画布。没有可执行节点时提示用户，不创建空运行或计费任务。单独指定节点和已经确认的付费请求仍按原输入校验。

- 新计划记录用途。制片工作台默认展示批量计划，独立改图和按需补图通过各自的计划 ID 执行。再次打开计划保留手工调整，付费执行前会检查输入和资产版本。
- 工作台和画布按工作流与目标合并同时提交的手动请求。当前标签页保留响应未确认的请求 ID，断网或超时后重试沿用原 ID。收到成功响应后，再次点击代表新的生成意图。
- 重制配方保存明确指定的参考文件。当前主图、继承图等动态底图在提交时重新选择。已删除的图片即使文件还保存在任务历史，也不能再作为指定的编辑底图。
- 同步暂时失败时使用指数退避。连续失败 8 次后停止自动尝试，原任务保留，资产面板提供重试同步和采用。重试沿用原任务的选择版本，期间手选的主图受保护。一次任务有多个输出时，手动采用其中一张后其余图片可继续采用。
- 任务成功但缺少回执、部分成功或回写失败时，先检查资产和任务历史。只有明确的生成失败才重新进入待生成范围。镜头固定引用记录图片所属资产和状态，能据此识别删除或移动。缺少归属信息时保留未知状态。

已有数据库在更新 API 和 worker 前，从 `apps/api` 运行 `bun run db:upgrade:story-asset-image-sync`。脚本可重复执行，移除自动图唯一索引，增加回执字段和索引，保留每个状态唯一主图及每个资产媒体去重约束。默认保留旧发布表。只有显式传入 `--drop-legacy-tables` 才清理旧表。

在隔离 PostgreSQL 上设置 `MINA_POSTGRES_TEST_DATABASE_URL` 和 `MINA_DATABASE_URL` 后，可从 `apps/api` 运行以下回归。剪辑联测需要 FFmpeg 和 ffprobe，部署要求见[剪辑室实施说明](../agent-plaza/48-editroom-implementation.md)。

```sh
bun test --timeout 90000 src/modules/story-assets/story-asset-image-sync.integration.test.ts \
  src/modules/agent/services/asset-plan-recovery.test.ts src/modules/agent/agent-responder.test.ts \
  src/app/agent-adapters/production.test.ts src/app/agent-adapters/editroom-runtime.integration.test.ts \
  src/app/agent-adapters/editroom.integration.test.ts
```

## 1. 为什么是三层

```text
Asset ──► Variant[] ──► Image[]
身份       状态           主图和补充图
```

- **Asset** = 身份。脸型轮廓、五官比例、眼距、鼻形、下颌线、身形比例、
  稳定标志物。跨集恒定，很少变。
- **Variant** = 状态。服装、伤势、发丝凌乱程度、道具状态、魔化、病中。
  **人物状态是变化最频繁的维度**，这是建模的主要动因。
- **Image** = 该状态下的具体图。三视图 / 半身 / 特写，可多张。

提示词包 `assets.extract.md` 已经要求「把身份不变项和状态可变项分开」，
但协议只给一个 `description` 字段——本文档补的就是那个缺失的出口。

## 2. 表结构（D1：建独立表）

### 2.1 新增 `story_asset_variants`

```ts
export const storyAssetVariants = pgTable(
  'story_asset_variants',
  {
    id: text('id').primaryKey(),
    storyAssetId: text('story_asset_id').notNull()
      .references(() => storyAssets.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull().references(() => accounts.id),
    // @var_<slug> 的 slug 部分；字符集与 story_assets.ref_key 一致
    refKey: text('ref_key').notNull(),
    stateKey: text('state_key').notNull(),        // 'base' | 'bloodied' | ...
    title: text('title').notNull(),               // 「染血战损」
    // 只写相对 inheritsFrom 的差异，不重复身份描述
    description: text('description'),
    isDefault: boolean('is_default').notNull().default(false),
    // 状态链：干净 → 染血 → 修补。null 表示以 default 为基。
    inheritsFromVariantId: text('inherits_from_variant_id'),
    // 这个状态是哪一集引入的；自由画布为 null。仅用于溯源展示。
    originEpisodeId: text('origin_episode_id').references(() => episodes.id),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('story_asset_variants_asset_state_uidx')
      .on(table.storyAssetId, table.stateKey)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_variants_ref_key_uidx')
      .on(table.refKey)
      .where(sql`${table.deletedAt} is null`),
    // 每个资产恰好一个默认状态
    uniqueIndex('story_asset_variants_asset_default_uidx')
      .on(table.storyAssetId)
      .where(sql`${table.deletedAt} is null and ${table.isDefault}`),
    index('story_asset_variants_asset_sort_idx')
      .on(table.storyAssetId, table.deletedAt, table.sortOrder, table.id),
  ],
)
```

### 2.2 `story_asset_images` 加 `variantId`

**notNull**。开发阶段直接 push：每个现存 asset 建一个 `base` variant
（`isDefault = true`），现有图全部挂进去。不留可空字段的模糊地带。

### 2.3 `episode_assets` 加 `variantId`

可空（null = 用 default）。这是「第 7 集的李华是染血的」这件事的唯一真相，
天然每集一行，正好匹配「状态变化最频繁」。

### 2.4 为什么不做成 image 上的 tag

- `variant.description` 是要进 manifest、进 prompt、进图生图输入的一等语义；
  挂在 image 上会随图数量重复。
- `episode_assets.variantId` 需要一个稳定的 FK 目标。
- 状态是概念，图是它的表现——两件事不该混在一行里。

## 3. 引用语法（D5）

### 3.1 现有语法

```js
// packages/contracts/src/modules/agent/reference.schemas.ts
ReferenceTokenRegex = /@(img|voice|upload|char|scene|prop)_[a-z0-9][a-z0-9-]*/g
```

slug 字符集是 `[a-z0-9-]`，**连字符，不是下划线**。
`story-assets.service.ts:741` 的 `uniqueAssetRefKey` 处理重名也用连字符
（`${base}-${index + 1}`），全仓约定一致。

### 3.2 新增 family

```js
ReferenceTokenRegex = /@(img|voice|upload|char|scene|prop|var)_[a-z0-9][a-z0-9-]*/g
```

```text
@char_lihua              → 李华在本镜或本集绑定状态的默认图
@var_lihua-bloodied      → 李华染血状态的默认图
@img_9f3c                → 具体图片的原文件
```

前两类引用随主图变化。需要固定某张特写、侧面或其他构图时使用 `@img`。

**为什么用可读复合 slug 而不是不透明 id**：分镜表是给人读的文档。
`李华@var_lihua-bloodied` 一眼知道是哪版造型，`李华@var_x7k2` 得去查表。
代价是 `moveAssetScope` 重算 refKey 时会失效——但今天正文里的
`@char_lihua` 一样会失效，且该路径已有 `moved: [{fromRefKey, toRefKey}]`
报告，补一个引用重写就一起解决。

变体 refKey 生成：`var_` + 资产 slug + `-` + stateKey slug，
沿用 `uniqueAssetRefKey` 的碰撞后缀策略。

### 3.3 编译器校验

`reference-resolver.ts` 解析 `@var_` 时校验该 variant 确实属于当前资产
索引；不匹配时从提示词中移除（`unknown_reference_removed` adjustment），
并记 `unknown_reference` warning，镜头照常编译。生成阶段已先给模型一轮
修复机会（见 agent-plaza/10）。

## 4. 抽取协议：状态变化是一等动作（D3）

### 4.1 `EntityExtractionSchema`

```ts
{
  newEntities: [{ name, aliases, ... }],
  identityLinks: [{ existingRefKey, alias, reason }],
  updates,       // 语义收窄：只在「身份信息本身被补充」时用
                 // （补了长相、体型、稳定标志物）
  stateChanges: [{
    refKey,             // char_lihua
    stateKey,           // bloodied
    title,              // 染血战损
    description,        // 只写相对 inheritsFrom 的差异
    inheritsFrom?,      // 默认 base；支持状态链
  }],
  mentions, unresolved,
}
```

`updates` 与 `stateChanges` 的分工必须在输出协议里写死，否则模型会继续
把状态塞进 `updates`：

- `updates` = 「我们对这个人的**长相**了解得更多了」
- `stateChanges` = 「这个人**这一段**长这样」

`stateChanges` 允许引用已有 `stateKey`：normalize 将其分为
`newStateChanges`（需要 `create_variant`）和 `existingStateBindings`（只更新
`episode_assets.variant_id`）。因此第三集回到 `base/ancient` 时不会因“重复
状态”被静默丢弃。

`name ∪ aliases` 是同一个去重集合。新称谓属于已有身份时输出
`identityLinks`；若 alias 已经是另一资产的 name/alias，则确定性转换为
`merge_asset` **提案**，通过 `run_confirmation` 展示来源、目标和理由，用户
确认后才执行；否则转换为可直接应用的 `link_identity`。

### 4.2 `AssetCurationOperation` 新增

```ts
| { op: 'create_variant', assetRef, stateKey, title, description, inheritsFrom? }
| { op: 'update_variant', variantRef, description }
| { op: 'link_identity', existingRefKey, alias, reason }
| { op: 'merge_asset', sourceRefKey, targetRefKey, reason }
```

`assets.curation` 链路共用 operation 集与同一确认门，因此模型输出
`merge_asset` 也不会静默执行。资产库里用户手工点选来源和目标的合并入口
仍直接执行，因为目标由用户显式指定。

### 4.3 提示词包配套（必须同批上线）

`prompt-pack/{en,zh-Hans}/assets.extract.md` 增加「状态识别」一节。
现有的「身份合并与覆盖审计」说的是「不要拆成两个资产」，但不给第二条路，
等于让模型在「拆」和「覆盖」之间二选一，两个都是错的。升级为：

> 同一人物的不同阶段、同一地点的白天/夜晚/破败、同一道具的完整/破损，
> **不要拆成两个资产，登记为同一资产的两个状态**（`stateChanges`）。
> 身份描述（脸型、五官比例、身形、稳定标志物）只在真正补充了新的身份
> 信息时才进 `updates`；服装、伤势、脏污、魔化、病容一律进 `stateChanges`。

**协议改动与提示词改动必须同批**：模型拿到新字段却没被告知怎么用，
会退化成继续走 `updates`。

## 5. 出图计划：目标从 asset 变成 variant

`compile-asset-image-plan.ts` 重写，按 variant 类型分派：

| variant 情况 | 生成方式 | 参考输入 | 回绑 |
|---|---|---|---|
| default 且无图 | 三视图转面锚点 | 无 | `role: identity_anchor`, `isPrimary: true` |
| **非 default 且无图** | **状态提示词（不加转面）** | **i2i ← `inheritsFrom` 的 primary image** | `role: reference`，绑到该 variant |
| 已有图 | 不生成 | — | — |

配套：

- `image-prompt-rules.ts` 的 `ensureCharacterTurnaround` **只对 default
  variant 生效**。今天它无差别追加转面指令，是「更新状态却生成了一张
  设定图」的直接原因。
- 删除 `variantForExistingImage`——它的职责被 variant 目标化取代。
- 出图目标选择改为：本次 `stateChanges` 指向的 variant、`newEntities`
  产生的 default variant、当前剧本明确使用且画布节点已丢失的无图 variant，
  以及 `fill_gaps(targetVariantRefs)` 明确点名的缺口。`fill_gaps` 不再调用
  抽取模型，也不依赖模型再次输出 operation/mention。
- 非默认状态的继承源也缺图时，把缺失祖先按依赖顺序加入同一计划；目标
  状态用 `plan_node_output` 引用祖先节点，不再报 `variant_source_image_missing`
  后永久卡死。

## 6. 回绑必须带语义

> 这一步不做，本文档其余部分全部落空。

```ts
StoryAssetBindingSchema = {
  storyAssetId, refKey, role, isPrimary?,
  variantId,   // 新增，必填
  profile?,    // 图片的视觉内容用 description 和 tags 表达
}
```

`use-story-asset-auto-binding.ts` 把 `variantId` 与 `profile` 一并透传给
`bindStoryAssetImage`。

`buildAssetManifest` 改为按 variant 分组渲染：

```text
character char_lihua (李华): 28岁男性，瘦削，左眉骨有旧疤…      ← 身份，恒定
  [base] 默认造型 (default)
    img_a1b2 [三视图 / 中性站姿] (primary)
  [bloodied] 染血战损  ← ep.7
    img_9f3c [半身 / 四分之三侧] (primary)
```

`manifestFormatPromptForLocale` 的示例必须同步更新——该函数与
`buildAssetManifest` 同文件正是为此（教模型读的文本和写它的代码是一个
协议的两端）。

**这一行渲染是下游一切状态感知的信息来源。** 今天这里是
`img_a1b2 | img_9f3c | img_77ab`，模型除了回落 primary 别无选择。

## 7. 编译与过期判断

编译器、Web 和 Agent 共用 `resolveAssetImage` 的状态解析规则。

| 引用或上下文 | 解析规则 |
|---|---|
| 显式 `@img` | 直接引用具体文件，切换主图不改变该引用 |
| 显式 `@var` | 使用指定状态的主图 |
| 资产引用 | 优先本镜唯一绑定的状态，再按本集状态解析，多状态歧义会被标记 |
| 无集绑定 | 使用资产默认状态 |

没有指定主图时优先选用状态下版本匹配的图片。已经选定的主图即使过期也保留，提醒用户检查。镜头正文里的角度词不会隐式换图。

## 8. 资产池按集收窄

`production/storyboard-to-video/chain.ts` 的资产池从 `context.storyAssets`
（全项目）改为 `episodeScopedAssets(context)`，与 `writing.storyboard` 对齐。
`episodeScopedAssets` 自带「本集无 membership 则回落全量」的保护
（`chain-context.ts`），第一次跑不会饿死；自由画布同样回落全量，无影响。

## 9. 生产链提示词配套

`prompt-pack/{en,zh-Hans}/production.storyboard_to_video.md` 的
「资产引用与跨镜一致性」目前写着：

> 同一角色在所有镜头里保持同一张主参考，跨镜身份才不会漂移。

这句在跨镜一致性上对，在状态变化上正好反向用力。改写为：

> 同一角色**在同一状态下**保持同一张主参考。状态发生变化时（换装、
> 受伤、魔化、病容）引用对应状态的 `@var_` 变体，不要用自由描述替代，
> 也不要沿用旧状态的参考图。资产清单里没有对应状态时，把状态写进正文
> 描述，不要编造 ref key。

## 10. `ChainContext` 扩展

```ts
interface ChainContext {
  // ...现有字段
  /** 本集各资产绑定的状态；无 episode 时为空 Map。选图阶梯第 3 级。 */
  episodeVariantByAssetId: Map<string, string>
}
```

由 `buildChainContext` 在 `needs.storyAssets && episode` 时一次查出，
与现有 `episodeAssetIds` 同一次查询即可。

## 11. 无图资产的降级路径

资产还没出图（抽取建了资产但出图节点没跑 / 跑失败）就去跑
`production.storyboard_to_video`，是实际操作里最容易踩的顺序。

### 11.1 今天的行为：静默降级

```text
分镜里写了 李华@char_lihua，但李华没有图
  ↓ reference-resolver 的 primaryImage() 返回 undefined
placeholder 引用（无 mediaObjectId）→ addBlockedRef
  ↓ plan-graph-builder.ts:204-207
item.status = 'blocked'，group 挂 groupBlockedNote()
  ↓ AgentPlanCard 的可插入条件是 status !== 'failed'
blocked 照样插入画布
  ↓ plan-graph-to-canvas 的 convertSlotItems 丢弃 placeholder 槽
画布上有视频节点，prompt 提到李华，但没有李华的参考图
  ↓ resolveMode 发现可用图变少
模式降级（reference_images → text_to_video）
```

**净效果：变成纯文生视频，人物长相每镜由模型即兴发挥，跨镜完全不一致。**
不报错、不阻断，界面上唯一信号是 plan 卡片角落的「阻塞 N」计数——而那时
钱已经花了。

### 11.2 现有兜底的三个问题

`compile-shot.ts:114-155` 的 `applyGenerativeCharacterFallback`：

| 问题 | 细节 |
|---|---|
| **默认关闭** | `generation-profile.schemas.ts:20` `characterImageFallback: z.boolean().default(false)` |
| **每镜各生成一张** | `nodeKey = ${itemKey}-image-${refKey}`，itemKey 是 `shot-N`。40 镜里出现 20 次李华 = **20 个独立出图节点、20 张不同的李华**。一致性从「每帧随机」变成「每镜各自固定」，还是坏的，且多花 20 次出图的钱 |
| **不回绑资产库** | `plan-graph-builder.ts:138-147` 生成的节点**没有 `assetBinding`**，图不进资产库，下一镜、下一集都用不上 |

另外两个洞：

- fallback **只认 character**（`ref.asset?.assetType !== 'character'` 就跳过）。
  场景和道具无图 → 永远 placeholder、永远 blocked、永远没有兜底。
- `resolveReferences` 的隐式引用（正文提到名字但没挂 ref）也**只有 character
  会 `addBlockedRef`**；scene/prop 连 blocked 都不记，静默跳过。

场景缺参考图对跨镜空间一致性的破坏不比人物小——提示词包
`writing.storyboard.md` 里「**每个镜头必须显式挂一次场景 ref**」那条规则，
正是为此而写。

### 11.3 改进 A：fallback 生成的图必须回绑

给 fallback 节点加 `assetBinding`，指向该资产的 default variant：

```ts
// plan-graph-builder.ts，构造 generatedImageNodes 时
assetBinding: {
  storyAssetId: spec.assetId,
  refKey: spec.refKey,
  variantId: spec.variantId,       // default variant
  role: 'identity_anchor',
  isPrimary: true,                  // 该资产尚无图，这张就是锚点
}
```

收益：20 张变 1 张（第一镜生成后回绑，后续镜头的 `resolveAssetImage`
第 4 级直接命中），图进资产库，下一集直接复用。

**这跟波次 1 的 1a 是同一条接线**——又一个「地基没铺、上层各自造轮子」
的例子。一起做几乎不增加工作量。

> 注意时序：同一次 plan 里后续镜头仍会各自生成（编译是一次性的，
> 回绑发生在运行之后）。真正的收敛发生在**下一次编译**——那时资产已有图，
> fallback 不再触发。要在同一次编译内收敛，需要 `compileShot` 之上有一个
> run 级的 fallback 去重（同 refKey 只建一个节点，其余镜头引用它的输出）。
> 建议一并做，`compile-asset-image-plan.ts` 的 `nodeOutputSlot` 已有这个形态。

### 11.4 改进 B：场景与道具也要有兜底

`applyGenerativeCharacterFallback` 泛化为 `applyGenerativeAssetFallback`，
按 `assetType` 选提示词模板：

| assetType | 兜底提示词 | 对应 `compile-text` |
|---|---|---|
| character | 三视图转面设定图（现有） | `characterImagePrompt` |
| scene | **无人空镜**，写清空间类型、布局、尺度、入口路径、主光源方向 | 新增 `sceneImagePrompt` |
| prop | **干净无背景单体图**，主体居中、边缘清楚、中性背景 | 新增 `propImagePrompt` |

模板内容与 `prompt-pack/*/assets.extract.md` 的「图像提示词：锚点图规范」
一节保持一致（同一套规范，两个入口）。同时把隐式引用的 `addBlockedRef`
从 `assetType === 'character'` 放开到全部类型，让 scene/prop 缺图至少
**可见**。

### 11.5 有图之后重跑会修复吗

会修复内容，但今天会留下垃圾。

**今天（无 identity，全量新建）：**

```text
资产现在有图了，重跑 storyboard_to_video
  ✓ primaryImage() 返回真图 → 不再 placeholder → 不再 blocked
  ✓ 新 plan 的 item 全部 status = 'planned'，带正确参考图槽
  ✗ 新 planId → 新节点 id → 画布上多出一整套新节点
  ✗ 旧的那套 blocked 节点还在，没有参考图，无人清理
  ✗ 镜头表因「后写覆盖先写」跟着新节点走，用户以为修好了
  ✗「运行本区」把新旧都跑 —— 一半是没参考图的旧节点，烧钱且产出垃圾
```

**新设计（identity + upsert，见 [`03`](./03-projection-identity.md) §4）：**

```text
  ✓ 同 shotId → identity 命中 → 原地更新
  ✓ mediaSlots 从「无」变成「带真实参考图」，prompt 同步获得 (图1) 渲染 token
  ✓ 节点数不变，画布不翻倍
  ✓ 之前跑过的垃圾视频保留但标 outputStale
    → 用户看到「提示词已更新，输出为旧版」，重跑该节点即可
  ✓ 开了 fallback 时第一轮建的 per-shot 出图节点，在新一轮 plan 里不再存在
    → 作为 item 内的节点集收缩被移除（见 03 §4.5）
```

⇒ **`upsert` 是「先跑后补」这个操作顺序能被容忍的前提。** 没有它，任何
「先编译、后补图、再重跑」的修复动作都在画布上留一层垃圾。
