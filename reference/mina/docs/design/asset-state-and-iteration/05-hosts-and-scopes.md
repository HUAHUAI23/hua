# 05 — 宿主与作用域（Hosts & Scopes）

对应立场 **S6**、**S7**，决策 **D4**。
本文回答：这套改动落实后，**自由画布的 AI 聊天链路会怎么样**。

---

## 1. 一句话

**`episodeId` 从「能力开关」退化成「组织维度」。**
自由画布不再是工作台的降级版，而是同一套能力的另一种宿主。

原因：这一轮所有身份都从 `episodeId` 迁走了——镜头身份挂 `documentId`
（03 §5），资产状态挂 `variantId`（02 §2），计划幂等挂 `PlanItem.identity`
（03 §2），文档槽挂 `(scope, docType)`（本文 §5）。集只剩下「文档分槽的
一种方式」这一个职责。

## 2. 三种宿主

今天代码里是二分（有 episode / 无 episode），实际有三种，中间那种今天
是隐形的：

| 宿主 | scope | episode | 今天 | 落实后 |
|---|---|---|---|---|
| 独立画布 | `workflow` | 无 | 资产自己一套，无文档 | 资产自己一套，**可选文档槽** |
| 项目内普通画布 | `project` | 无 | **共享项目资产但无任何文档/阶段** | 共享资产 + 可选文档槽 |
| 剧集画布 | `project` | 有 | 全能力 | 全能力（集只多了分槽） |

第二种今天最尴尬：`resolveAssetScope`（`agent/core/context/asset-scope.ts`）
通过 `findWorkflowMembership` 把它归到 project scope，所以它**能看到全项目
资产**，但 `findEpisodeByWorkflow` 返回 undefined，于是文档、阶段、shotRef、
资产收窄全部拿不到。半残状态。落实后它成为一个正当形态：
**共享资产库的自由创作画布**。

差异收敛成两个正交维度，不再是一个布尔开关：

```text
资产边界  = scope          (workflow 独有 / project 共享)
文档分槽  = episodeId 有无  (一个槽 / 每集一个槽)
```

## 3. 自由画布逐能力

| 能力 | 今天 | 落实后 | 为什么 |
|---|---|---|---|
| 资产状态 variant | 无概念 | **完全可用** | variant 挂 assetId，与 scope/episode 无关 |
| `@var_` 引用 | — | **完全可用** | ref grammar 与宿主无关 |
| 选图四级阶梯 | 只有 primary | **1/2/4 级可用**，第 3 级跳过 | 第 3 级是 `episode_assets.variantId` |
| 图生图换装 | 走错到 turnaround | **修好** | `compileAssetImagePlan` 按 variant 分派 |
| manifest 状态语义 | 全空 | **完全可用** | 回绑带 profile/variantId |
| 计划幂等 upsert | **完全没有** | 取决于有无身份宿主（§4） | — |
| `priorPlan` 读回 | 无 | **完全可用** | 按 `(workflowId, chainKey)` 查 |
| 两段式 revise + 诊断 | 无 | **完全可用** | 依赖 priorPlan，不依赖集 |
| 手改保护 `planItemRef` | 无 | **完全可用** | 节点级 |
| handoff 交接 | 无 | **完全可用** | 消息级 |
| prompt module 固化 | 已有（账号级） | 不变 | 自由画布的抱怨同样能固化成规则 |
| 文档落地 / 版本 / diff | **完全没有** | **新解锁**（§5） | 服务层放开一句校验 |

**唯一真正失去的只有选图阶梯第 3 级。**

## 4. 为什么不给自由画布补第 3 级（S7）

### 4.1 第 3 级在干什么

第 7 集里李华全程是染血的。没有第 3 级要写 40 遍
`@var_lihua-bloodied`；有了它，`episode_assets` 里绑一次，正文回到
`@char_lihua` 的干净写法。

**第 3 级的本质是「一个默认值 + 它生效的边界」。** 边界就是「这一集」。
它成立是因为「一集之内一个角色通常保持同一造型」是**叙事事实**——
换装是跨集事件或集内的明确转折。

### 4.2 自由画布没有那个边界

自由画布不是叙事单元，是工作台面。典型用法是：

```text
节点 A：干净的李华，试打光
节点 B：染血的李华，试同一个打光
节点 C：魔化的李华，比较三版
```

**并排比较不同状态，恰恰是自由画布的用法。** 给它一个「本画布的当前
状态」，这三个节点会被同一个默认值统治：要么改全局开关来回切（每切一次
前面节点的解析结果就变），要么每个节点写显式 ref 去覆盖它。两条路都比
「本来就没有默认值」更糟。

### 4.3 诱人的错误修法

「既然工作台有 `episode_assets.variantId`，给自由画布也加一张
`workflow_assets.variantId` 不就补齐了？」——表名换了，概念是原样搬过来
的：**「一个有边界的单元，单元内状态统一」**。自由画布不具备那个前提。
搬过来会得到：

- 一张新表 + API + UI 开关，只为省下每镜写一个 ref；
- 一个**隐式全局状态**：同一份分镜文本，在开关是 bloodied 和 clean 时
  编译出完全不同的参考图，而分镜文本上看不出任何差别；
- 一类新的排查问题：「为什么这个节点选了带血那张？」——答案藏在一个跟
  节点无关的画布级设置里。

自由画布的价值就是**所见即所得、无隐藏模态**。

### 4.4 判断标准

> **一个默认值能不能加，看它的作用域在领域里是不是真的存在。**
> 存在就加（集），不存在就别为了补齐能力表格而发明一个（画布）。

第 3 级是**剧集特有的能力**，不是通用特性。自由画布不是「少了一格」，
是那个位置没有东西可放。这也是为什么落实后自由画布是「零回归」而不是
「有一处降级」。

## 5. 自由画布的可选文档层（D4）

### 5.1 表结构已经允许

`schema.ts:1059-1061`：

```sql
story_documents_scope_doc_uidx
  on (scope_type, scope_id, doc_type)
  where deleted_at is null and episode_id is null and script_batch_id is null
```

它是为 `master_script` 建的，但约束本身通用：**「一个 scope 一个 docType
的无集文档槽」在表结构上已经合法**。挡住自由画布的只有
`story-documents.service.ts` 的 `requireTargetSlot` 里那一句
`Episode documents require an episodeId`——一句服务层校验，不是 schema。

### 5.2 连锁反应

```text
有文档槽 → documentTarget 可用
        → writing.storyboard 落文档、版本化、revision 历史、diff、按镜差量
        → ShotRef.documentId 有宿主 → PlanItem.identity 成立
        → storyboard_to_video upsert 成立 → 两段式 revise 完整可用
```

「消息驱动 vs 文档驱动」这个二分**消失了**，变成一个用户可以选的开关。

顺带 `assets.extract` 也改善：今天自由画布没有 episode script，
`sourceText` 回落 `userText`（`extract/chain.ts:106`），用户每次都要粘贴
全文；有了 workflow-scoped script 文档槽之后，粘一次就够。

### 5.3 但绝对不能默认开

自由画布的价值就是无结构。默认给每个画布建文档槽 = 把工作台的仪式感强加
给自由创作。设计成**隐式提升**：

```text
1. 用户在自由画布让 AI 生成分镜   → 产物是对话里的 text part，什么都没建
2. 用户觉得这版可以               → 点「固定为本画布的分镜表」
3. 创建 workflow-scoped storyboard 文档槽，把那条消息的内容灌进去
4. 从此该画布的分镜链路自动升级为文档驱动 —— revise / diff / upsert 全生效
```

**「固定」这个动作，就是用户告诉系统「我要从探索转入制作」的那一刻。**
它同时创建了文档槽和身份宿主，两件事一次完成，用户只感知到一个按钮。

### 5.4 服务层改动

`requireTargetSlot` 对 `episode_script` / `storyboard`：

```text
scope.type === 'project' 且给了 episodeId  → 校验 episode 属于该 project（现状）
未给 episodeId                             → 落到无集槽，合法（新）
给了 batchId                               → 仍然报错（现状）
```

## 6. 聊天面板形态不变

`agent-chat/domain/chat-surface.ts` 的三种 surface 保持不变：

| surface | 用在哪 | chain picker | 说明 |
|---|---|---|---|
| `canvasSurface()` | 自由画布 | 有 | 全链目录可选，附件 any |
| `stageSurface(chainKey)` | 工作台文档阶段 | 无 | 转录按链路收窄 |
| `sectionSurface(kind)` | 工作台画布阶段 | 无 | 单链路 + 自动投影 |

`AgentPlanCard` 的 `autoProject` 仍只在 section 为真。自由画布保持手动
「插入」——三个变体先看再决定插哪个，对发散型迭代是正确的。

## 7. 回归矩阵

| 改动 | 独立画布 | 项目内普通画布 | 剧集画布 |
|---|---|---|---|
| variant 表 + `@var_` + `stateChanges` | 增益 | 增益 | 增益 |
| `resolveAssetImage` 四级阶梯 | 无回归（跳 3 级） | 无回归（跳 3 级） | 全四级 |
| 资产池 `episodeScopedAssets` | 无影响（回落全量） | 无影响（回落全量） | 收窄生效 |
| `ShotRef` 去 episodeId | **解锁** | **解锁** | 不变 |
| `PlanItem.identity` + upsert | 有文档才生效（按设计） | 同左 | 生效 |
| `planItemRef` 手改保护 | 增益 | 增益 | 增益 |
| `priorPlan` + 两段式 revise | 增益 | 增益 | 增益 |
| `RunIntent` | 无回归（默认 generate） | 同左 | 按产物派发 |
| `DocumentRunFrame` | 无文档时走 text 分支 | 同左 | 生效 |
| 文档槽放开 | **新增能力**（需显式提升） | **新增能力** | 不变 |
| handoff / 规则固化 | 增益 | 增益 | 增益 |

**零回归。** 这不是运气——`contextNeeds` 声明式上下文 + 每处 episode 用法
都写了回落，这套骨架本来就是为「同一链路多种宿主」设计的。本轮做的事，
本质是**把最后几处偷偷依赖 episodeId 的身份（ShotRef、文档槽、投影 id）
也迁到与宿主无关的载体上**。
