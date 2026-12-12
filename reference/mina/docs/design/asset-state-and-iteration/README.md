# 资产状态与多轮迭代（Asset State & Iteration）设计

状态：已实现 v2（2026-09-01，补齐身份别名与重构审计问题）。目标读者：本仓库工程实现者。
本目录解决制片工作台三条 AI 链路（资产抽取 / 分镜文本 / 分镜转视频）在
**二次及后续交互**下的行为缺陷，并把资产从「描述 + 无语义图集」升级为
「身份 + 状态变体」模型。

前置设计：`docs/design/series-workbench/`（长剧工作台整体架构）、
`docs/design/agent-collaboration/`（V1/V2 agent 架构）。
本设计**不推翻**其中任何固定决策，只补齐它们没有覆盖的迭代语义。

---

## 1. 问题：不是七八个 bug，是三个缺失的抽象

对三条链路的二次交互做过完整代码追踪（实证行为见
[`01-problem-analysis.md`](./01-problem-analysis.md)）。表面症状很多，
但它们共享三个根因：

```text
缺失抽象 1 · 资产没有「状态」维度
  ├─ 第二集换装用错底图（回落到 identity_anchor 三视图提示词）
  ├─ 分镜转视频永远选第一集主图（primaryImage 是唯一解析路径）
  ├─ update_description 整段覆盖，一次性状态污染身份描述
  └─ AI 生成的图回绑不写 profile，manifest 里三张图零语义

缺失抽象 2 · 画布产物没有「身份宿主」
  ├─ 重跑分镜转视频 → 节点翻倍，旧节点成为看不见的死重
  ├─「运行本区」把新旧两套都跑一遍，视频费用翻倍
  ├─ orphanNodeIds 计算了但全仓无消费者
  ├─ projectedPlanItemKeys 账本按 planId 键控，跨轮次失效
  └─ 自由画布连账本都没有（projectionId 未传 → 随机 id）

缺失抽象 3 · 一轮运行没有「意图」
  ├─ 只能全量重跑，40 镜改 2 镜要付 40 次模型调用
  ├─ ungeneratedShotIds() 已实现但无人调用
  ├─ 计划链路读不回自己上一轮的产出（盲改）
  └─ documentTarget 带 selection 时读全文写选区（数据破坏）
```

补上这三个抽象，症状会一起消失；逐个打补丁则要打到每一个调用点。

## 2. 固定决策（继承自既有设计，不再讨论）

- 自由创作层 + 确定性编译层；chain 即包；durable run。
- 一切 AI 处理走 chat thread + chain runtime，不建第二套 AI 通道。
- 服务器永不写画布内容（Yjs 客户端所有）；plan 由客户端插入。
- @ref 资产引用协议；AssetScope（project | workflow）。
- 分镜没有第三张表：storyboard document 是 SSOT，画布节点靠 shotRef 绑定。
- 不引入 LangChain/LangGraph 等框架。

## 3. 本设计的核心立场

**S1 — 资产是三层，不是两层。**
`Asset`（身份，跨集恒定）→ `Variant`（状态：默认 / 染血 / 魔化 / 病中）
→ `Image`（该状态下的具体图，多角度）。状态是概念，图是它的渲染。
人物状态是变化最频繁的维度，值得一等公民字段，而不是塞进 description
或 tags 里靠字符串匹配。

**S2 — 计划产物的身份挂在领域对象上，不挂在 run 上。**
`PlanItem.identity` 由链路声明（`{kind:'shot', documentId, shotId}` /
`{kind:'asset_variant', variantId}`）。画布节点 id 由 identity 派生，
第二次编译同一个镜头 = upsert 同一个节点，而不是新建一套。

**S3 — 镜头身份的宿主是文档，不是集。**
`ShotRef` 从 `{episodeId, shotId}` 改为 `{documentId, shotId}`。
分镜表本来就是一份文档，shotId 本来就是文档内的 id；「集」只是文档的
一种归属方式。这一步同时解锁自由画布。

**S4 — 计划链路必须能读回自己的上一轮产出。**
文档链路有「当前草稿」（`story_documents.content`），计划链路没有。
补 `ChainContext.priorPlan`（`agent_plans` 读信封原文 + Yjs 快照读画布
现状 + 手改标记），这是 revise / 诊断 / 手改保护 / 可解释性四件事共同
的前提。

**S5 — revise 的默认实现是「诊断 → 选择 → 重写」，不是全量重写。**
`revise` = 自动诊断出 targetIds 的 `fill_gaps`。1 次诊断调用 + K 次
重写，取代 N 次盲改。用户在花钱前看到影响范围和理由。

**S6 — 发散与收敛由「产物有没有身份宿主」决定，不由 UI 位置决定。**
工作台 = 收敛型迭代（一个镜头一个节点，反复改进）；自由画布 = 发散型
迭代（一个想法多个变体，并排比较）。这不是两套逻辑，是同一条规则的
两个后果。`single_shot` 不声明 identity 因而每轮新建，是功能不是缺陷。

**S7 — 默认值必须有领域上的作用域。**
「本集绑定状态」（选图阶梯第 3 级）能成立，是因为「一集之内角色造型
统一」是叙事事实。自由画布没有这个事实，就不该有这个默认值——不为了
补齐能力表格而发明一个画布级全局状态。

**S8 — 资产身份必须能表达多名称，并能修复历史分裂。**
`Asset.name + aliases` 共同构成 scope 内身份键；新称谓通过
`link_identity` 归入已有资产，已经误建为另一资产时通过用户确认的事务型
merge 迁移变体、图、声音和本集绑定，并显式返回引用改写清单。抽取链路必须看到身份描述、别名和状态，
否则协议即使有操作字段也无法作出正确选择。

## 4. 五个决策（已拍板）

| # | 决策 | 理由 |
|---|---|---|
| D1 | Variant **建独立表**，不做 image 上的字段 | `variant.description` 是要进 manifest 和 prompt 的一等语义；`episode_assets.variantId` 需要稳定 FK 目标 |
| D2 | 镜头身份挂 **documentId**，不挂 episodeId | 自由画布与工作台共用一套幂等；分镜表本来就是文档 |
| D3 | `update_description` **收窄保留**，不废除 | 补录身份信息需要出口；与 `stateChanges` 明确分工 |
| D4 | 自由画布文档槽 **默认不开 + 显式「固定」提升** | 保住自由画布的无结构性；提升动作同时创建文档槽与身份宿主 |
| D5 | 状态引用用 **`@var_<asset-segment>-<state>`**（连字符） | 拉丁名称使用可读 slug；无法安全转写的名称使用 scope 内稳定序号（如 `char_1` / `var_1-modern`），展示名始终与 ref 分离，禁止退化成无意义哈希 |

## 5. 阅读顺序

| # | 文件 | 内容 |
|---|------|------|
| 1 | [`01-problem-analysis.md`](./01-problem-analysis.md) | 三条链路二次交互的**实证行为**（带 file:line）；四层机制；死代码清单 |
| 2 | [`02-asset-state-model.md`](./02-asset-state-model.md) | Asset→Variant→Image 表结构、`@var_` 语法、抽取协议、出图分派、选图四级阶梯、提示词契约、**无图资产的降级路径** |
| 3 | [`03-projection-identity.md`](./03-projection-identity.md) | `PlanItem.identity`、节点 id 派生、upsert 语义、`ShotRef` 迁移、手改保护 |
| 4 | [`04-run-intent.md`](./04-run-intent.md) | `RunIntent` 判别联合、两段式 revise、`priorPlan`、handoff、规则固化、`DocumentRunFrame` |
| 5 | [`05-hosts-and-scopes.md`](./05-hosts-and-scopes.md) | 三种宿主、收敛/发散原则、自由画布文档槽提升、能力矩阵 |
| 6 | [`06-implementation-plan.md`](./06-implementation-plan.md) | 四个波次、依赖顺序、回归矩阵、测试清单、删除清单 |
| 7 | [`07-contracts-and-ui.md`](./07-contracts-and-ui.md) | REST 契约与手写路由映射、prompt-pack 播种、i18n、资产库/镜头表 UI、与 series-workbench 的修订关系 |

## 6. 落地决议

实现阶段已关闭原 O1–O6：

| # | 落地结果 |
|---|---|
| O1 | 同类偏差影响至少 3 镜时才返回可固化的 prompt module 建议；必须由用户确认后才写入当前活动包。 |
| O2 | preflight 为软确认；发现缺图或运行后 stale 风险时展示影响范围，保留继续执行。 |
| O3 | fallback 在 storyboard run 的共享编译状态中按 variant 去重，character / scene / prop 使用同一解析与回绑路径。 |
| O4 | 自由画布的 assistant 分镜消息卡提供「固定为本画布的分镜表」，固定后创建/更新 workflow-scoped 文档槽。 |
| O5 | 本集资产阶段提供 extraction / curation 模式切换。 |
| O6 | 删除变体时事务内清空对应本集绑定，使 resolver 回落到 default；正文中的失效 `@var_` 在解析/编译调整报告中按未知引用暴露，不静默改写用户文档。 |
| O7 | 资产与 summary 增加 aliases；抽取增加 `identityLinks`，curation 增加 `link_identity` / `merge_asset`，资产库提供手工合并入口。 |
| O8 | 抽取改用与系统说明同源的 identity-card renderer，包含别名、身份摘要和已有状态；已有 stateKey 只做本集绑定，不再被 normalize 丢弃。 |
| O9 | 本集「补齐缺图」直接发送 `fill_gaps(variantRefs)`，跳过抽取调用；缺少继承图时在同一计划内先生成祖先状态并以 node output 接续。 |
| O10 | 工作台 cut 对话和分镜文本对话默认 `revise`；明确镜号走确定性匹配，未命中才使用一次模型诊断并返回确认卡。 |

## 7. 开发阶段前提

当前处于开发阶段，`bun run db:reset:push` 可用，**表结构可推倒重来**，
无迁移兼容包袱。所有 schema 变更直接改 `apps/api/src/db/schema.ts`
并 push，不写增量迁移。
