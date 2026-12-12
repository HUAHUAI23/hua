# 06 — 落地计划

开发阶段，`bun run db:reset:push` 可用，**表结构可推倒重来**，不写增量迁移。
每一波次都能独立上线并验证。

---

## 1. 依赖图

```text
波次 1 · 地基（四项互相独立，可并行）
  1a  StoryAssetBinding 加 variantId + profile，回绑透传
  1b  ShotRef 去 episodeId → { documentId, shotId }
  1c  storyboard_to_video 资产池 → episodeScopedAssets
  1d  StoryboardTab / EpisodeCanvasStageBar 接 useStageRunActivity
  1e  节点加 planItemRef（chain 写入时带，手改 prompt 时清）
        │
        ├── 1a ─────────────► 波次 2 全部
        ├── 1b ─────────────► 3a
        └── 1e ─────────────► 3b

波次 2 · 资产状态（主体）
  2a  story_asset_variants 表 + images.variantId + episode_assets.variantId
  2b  @var_ ref family（regex + resolver + 校验）
  2c  EntityExtraction.stateChanges + create_variant / update_variant op
  2d  compileAssetImagePlan 按 variant 分派（删 variantForExistingImage）
  2e  buildAssetManifest 按 variant 分组 + manifestFormatPrompt 同步
  2f  resolveAssetImage 四级阶梯（替换 primaryImage）
  2g  提示词包：assets.extract 状态识别一节 + storyboard_to_video 主参考改写
  2h  fallback 出图节点加 assetBinding（回绑 default variant）+ run 级去重
  2i  fallback 泛化到 scene/prop（sceneImagePrompt / propImagePrompt）
      + 隐式引用的 addBlockedRef 放开到全部 assetType
        │
        2a ──► 2b ──► 2f
        2a ──► 2d
        2a ──► 2e ──► 2f
        2c ◄──同批──► 2g   ← 硬约束，见 §3

波次 3 · 迭代语义
  3a  PlanItem.identity + 节点 id 改由 identity 派生
  3b  insertPlanSubgraph skip → upsert；尊重 planItemRef；删账本
  3c  ChainContext.priorPlan（agent_plans 读回 + Yjs 快照读回）
  3d  RunIntent 判别联合替换 ChatChainOptions
  3e  两段式 revise（诊断 pass + 影响范围确认 UI）
  3f  DocumentRunFrame 骨架（读写范围对称）+ StoryboardTab 清 selection
  3g  分镜按镜差量协议 + revise diff
  3h  handoff part + UI 交接按钮
  3i  编译前置检查（preflight）+ 与 revise 诊断共用确认界面
        │
        3a ──► 3b ──► 3d ──► 3e
        3c ──► 3e
        3f ──► 3g
        2f ──► 3i   ← preflight 的无图判定复用 resolveAssetImage

波次 4 · 复利（可后置）
  4a  系统性偏差 → 提示固化进 prompt module
  4b  assets.curation 工作台入口（资产阶段「整理资产」模式）
  4c  unresolved 的 UI 呈现（「它拒绝了，因为剧本里没有」）
  4d  orphanNodeIds 清理提示接入镜头表

波次 5 · 身份修复与审计收口（2026-09-01 已完成）
  5a  aliases + identityLinks + link_identity / merge_asset
  5b  identity-card context 与已有 stateKey 绑定复用
  5c  非拉丁 ref 稳定序号 + merge 事务与引用改写清单
  5d  缺图 fill_gaps 显式变体目标 + 缺失继承祖先计划
  5e  cut/storyboard 对话默认 revise；正则 miss 单次模型诊断
  5f  图片 profile 回绑、变体删除级联、身份描述状态校验
```

## 2. 波次 1 · 地基

| # | 改动 | 主要文件 |
|---|---|---|
| 1a | `StoryAssetBindingSchema` 加 `variantId`/`profile`；投影与回绑透传 | `story-asset.schemas.ts`、`compile-asset-image-plan.ts`、`use-story-asset-auto-binding.ts` |
| 1b | `ShotRefSchema` 改 `{documentId, shotId}`；`withShotRef` 取 `context.documents.storyboard?.id` | `episode.schemas.ts`、`storyboard-to-video/chain.ts`、`storyboard-join.ts`、`use-episode-shots.ts` |
| 1c | 资产池换 `episodeScopedAssets(context)` | `storyboard-to-video/chain.ts` |
| 1d | 按钮 disabled 接 `useStageRunActivity` | `StoryboardTab.tsx`、`EpisodeCanvasStageBar.tsx` |
| 1e | 节点 config 加 `planItemRef`；表单改 prompt 时清除 | `canvas.schemas.ts`、`plan-graph-to-canvas.ts`、`ShotFormPanel.tsx`、媒体任务表单 |

五项**互相无依赖**，顺序随意、可多人并行。依赖只跨波次存在：

```text
1a ──► 波次 2 全部
1b ──► 3a
1e ──► 3b
```

预计 1–2 天。

### 2.1 三项是管道，没有用户可见效果

1c、1d 当场看得见（资产池窄了、按钮不能连点）。
**1a、1b、1e 是管道** —— 它们的效果要等波次 2/3 才显现，所以
**不能靠「点一下看看」验收**，必须直接查字段有没有被写进去。

| # | 验证方式 | 通过标准 |
|---|---|---|
| 1a | 跑一次资产出图，查库 | `story_asset_images` 最新行的 `variant_id` 与 `profile` 均非空 |
| 1b | 跑一次分镜转视频，查画布节点 config（devtools 或 `exportWorkflowYjsSnapshot`） | `video_generation` 节点的 `config.shotRef` 形如 `{documentId, shotId}`，无 `episodeId` |
| 1e | 同上，再在 `ShotFormPanel` 手改一次 prompt | 投影后 `config.planItemRef` 存在；手改后该字段消失 |

1a 的查库语句：

```sql
select ref_key, variant_id, profile
from story_asset_images
order by created_at desc
limit 1;
```

### 2.2 为什么 1a 绝不能往后挪

> **跳过 1a 直接做波次 2，整套状态功能会静默失效——不报错，只是什么都没发生。**

链条前面每一步都成功，最后一步断掉：

```text
✓ story_asset_variants 表建好了
✓ 抽取产出 stateChanges，识别出「李华·染血」
✓ create_variant 建了 bloodied 变体，描述写好了
✓ compileAssetImagePlan 拿 base 主图图生图，生成节点
✓ 节点跑完，染血的图出来了
✗ 回绑不知道这张图属于 bloodied  →  挂到资产名下，variant_id 为空
    ↓
✗ buildAssetManifest 按变体分组渲染  →  bloodied 变体下面是空的
    ↓
✗ resolveAssetImage 第 1/2/3 级想选 bloodied 的图  →  没图可选
    ↓
✗ 全部回落第 4 级 = default 主图 = 改之前的行为
```

结果：库里有变体、有描述、有生成好的图片，**选图行为和改之前一模一样**。

**危险在于它不报错。** 没有异常、没有警告，每个单元测试都可能是绿的
（因为每个单元本身都工作正常）。表面现象是「模型还是选了第一集那张干净
的图」，排查方向会全部指向下游——提示词写清楚了吗？选图阶梯写错了吗？
正文命中状态词了吗？——而断点在最上游那次回绑。这类 bug 能耗掉一整天。

**所以波次 1 的验收门槛是：2.1 表格三项全部通过，才准进波次 2。**
1c、1d 没做完不影响波次 2 开工；1a 没做完则波次 2 全部白干。

补丁式追认要付什么：**2a~2f 的代码不用重写**（表、协议、出图分派、manifest、
选图阶梯本身都是对的，1a 一到位它们原地开始工作）；脏的是**那段时间生成的
图**——它们的 `variant_id` 为空，manifest 里对应变体依然是空的，必须手工归位
或删掉重出（开发阶段清库便宜，重出要重烧一遍图片生成的钱）。
但真正贵的是第三项：**中间那段的排查时间**，而它不可控。

顺带一提，1a 的工作量比看起来还小：`BindStoryAssetImageRequestSchema`
（`story-asset.schemas.ts:120-124`）**已经接受 `profile`**，只是客户端从来不传。
真正新增的只有 `variantId` 一个字段，其余是把已有能力接上。它不该被往后排
不是因为工程量大，恰恰是因为它小到容易被当成「先跳过吧」。

### 2.3 波次 2 的开工前置检查

进波次 2 之前跑一遍：

```text
[ ] 2.1 表格三项验证通过（尤其 1a 的 variant_id + profile 非空）
[ ] db:reset:push 后 seed 能为每个现存 asset 建出 base variant
[ ] 提示词包改动（2g）与协议改动（2c）已确认同批提交
```

第三项见 §3 的硬约束。

## 3. 波次 2 · 资产状态

硬约束：**2c 与 2g 必须同批上线。** 模型拿到 `stateChanges` 字段却没被
告知怎么用，会退化成继续走 `updates`——协议改了但行为没变，比不改更难排查。

**2h 与波次 1 的 1a 是同一条接线。** fallback 出图节点今天没有
`assetBinding`（`plan-graph-builder.ts:138-147`），生成的图不回资产库，
于是 40 镜里出现 20 次的角色会建 20 个出图节点、出 20 张不同的脸。
1a 做完之后 2h 只是在构造节点时多填一个字段，几乎不增加工作量——
但不做它，「先编译后补图」这条常见操作路径会持续产出垃圾。

`db:reset:push` 时的数据初始化：每个现存 asset 建一个 `base` variant
（`isDefault = true`、`title = '默认造型'`），现有 `story_asset_images`
全部挂到该 variant。开发阶段直接写在 `db/seed.ts` 里。

## 4. 波次 3 · 迭代语义

3a → 3b 严格顺序（id 派生先于 upsert 语义）。
3c 可与 3a/3b 并行，但 3e 同时依赖两者。

`ChainRuntimeDeps` 新增只读画布快照依赖（`WorkflowYjsRoomService.snapshotForWorkflow`）。
**这不违反「服务器永不写画布内容」**——读快照与写画布是两回事，plan 仍
由客户端插入。

## 5. 容易漏的工程步骤

三项**漏掉会静默失效**，与 §2.2 的 1a 同类。详见
[`07-contracts-and-ui.md`](./07-contracts-and-ui.md) §1。

| 步骤 | 何时 | 漏掉的症状 |
|---|---|---|
| 在 `apps/api/src/client.ts`（**手写** 569 行路由映射）登记新端点 + `contracts/src/index.ts` 导出 | 2a、D4、3i 每新增一个 REST 端点 | Web 端无类型、运行时才炸 |
| 改完 prompt-pack 的 md 后跑 `bun run db:seed:prompt-pack` | 2g、2i | 「提示词改了但模型行为没变」——DB 已有模块时 `generated.ts` 不生效 |
| `packages/i18n/messages/{en,zh-Hans}.json` 两份都加键 | 每个新 UI 文案 | paraglide 编译期报错（不会静默，列此仅为估工作量） |

另有一项文档卫生：**1b 落地时同批**在 `docs/design/series-workbench/`
的四处 `shotRef = { episodeId, shotId }` 加修订指针（07 §4），
否则未来读者会读到过时合约。

## 6. 删除清单

| 位置 | 被谁取代 |
|---|---|
| `NodeGroupNodeConfig.projectedPlanItemKeys` / `MAX_PROJECTED_PLAN_ITEM_KEYS` | `PlanItem.identity` |
| `use-insert-plan.ts` 的 `partitionPlanItemsByProjection` / `planItemProjectionKey` | 同上 |
| `image-prompt-rules.ts` 的 `variantForExistingImage` | variant 目标化（2d） |
| `ensureCharacterTurnaround` 的无差别追加 | 收窄到 default variant（2d） |
| `ChatChainOptionsSchema` 的 `z.record` 形态 | `RunIntentSchema`（3d） |
| `reference-resolver.ts` 的 `primaryImage` 单一路径 | `resolveAssetImage` 四级（2f） |

## 7. 死代码复活清单

| 位置 | 由谁激活 |
|---|---|
| `storyboard-join.ts` `ungeneratedShotIds()` | `fill_gaps` 意图（3d） |
| `storyboard-join.ts` `orphanNodeIds` | upsert 后语义成立（3b）+ 4d |
| `EntityExtraction.unresolved` | 4c |
| `assets.curation` 链路 | 4b |
| `useStageRunActivity` | 1d |
| `StoryAssetImageProfile` | 1a |

## 8. 测试清单

### 8.1 单元（纯函数，优先）

- `normalizeExtraction`：`stateChanges` 与 `updates` 的分流；重名过滤不变。
- `normalizeImagePlan` / 新的 variant 分派：default 加转面、非 default 不加。
- `resolveAssetImage`：四级阶梯每一级各一例；**无 episodeId 时落第 4 级**
  （自由画布零回归的守卫测试）。
- `identityKey()` 稳定性：同一 `{documentId, shotId}` 跨轮次同 id。
- `insertPlanSubgraph` upsert：命中更新 / 手改跳过 / 未命中新建 / orphan 标记。
- `spliceDocumentSelection` + `DocumentRunFrame`：读范围与写范围一致性。
- 分镜按镜 merge：只返回 2 个 `#shot` 块时其余镜头 id 与正文逐字不变。
- `resolveAssetImage` 四级全空 ⇒ preflight 判定为无图；口径与编译时逐字一致。
- fallback 节点携带 `assetBinding`，且 run 级去重后同 refKey 只建一个节点。
- item 内节点集收缩：`[fallback-image, video]` → `[video]` 时旧节点标 orphan 而非静默残留。

### 8.2 集成

- `assets.extract` 二次运行：无变化 → 无 plan part；有 `stateChanges` →
  新 variant + i2i 节点，**base variant 的图与描述不变**。
- 跨集改名：身份卡片可见 name/aliases/identity/states；新称谓 link 到已有
  资产；已分裂资产先展示 merge 来源/目标/理由，确认前不改库，确认后只保留
  目标资产并迁移状态、图、声音和本集绑定，同时返回 ref rewrites。
- 已有状态复用：第三集重新选择 base/ancient，只改本集绑定，不创建重复状态。
- `fill_gaps(variantRefs)`：不发生抽取调用；缺 base 与目标状态时生成顺序为
  base → target，target 的输入引用 base node output。
- `storyboard_to_video` 二次运行：shotId 稳定 → 节点数不变、prompt 更新、
  position 不变、已有输出保留且标 `outputStale`。
- `revise` 两段式：诊断只返回受影响 identity；重写只调用那几次。
- 自由画布：无文档时每轮新建（发散）；「固定」后转 upsert（收敛）。

### 8.3 回归守卫

`05-hosts-and-scopes.md` §7 的回归矩阵逐行落一个测试，尤其三条：

1. 无 `episodeId` 时 `resolveAssetImage` 落第 4 级；
2. 无 episode 时 `episodeScopedAssets` 回落全量；
3. 无 identity 的链路（`single_shot`）每轮新建节点。

## 9. 验收标准

| # | 场景 | 期望 |
|---|---|---|
| A1 | 同一集连点两次「抽取资产」，剧本未变 | 第二次「创建 0 / 更新 0」，画布节点数不变 |
| A2 | 第 2 集剧本写李华染血 | 新建 `bloodied` variant，i2i 出图，`base` 的描述与图不变 |
| A3 | 第 2 集分镜转视频 | 李华的镜头拿到染血参考图，不是第 1 集主图 |
| B1 | 同一集连点两次「分镜转视频」 | 节点数不变，prompt 就地更新，已有成片保留并标 stale |
| B2 | 手改过某镜 prompt 后重跑 | 该镜跳过，报告明示 |
| B3 | 「运行本区」 | 目标数 = 镜头数，不翻倍 |
| C1 | 说「提示词有问题，人物老是正对镜头」 | 诊断出受影响镜头数与理由，确认后只跑那些 |
| C2 | 文本视图选中一段后发指令 | 只有那一段被替换，其余逐字不变 |
| D1 | 自由画布跑 `single_shot` 三轮 | 三个节点并排，互不覆盖 |
| D2 | 自由画布「固定为分镜表」后重跑 | 转为 upsert，节点不翻倍 |
| E1 | 资产一张图没出就点「编译成视频节点」 | 拦截并列出无图资产，给「去资产阶段」与「仍然继续」两个出口 |
| E2 | 选「仍然继续」跑完 | blocked 计数与无图资产一一对应；场景/道具缺图同样可见（不再静默跳过） |
| E3 | 补完资产图后重跑 | 节点数不变，参考图槽就位，旧成片标 stale；fallback 出图节点作为 orphan 列出 |
| E4 | 开 `characterImageFallback` 跑一次 | 同一角色只建一个出图节点，跑完回绑到资产库 |

## 10. 五个已定决策速查

| # | 决策 |
|---|---|
| D1 | Variant 建独立表 |
| D2 | 镜头身份挂 `documentId` |
| D3 | `update_description` 收窄保留 |
| D4 | 自由画布文档槽默认不开 + 显式「固定」提升 |
| D5 | 状态引用 `@var_<asset-slug>-<state>`（连字符） |
