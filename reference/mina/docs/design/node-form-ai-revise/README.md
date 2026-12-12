# 画布节点表单 · AI 优化（悬浮聊天 + 变更提案）

> 目标：在画布节点表单上提供与制片工作台「选中剧本 → 悬浮聊天卡改写」同构的能力。
> 点击表单上的「AI 优化」，弹出悬浮聊天卡；当前表单的**媒体 / 提示词 / 模型配置**
> 自动成为上下文；AI 每轮给出**可视 diff 的变更提案**；用户逐条或整体接受，
> 接受即写回表单；对话可持续多轮，AI 能感知历史上改过什么、用户接受了没有。

> 实施状态（2026-09-01）：已落地。合约、持久化会话、流式链、确定性提案编译、
> 悬浮卡、可编辑 diff、逐条/整组接受、还原、草稿态、媒体槽、可信结果/上游上下文、
> 视频关键帧、故事资产引用和原子 Yjs 写回均已接通；
> 详见 `06-implementation-result.md`。

## 1. 结论先行

**这个功能只需要在一个地方实现，三处画布同时具备。**

三处「画布」在代码里收敛到同一条渲染链：

```
/canvas/$workflowId （自由画布 / 项目里点开的画布）
        └── WorkflowCanvasPage ─┐
                                ├── CanvasHost ── WorkflowCanvas ── CanvasDock
studio/$projectId/$episodeId    │                                        │
（制片工作台集画布）             │                     MediaTaskFormProvider（表单 SSOT）
        └── EpisodePage ────────┘                                        │
                                                              MediaComposerShell（表单 UI）
```

- `apps/web/src/features/workflow-canvas/composer/media-task-form.tsx` 是**唯一**的表单状态源
  （TanStack Form + `commitTask` → Yjs）。
- `apps/web/src/features/workflow-canvas/composer/blocks/MediaComposerShell.tsx` 是**唯一**的表单 UI。
- 因此：入口按钮加在 `ModelConfigToolbar`，助手挂在 `MediaTaskFormProvider` 之下，
  自由画布 / 项目画布 / 工作台集画布**零额外适配**。
- 空态草稿（dock 的 `kind: 'draft'`）走同一套 provider，天然也能用。

## 2. 技术选型（全部复用现有基建，新增依赖 0 个）

| 关注点 | 选型 | 复用的既有实现 |
|---|---|---|
| 悬浮卡片 | Radix `Popover` + `modal={false}`，锚定 dock 工具条按钮 | `packages/ui/src/components/popover.tsx`（工作台选区卡同款） |
| 画布内事件隔离 | `nodrag nowheel nopan` + `data-mina-canvas-ignore` | `CanvasDock` / `AgentChatOverlay` 现有做法 |
| 多轮对话与记忆 | 复用 chat thread（新增 `purpose='node_form'` + `node_id` 列） | `chat` 模块全套：持久化、WS 流式、重试、LLM trace、计费 |
| 结构化输出 | `streamText` + JSON 输出协议 + 解析/修复轮 | `core/runtime/protocol-completion.ts`、`json-protocol.ts` |
| 合法参数空间 | `z.toJSONSchema(modelSpec.paramsSchema)` 注入提示词 + 服务端二次校验 | `tasks/models/model-registry.ts`（每个模型自带 `paramsSchema` + `capabilities`） |
| 提示词 diff | `diffWords`（`diff@9`，已装） | `packages/contracts/src/modules/series/document-diff.ts` 同款 |
| 逐条接受 | 字段级 change + per-change 决策 | `DocumentDiffViewer` 的 per-hunk accept/reject 心智 |
| 写回表单 | `form.setFieldValue(..., {dontRunListeners})` + `commitTask` | `MediaComposerShell.setFormValues` |
| 协作与撤销 | Yjs 事务，天然同步给协作者、天然可 Ctrl+Z | `sync/yjs/workflow-yjs-commands.ts` |

**不引入** Floating UI（Radix 已内置）、不引入 react-diff-viewer（自绘 3 种 diff 行足够）、
**不使用** `streamObject`/`generateObject`（AI SDK 6 已弃用，且仓库的
`streamText + 协议解析 + 修复轮` 已经提供 trace / step 事件 / 错误分类，换掉会丢基建）。

## 3. 核心机制：AI 凭什么"知道改过什么"

不靠模型自己记住提案，靠**每一轮都把当前表单真实快照重新喂进去**：

```
第 1 轮  用户「光线太平」+ 快照A  →  AI 提案 P1（prompt: A→B）
        用户接受 → 表单变成 B（Yjs）
第 2 轮  用户「还是不满意」+ 快照B  →  模型看到：历史里提过 P1，且当前值 == P1.after
                                      ⇒ 推断"用户接受了 P1"，在 B 上继续改
第 2'轮 用户没接受，快照仍是 A     ⇒ 模型看到当前值 == P1.before
                                      ⇒ 推断"用户拒绝了 P1"，换个方向改
```

历史由 `historyForChain(messages, chainKey)` 提供（thread 内只有本链的轮次），
当前状态由每条用户消息附带的 `formTarget` 快照提供。**状态优先于叙述**——
这也让"接受/拒绝"不需要任何额外的服务端状态表。

## 4. 文档索引

| 文件 | 内容 |
|---|---|
| `01-interaction-and-ui.md` | 交互设计、卡片结构、状态机、可访问性、研究结论落地 |
| `02-contracts-and-data.md` | 新合约（快照 / 变更 / 提案 part）、DB 变更、i18n |
| `03-chain-runtime.md` | 新链 `production.node_form_revise`、提示词、确定性校验层 |
| `04-frontend.md` | 组件树、hook、应用路径、状态派生、性能与协作 |
| `05-implementation-plan.md` | 分阶段落地、文件清单、测试策略、风险 |
| `06-implementation-result.md` | 最终落点、设计调整、验证结果与部署要求 |

## 5. 里程碑

| 阶段 | 交付 | 规模 |
|---|---|---|
| M1 | 合约 + DB + 链路骨架（纯文本回复，无提案） | 已完成 |
| M2 | 提案协议 + 校验层 + 提案卡（prompt/params diff） | 已完成 |
| M3 | 悬浮卡完整交互（逐条接受、陈旧检测、历史、模型切换提案） | 已完成 |
| M4 | 媒体槽提案、草稿态、可信结果/上游视觉上下文、故事资产 `@ref` | 已完成 |
