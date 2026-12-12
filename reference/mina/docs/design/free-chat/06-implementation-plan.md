# 06 — 落地计划

## 1. 工程地图

### API

```text
apps/api/src/
  db/schema.ts                         + free_chat_* 8 张表、chat_message_versions；chat_* 改列与索引
  app/free-chat-composition.ts         组装 free-chat 服务，把 ConversationContextSource /
                                       threadActivity 端口接到 ChatService，注册账户级 WS
  modules/chat/
    conversation-context.ts            端口类型（03 §3）
    chat.service.ts                    purpose 分支取上下文；版本操作；activity sink；每账户上限
    chat.drizzle-repository.ts         archiveAndRequeueAssistant / archiveTurnAndRequeue /
                                       selectMessageVersion；listMessages(laneId, aroundOrder)；
                                       写 preview / token_estimate；认领时的账户上限
  modules/agent/chains/conversation/free/
    chain.ts  prompt.ts  normalize-messages.ts(+test)
  modules/agent/chains/conversation/compact/
    chain.ts  prompt.ts（压缩标准）  chunking.ts(+test)
  modules/free-chat/
    free-chat.routes.ts(+test)         HTTP；归属断言
    free-chat-account-events.ts        账户级 WS 与 Redis 频道
    services/
      conversations.service.ts         创建（thread+旁表+线程 1）、列表、改名、置顶、已读、删除/撤销
      lanes.service.ts                 新建 / 激活 / 改名；carry → seed 冻结；携带预览
      messages.service.ts              发送（引用解析、钉修订、上限）、重新生成、编辑、切版本
      outputs.service.ts               收录、编辑（修订）、删除、列表
      presets.service.ts               库与组增删改排序、修订写入、复制、导入导出
      outline.service.ts
    context/
      assemble-lane-context.ts(+test)  装配算法（03 §3.1）
      seed.ts(+test)                   区间计算、裁剪、合并、按出身线程分流到轮次 / 参考记录（纯函数）
      render-reference.ts(+test)       参考记录渲染（纯函数）
      compaction-settlement.ts         runSettled 实现：摘要写入参考记录、置线程 ready / failed；直接带入原文
      auto-compaction.ts(+test)        设置解析（线程→对话→账户）、触发判断、折叠范围、检查点读写
      revision-cache.ts                不可变 LRU（按字节）
    repositories/
      free-chat.repository.ts  free-chat.drizzle-repository.ts
    import-boundaries.test.ts          free-chat 不 import agent/*、series/*、screenwriting/*；
                                       chat / agent 不 import free-chat
  client.ts                            手写新增路由到 ClientSchema
  test/doubles/free-chat/              内存仓储
```

### contracts / i18n / web

```text
packages/contracts/src/modules/free-chat/   preset / conversation / lane / output / outline schemas、
                                            context-budget.ts、limits.ts
packages/contracts/src/modules/chat/        purpose 'free_chat'、output_ref 片段、laneId/版本字段、列表参数
packages/contracts/src/modules/agent/       ChainKey 'conversation.free'、catalog surfaces
packages/i18n/messages/{en,zh-Hans}.json    free_chat_* 文案、错误码 messageKey
apps/web/src/features/chat-core/            M0 抽取
apps/web/src/features/free-chat/            04 §3
apps/web/src/routes/chat.tsx  chat.index.tsx  chat.$conversationId.tsx  chat_.presets.tsx
apps/web/src/app/admin-navigation.tsx       导航项
playwright.free-chat.config.ts  tests/free-chat-*.spec.ts
docs/architecture.md                        新增「Free Chat」一节（边界与运行时复用）
```

## 2. 里程碑

| # | 内容 | 验收 |
|---|---|---|
| M0 | 运行时扩展点：chat 端口（上下文装配、`runSettled`）、`chat_message_versions`、`chat_messages` 新列、`chat_assistant_runs.model`、每账户上限；web `chat-core` 抽取 | 画布 / 制片对话全部既有测试通过，行为不变；新列对既有对话写入正确 |
| M1 | 提示词库：表、服务、路由、`/chat/presets` 页、导入导出 | 新建 12 个提示词、排序、复制、导出再导入内容一致；修订在内容变化时才产生 |
| M2 | 对话与线程 1：创建、列表（keyset、分组、置顶、未读）、发送、流式、关窗继续、账户级 WS、`conversation.free` 链 | 发送后关闭页面，重开看到完整回复；另一个标签页列表实时出现“生成中→未读” |
| M3 | 多线程：新建（沿用当前 / 最近 N / 空白 / 自定义多来源逐轮挑选）、两种带入方式与默认规则、参考记录渲染与冻结、切回、只看某线程、从这里分叉、当前线程展开其他收起、上下文标记、携带预览 | 运行详情中的上下文与 01 §3.2 的定义逐条一致；其他线程的系统提示词与开场在任何组合下都不出现在请求里；单测覆盖种子与参考记录计算的所有组合 |
| M3b | AI 压缩为参考摘要：`conversation.compact` 链、分块压缩、`runSettled` 端口、摘要卡片（流式、停止、重新生成、编辑、冻结）、直接带入原文、失败恢复 | 压缩中关闭页面再打开能看到完成的摘要；发送后请求只含摘要 + 保留的原文轮次，且不含任何其他线程的提示词；首条消息后编辑返回 409 |
| M3c | 自动压缩：三级设置（账户 / 对话 / 线程）、检查点表、装配时按需压缩（含超窗触发）、压缩失败回退、压缩点展示、查看 / 编辑 / 撤销、立即压缩 | N=4、K=1 连发 5 轮，第 5 轮请求为“摘要 + 最近 1 轮 + 当前轮”；压缩调用失败时回复仍成功并提示；撤销后下一轮回到原文 |
| M4 | 消息操作：复制、重新生成（含换模型）、版本切换、编辑（最新就地 / 更早进新线程）、停止、失败恢复、运行详情上下文标签 | 运行中操作返回 409；版本切换后下一轮上下文使用所选版本 |
| M5 | 产出物：收录（整条 / 选区）、面板、编辑与修订、`@` 引用、引用标签预览 | 线程 1 收录，线程 3 引用，请求中出现钉住修订的正文；改产出物不影响已发送的历史 |
| M6 | 大纲与长对话：`/outline`、`aroundOrder` 跳转、`content-visibility`、裁剪提示 | 3000 条消息的对话滚动流畅；大纲跳到未加载位置正确锚定；超窗时提示正确 |
| M7 | 加固：上限、清理任务、Playwright、负载验证（05 §9）、canary 升级脚本 | SQL/轮相对 `conversation.general` ≤ +4；公平性与多副本场景通过 |

M1 与 M2 可并行（M2 先用“无提示词”线程）。每个里程碑独立可合并、可上线。

## 3. P2 及以后

- 自定义选择里的「让 AI 推荐」携带哪些历史（创建时一次性推荐、确认后冻结）；
- 快档模型生成标题；标题与正文搜索（`pg_trgm` 或知识库现有检索设施）；
- 选区引用（quote）片段；对话导出 Markdown；
- 输入框上下文用量指示（`约 32K / 128K`）；
- ~~跨对话引用产出物~~（已提前实施，见 01 §5）；产出物“发送到剧本工作台 / 资产库”（复制，不引用）；
- 平台精选提示词集（复用 `platform_default_packs` 的管理端模式）；
- 创意市场上架：`MarketKind` 加 `free_chat`，实现 `MarketPackSource`（库 = 商品），
  试用 = 隐藏的自由对话，沿用 `ChatMarketTrials`。

## 4. 测试落位

| 层 | 内容 |
|---|---|
| contracts | `estimateTokens`、`LaneCarrySchema`、导出格式 |
| API 单测 | `seed.ts` 全组合（none/inherit/recent/custom × 来源线程自身的携带方式 × 同 / 不同提示词 × 分叉）、`render-reference.ts`（只含消息、不含任何线程提示词、产出物只写名称、内容模式、超预算丢最旧轮）、装配预算裁剪按轮、消息归一、修订缓存 |
| API 请求级 | 每条新路由至少一条（归属、上限、409、422）；`test-offline.py` 跑 DB 集成：版本事务、认领账户上限、列表 keyset、purge 级联 |
| 边界 | `import-boundaries.test.ts` |
| Web 单测 | 04 §6 的纯函数 |
| E2E | `playwright.free-chat.config.ts`（假模型，不跑真实付费模型） |

## 5. 风险与回退

| 风险 | 应对 |
|---|---|
| 改 chat 运行时影响画布 / 制片对话 | M0 只加扩展点，`purpose` 分支外的代码路径不变；先跑完 chat 现有的可靠性、崩溃恢复、流式测试再合并 |
| 模型窗口估计不准导致频繁超窗 | 一次性降档重试；`ai_model_capabilities` 学习后收紧；运行详情可见估算值 |
| 开场助手消息在部分路由上被拒 | 归一规则并入 system（03 §3.3），按路由格式判断并有单测 |
| 账户上限认领子查询增加认领开销 | 部分索引只含 running 行；若压测显示热点，改为进程内计数 + 周期对账 |
| canary 升级 | `temp/free-chat-upgrade/upgrade.ts` 只建表、加列、加索引（约束名与 schema.ts 一致），先在一次性库演练；不对 canary 跑 `db:push` |
