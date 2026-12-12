# 05 — 落地计划

> 状态：M1–M4 已完成。当前结果、上游输出、视频关键帧和故事资产 `@ref` 的闭环增量
> 也已落地，详见 `06-implementation-result.md`。

## M1 · 链路打通（只回自然语言，不给提案）

目标：在节点表单上点 ✨ 能开一张卡，发一句话，AI 带着**当前表单上下文**回一段话，
多轮有记忆。此时还没有 diff。

| # | 文件 | 动作 |
|---|---|---|
| 1 | `packages/contracts/src/modules/canvas/node-form-revise.schemas.ts` | 新建：`NodeFormSnapshotSchema` |
| 2 | `packages/contracts/src/modules/chat/chat.schemas.ts` | `purpose` 加 `node_form`；thread 加 `nodeId`；`CreateChatMessageSchema` 加 `formTarget` |
| 3 | `packages/contracts/src/modules/agent/chain.schemas.ts` | `ChainKeySchema` 加 `production.node_form_revise`；`ChainResultKindSchema` 加 `form_changes` |
| 4 | `apps/api/src/db/schema.ts` | `chat_threads.node_id` + 两条部分唯一索引；`chat_assistant_runs.form_target` |
| 5 | `apps/api/src/modules/chat/{chat.service,chat.drizzle-repository,chat-mappers,chat.routes}.ts` | `formTarget` / `nodeId` 透传 |
| 6 | `apps/api/src/modules/chat/assistant-responder.ts` | 输入类型加 `formTarget` |
| 7 | `apps/api/src/modules/agent/chains/production/node-form-revise/{chain,prompt}.ts` | 新链（先 `resultKind: 'text'` 走通） |
| 8 | `apps/api/src/modules/agent/chains/prompt-pack/{en,zh-Hans}/production.node_form_revise.md` | 提示词模块（缺文件会编译失败） |
| 9 | `apps/api/src/modules/agent/chains/index.ts` | 注册 |
| 10 | `apps/web/.../form-assistant/{use-form-snapshot,use-node-form-assistant}.ts` | 快照 + 会话 |
| 11 | `apps/web/.../form-assistant/{NodeFormAssistantButton,NodeFormAssistantCard,NodeFormMessageList}.tsx` | 卡片骨架 |
| 12 | `apps/web/.../forms/field-groups/ModelConfigToolbar.tsx` | 挂 ✨ 按钮（M1–M3 用 `composerId !== 'draft'` 门控，草稿态到 M4 才开） |
| 13 | `apps/web/src/features/workflow-canvas/agent-chat/api/chat-keys.ts` | scope 纳入 `nodeId` |
| 14 | `packages/i18n/messages/{en,zh-Hans}.json` | 文案 |

**验收**：三处画布（`/canvas/$workflowId` 自由画布、项目里点开的画布、
`studio/$projectId/$episodeId` 集画布）打开同一个节点表单，✨ 都在；
问"当前用的什么模型"，AI 能正确复述模型、参数与参考图数量。

## M2 · 提案协议与 diff

| # | 文件 | 动作 |
|---|---|---|
| 1 | `node-form-revise.schemas.ts` | 加 `NodeFormChangeSchema` / `NodeFormProposalSchema` |
| 2 | `chat.schemas.ts` | 加 `ChatNodeFormProposalPartSchema` 进 part union |
| 3 | 链目录 `schema.ts` | 输出协议 zod + `jsonProtocolParser` |
| 4 | 链目录 `validate.ts` + `validate.test.ts` | ★ 确定性校验层 |
| 5 | 链目录 `chain.ts` | `runProtocolCompletion` + 校验 + 产出两个 part |
| 6 | `apps/api/.../core/runtime/messages.ts` | `historyPartText` 加新 part 的一行摘要 |
| 7 | `apps/web/.../forms/apply-form-value.ts` | 从 `MediaComposerShell` 抽出 `setFormValues` |
| 8 | `apps/web/.../form-assistant/{node-form-change-state,apply-node-form-change}.ts` | 三态派生 + 应用 |
| 9 | `apps/web/.../form-assistant/NodeFormProposalCard.tsx` + `diff/*` | 提案卡与三种 diff 行 |
| 10 | `apps/web/.../agent-chat/components/AgentMessageBubble.tsx` | 新 part 的只读兜底分支 |

**验收**：说"画幅换成横屏、提示词加黄昏侧逆光"，卡片给出 2 条变更；
逐条接受后表单可见变化；Ctrl+Z 一次全部回退。

## M3 · 完整交互

- 逐条 accept/reject + 全部接受 + 忽略
- `stale` 二次确认、`applied` 还原
- 上下文条（参考图数 / 模型 / 关键参数）+ 快照详情弹层
- 多轮会话切换（复用 `AgentThreadHistoryMenu`）+ 新对话
- 接受后表单字段高亮 1.5s
- 权限（viewer 隐藏入口）、`Esc` / `Cmd+Enter`
- 模型切换提案的 `resetParamKeys` 警示

## M4 · 增量

- 媒体槽 `remove` / `reorder` 提案
- 草稿态（dock 空态 composer）支持：`nodeId` 为空的会话线
- `storyAssets: true`：AI 可建议 `@ref` 资产引用（对齐 @ref 资产引用协议）
- 视频节点特有参数（时长、首尾帧）的专用 diff 呈现

完成补充：当前节点/上游任务结果由服务端可信解析；视频复用持久化首帧/封面/尾帧并提供
有界临时抽帧降级；故事资产使用 `refKey → mediaObjectId` 白名单编译；提案卡已提供全部
忽略、陈旧一键重生成和应用字段高亮。

## 测试策略

| 层 | 内容 |
|---|---|
| `validate.test.ts`（重点） | 非法参数键 / 越界值 / 未知模型 / 不兼容媒体能力 / `after===before` / 超量截断 / 整批参数回滚 |
| `node-form-change-state.spec.ts` | 三态派生：协作者改动 → stale；接受 → applied；撤销 → pending |
| `apply-node-form-change.spec.ts` | 多条合成一次提交；切模型时参数按 `paramsForSpec` 迁移 |
| `use-form-snapshot.spec.ts` | 未落 Yjs 的编辑进入快照；媒体只带结构不带 URL |
| chain 集成测试 | 沿用 `agent-responder.test.ts` 的 stub 模型工厂，断言 part 结构 |
| E2E（`tests/`，Playwright 已配） | 三处画布各一条：开卡 → 发送 → 接受 → 表单变化 → 撤销 |

## 风险与对策

| 风险 | 对策 |
|---|---|
| 模型编造不存在的参数键/值 | 确定性校验层丢弃；宁可少给提案 |
| diff 里的 `before` 与用户看到的不一致 | `before` 一律服务端从快照回填，模型无权提供 |
| 提案基于旧值覆盖协作者编辑 | 三态派生 + `stale` 二次确认 |
| 历史膨胀导致成本与困惑 | 新 part 在历史里压成一行摘要；现状只由当轮快照提供 |
| 节点删除留下孤儿会话 | 无外键 + 按 nodeId find-or-create，孤儿不可达；随画布清理 |
| 与画布级 AI 聊天的心智混淆 | 文案上明确"只改这个节点"；卡片不提供链选择器 |
| 半截 JSON 渲染出错误 diff | 提案卡只在解析成功后整体出现 |

## 需要提前确认的产品口径

1. **会话是账号共享还是按用户隔离？** 本方案默认共享（与画布共享一致）。
2. **接受变更后是否自动运行？** 本方案默认**不自动运行**。
3. **节点卡与画布级 AI 聊天窗能否同时开着？** 本方案默认可以（互不隐藏）。
