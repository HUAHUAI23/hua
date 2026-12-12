# 07 — 契约、注册面与 UI

前六篇写的是链路与数据。本篇写**这套改动碰到的其余表面**：REST 契约、
手写路由映射、i18n、prompt-pack 播种，以及资产库/镜头表的界面。
这些不是「实现细节」——其中三项漏掉会导致**静默失效**，症状和
[`06`](./06-implementation-plan.md) §2.2 的 1a 完全同类。

---

## 1. 三个会静默失效的注册步骤

### 1.1 `apps/api/src/client.ts` 是手写的路由映射

569 行，路由字符串 → 请求/响应类型，**逐条手写**：

```ts
'/api/story-assets/:id/images': { ... }
'/api/projects/:projectId/story-assets': { ... }
```

新增端点不在这里登记，Web 端就拿不到类型、调用会在运行时才炸。
本设计新增的端点：

| 端点 | 用途 | 波次 |
|---|---|---|
| `POST /api/story-assets/:id/variants` | 新建状态变体 | 2a |
| `POST /api/story-assets/:id/merge` | 用户手工指定来源后，把重复身份事务合并到目标资产，返回 ref rewrites | 5a |
| `PATCH /api/story-assets/:id/images/:imageId` | 可修改 `variantId`，把已有图移到正确状态而无需重新生成 | 5f |
| `PATCH /api/story-asset-variants/:id` | 改描述 / 设默认 | 2a |
| `DELETE /api/story-asset-variants/:id` | 删除变体 | 2a |
| `PUT /api/episodes/:id/assets/:assetId/variant` | 绑定本集状态（选图阶梯第 3 级） | 2a |
| `POST /api/workflows/:id/story-documents` | 「固定为本画布的分镜表」（文档槽提升） | D4 |
| `POST /api/agent/compile-preflight` | 编译前置检查 | 3i |

`packages/contracts/src/index.ts` 的导出同样要补——新 schema 不导出，
Web 端 import 不到。

### 1.2 prompt-pack 改了 md 不等于生效

```text
prompt-pack/<locale>/<chainKey>.md          ← 你改的
        ↓ bun run prompt-pack:compile        （dev/build/test/typecheck 都会自动跑）
prompt-pack/generated.ts                     ← 代码里的默认模块
        ↓ bun run db:seed:prompt-pack        （只有手动跑）
DB 里的 prompt modules                        ← 运行时真正读的
```

`prompt-modules.service.ts:147` 的取值是：

```ts
items: stored.length > 0 ? stored : this.defaultModulesForAccount(...)
```

⇒ **账号在 DB 里已经有该链路的模块时，`generated.ts` 的改动不会生效。**
改完 `assets.extract.md` / `production.storyboard_to_video.md`（2g、2i）
之后必须重跑 `bun run db:seed:prompt-pack`，否则你会看到「提示词明明改了，
模型行为没变」——又一个查错方向全在下游的坑。

> 用户手工编辑过的模块永远赢，这是设计意图（可插拔中间层）。
> 但开发期反复改 pack 时，记得 seed。

### 1.3 i18n 消息键要改两份 JSON

`packages/i18n/messages/{en,zh-Hans}.json` + `bun run i18n:compile`（paraglide）。
本设计新增的用户可见文案：

| 场景 | 键（建议前缀） |
|---|---|
| preflight 拦截框 | `series_studio_preflight_*` |
| orphan 节点清理 | `workflow_canvas_plan_orphan_*` |
| 手改跳过提示 | `workflow_canvas_plan_skipped_hand_edited` |
| 变体管理（新建/设默认/删除） | `story_assets_variant_*` |
| 本集状态绑定 | `series_studio_episode_variant_*` |
| 「固定为分镜表」 | `series_studio_pin_storyboard_*` |
| handoff 交接按钮 | `agent_chat_handoff_*` |

漏一个键 paraglide 编译期就会报，所以这一项**不会静默失效**——列在这里
是为了估工作量，不是为了防坑。

---

## 2. 资产库 UI：变体必须能手动管理

资产创建/更新契约同时携带 `aliases`。详情面板把身份别名与身份描述并列
编辑，并提供「合并重复身份」：只列同 scope、同类型候选；服务端再次校验
account/scope/type，事务迁移变体、图片、声音和 `episode_assets`，源名称及
别名并入目标 aliases。非默认变体删除会在事务内清空本集绑定、删除该变体
图片并把继承者重挂到被删变体的父级；默认变体仍禁止删除。

抽取/整理模型产生的 `merge_asset` 不走上述手工直达路径，而是进入共用的
`run_confirmation`：逐项显示来源、目标和理由，确认后用
`confirm_asset_merges` 执行且不再次调用模型。合并返回的 `refRewrites` 在聊天
气泡和资产详情中逐项展示，提示用户检查历史分镜引用；系统不自动改写历史
正文/画布，因为自由文本中的同名片段与已手改节点无法可靠判定。

每张图片旁提供「移动到状态」下拉，调用 image PATCH 的 `variantId`。这是误
合并后把现代装图片从 base 救回 modern 的低成本通道，也适用于普通人工整理。

`AssetProductionCard.tsx` 今天只认 `asset.images.find((image) => image.isPrimary)`
——一张主图、一个 remake 表单，没有任何状态概念。

**状态不能只靠 AI 抽取产生。** 用户会有 AI 没识别出来的状态（导演临时决定
第 12 集换装），也会想删掉 AI 误建的状态。没有手动通道，变体模型只完成了
一半。

### 2.1 `AssetProductionCard` 改动

```text
今天：  [主图] 名称 · 类型徽章 · 描述 · [重做] [删除]

改后：  [当前变体的主图] 名称 · 类型徽章
        身份描述（Asset.description，跨状态恒定）
        ┌─ 变体条 ────────────────────────────────┐
        │ [默认造型 ✓] [染血战损] [魔化] [ + ]     │  ← 点击切换预览
        └──────────────────────────────────────────┘
        当前变体的差异描述（Variant.description）
        [重做本变体] [设为默认] [删除本变体] [删除资产]
```

要点：

- **身份描述与状态描述分两栏显示**。这是 02 §4.1 里 `updates` 与
  `stateChanges` 分工在界面上的对应物——用户看得见这个区分，才会正确
  地手动维护它。
- `[+]` 新建变体：填 stateKey / 标题 / 差异描述 / 继承自哪个变体，
  建完直接进 remake 表单出图（走 `assetRemakeNode`，图生图源是
  `inheritsFrom` 的主图）。
- `[重做本变体]` 复用现有 `asset-remake.ts` 的 `assetRemakeNode`，
  只是 `assetBinding` 多带 `variantId`。

### 2.2 `EpisodeAssetLibrary` 改动

本集资产列表里每个资产多一个**本集状态**下拉（写
`episode_assets.variantId`）。这是选图阶梯第 3 级的唯一录入口。

默认值显示为「跟随默认造型」，而不是预先选中 base——两者语义不同：
前者是「没指定」，后者是「指定了 base」。抽取产生 `stateChanges` 时会
自动填上，用户可覆盖。

### 2.3 新增：无图资产的可见性

02 §11 说了场景/道具缺图今天连 blocked 都不记。界面上对应地要有：

- 资产卡片上「未生成参考图」的角标；
- `EpisodeAssetLibrary` 顶部一行汇总：「本集 8 个资产缺参考图」+ 一键
  「补齐缺图资产」（直接发送无图 variant ref 的 `fill_gaps`，不先让抽取
  模型重新 touch 资产）。

这条和 04 §8 的 preflight 是同一件事的两端：**编译前拦一次，资产阶段
也随时看得见。**

---

## 3. 镜头表与画布 UI

| 组件 | 改动 |
|---|---|
| `ShotTable.tsx` | 行状态增加 `stale`（提示词已更新、输出为旧版）；批量勾选 → `fill_gaps` |
| `ShotFormPanel.tsx` | 手改 prompt 时清除 `planItemRef`（03 §4.2）；显示「本镜已手改，AI 重跑会跳过」 |
| `AgentPlanCard.tsx` | 插入报告增列 `skippedHandEdited` 与 item 内 orphan（03 §4.5） |
| `EpisodeCanvasStageBar.tsx` | 「运行本区」的目标数应等于镜头数（upsert 之后自然成立，作为 06 验收 B3） |
| 新增 preflight 确认框 | 与 revise 诊断共用一个组件（04 §8.3） |

---

## 4. 与既有设计文档的关系

本设计**修订**了 `docs/design/series-workbench/` 的一处合约：

| 文件 | 过时内容 | 现行 |
|---|---|---|
| `01-domain-model.md:107` | `shotRef = { episodeId, shotId }` | `{ documentId, shotId }`（本目录 03 §5） |
| `02-data-model.md:186-191` | 同上（4 处 schema 声明） | 同上 |
| `03-chain-and-document-runtime.md:161` | 同上 | 同上 |
| `06-implementation-plan.md:10,35` | 同上（M3 里程碑描述） | 同上 |

落地 1b 时**同批**在那四个文件的相应位置加一行指针：

```markdown
> 已由 `docs/design/asset-state-and-iteration/03-projection-identity.md` §5 修订为
> `{ documentId, shotId }`（镜头身份的宿主从「集」改为「文档」）。
```

其余部分（三件套领域数据、文档 SSOT、画布投影、分镜无第三张表）全部
继承不变。
