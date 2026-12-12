# 04 — 前端实现

## 1. 组件树与落点

```
CanvasDock  (components/dock/CanvasDock.tsx)                       ← 不改
└── MediaTaskFormProvider  (composer/media-task-form.tsx)          ← 扩展 snapshot/apply 能力
    └── MediaComposerShell (composer/blocks/MediaComposerShell.tsx) ← 挂载助手
        ├── ComposerMediaSection / ComposerPromptSection            ← 继续作为真实表单
        └── ComposerConfigSection
            └── ModelConfigToolbar (forms/field-groups/…)           ← ✨ 入口按钮
                └── NodeFormAssistantPopover  ★ 新增
```

实际实现沿用现有功能边界，避免再造一套聊天消息栈：

| 文件 | 职责 |
|---|---|
| `composer/NodeFormAssistantPopover.tsx` | Popover、上下文条、固定链 composer、线程/WS 编排 |
| `composer/node-form-assistant.ts` | 安全快照、hash、三态派生和纯 patch |
| `agent-chat/components/NodeFormProposalCard.tsx` | 可编辑提案、词级/结构 diff、接受/忽略/还原 |
| `agent-chat/components/node-form-proposal-context.tsx` | 将当前表单快照与原子 apply 能力注入消息 part |
| `composer/media-task-form.tsx` | 节点 Yjs patch 与草稿 Zustand patch 的统一 provider 边界 |

视频视觉密度属于账号级 AI 上下文策略，而不是节点生成参数。现已在共享的 Agent 设置
`ContextSettingsSection` 增加“抽帧间隔（秒）”，默认 2、范围 1–10；它沿用 700ms
自动保存，不写入节点表单，也不会触发视频生成。

## 2. 快照生成（`use-form-snapshot.ts`）

```ts
const { form, mediaSlots, composerId } = useMediaTaskForm()
const values = useStore(form.store, (s) => s.values as NodeTaskFormValue)
const workflowId = useCanvasStore((s) => s.hydratedWorkflowId)

const snapshot = useMemo(() => buildSnapshot({ values, mediaSlots, workflowId, nodeId }), [...])
```

要点：
- 用 `useStore(form.store, …)` 取**当前**值，而不是 `node.data.config.task`——表单里
  可能有还没过 200ms debounce 落到 Yjs 的编辑，用户说"这句话不好"指的是他眼前看到的那句。
- 媒体槽只取结构信息（slot / slotItemId / order / mediaObjectId / sourceKind），
  不带 URL（服务端自己解析，客户端 URL 是带签名的短时凭证）。
- `baseHash` 用稳定 key 排序后的 JSON + FNV-1a（够用、无依赖、同步）。

## 3. 会话编排（`use-node-form-assistant.ts`）

```ts
const scope = { workflowId, nodeId, purpose: 'node_form' } as const
const thread = useAgentChatThread(scope, open)      // 既有 hook，scope 增加 nodeId
useAgentChatEvents(thread.activeThread?.id)         // 既有 WS
const messages = useInfiniteQuery(chatKeys.messages(threadId), …)

const send = (text: string) => createChatMessage(threadId, {
  parts: [{ type: 'text', text }],
  chainKey: 'production.node_form_revise',
  formTarget: snapshotRef.current,                  // ★ 每一轮都带当轮真实快照
  clientMessageId: crypto.randomUUID(),
})
```

`chat-keys.ts` 的 `scopeSegment` 需要把 `nodeId` 纳入，否则不同节点的线程列表会串缓存：

```ts
const scopeSegment = (scope) => [
  scope.workflowId ? `workflow:${scope.workflowId}` : `project:${scope.projectId ?? ''}`,
  scope.nodeId ?? '',
  scope.purpose ?? '',
].join('|')
```

**线程懒创建**：`useAgentChatThread` 已有"打开且列表为空则建一条"的行为，直接复用；
用户没点开过 ✨ 就永远不会产生 thread 行。

## 4. 三态派生与应用

```ts
// node-form-change-state.ts —— 纯函数，好测
export const changeState = (change: NodeFormChange, current: NodeTaskFormValue, slots: NodeMediaSlots)
  : 'pending' | 'applied' | 'stale' => {
  const now = currentValueOf(change, current, slots)
  if (deepEqual(now, change.after))  return 'applied'
  if (deepEqual(now, change.before)) return 'pending'
  return 'stale'
}
```

```ts
// apply-node-form-change.ts
export const applyChanges = (changes, ctx: {
  form, commitTask, mediaActions, current: NodeTaskFormValue, spec: ClientModelSpec,
}) => {
  let next = { ...ctx.current, params: { ...ctx.current.params } }
  for (const change of changes) {
    if (change.field === 'prompt') next.prompt = change.after
    if (change.field === 'param')  next.params = change.after === null
      ? omit(next.params, change.key) : { ...next.params, [change.key]: change.after }
    if (change.field === 'model')  next = { ...next, ...change.after,
      params: paramsForSpec(next.params, resolveClientModel(change.after)!) }   // 既有工具
    if (change.field === 'media')  mediaActions.onReorder(change.slot, change.after) // / onRemove
    if (change.field === 'media_add') addAllowListedMedia(change.slot, change.after.item)
  }
  setFormValues(ctx.form, next)   // ← 从 MediaComposerShell 抽到 forms/apply-form-value.ts
  ctx.commitTask(next)            // → Yjs 事务：协作同步 + 可撤销
}
```

一次点击"全部接受"必须**合成一次** `commitTask`，不是每条一次——否则 Yjs 里出现 N 个
中间态，协作者会看到闪烁，Ctrl+Z 也要按 N 次。

服务端已把 `media_add.refKey` 编译为确定的 `mediaObjectId`、媒体类型与 `slotItemId`；前端
只应用该编译结果，不自行解析资产名称。撤销会删除同一槽项，状态仍由真实媒体槽派生。

`setFormValues` 目前是 `MediaComposerShell.tsx` 的模块内私有函数，抽到
`forms/apply-form-value.ts` 供两处共用（它用 `dontRunListeners: true` 避免触发 200ms
listener 重复写 Yjs，正是我们需要的语义）。

## 5. 复用 `AgentMessageCard`，裁掉不相关能力

`AgentMessageCard`（431 行）+ `AgentMessageBubble`（571 行）承载的是画布级 AI 的全部
能力：链选择器、附件上传、计划卡、资产门户、线程历史菜单、stage binding……在一张
400px 的节点卡里这些**全是噪音**，而且 `AgentMessageBubble` 的 part 分发会把我们的新
part 也接管掉。

最终实现给 `AgentMessageCard` 增加可选 `composer` 与 `contextBar` 插槽，并用 `node`
surface 固定链、禁止附件和链选择器；消息列表、流式状态、错误重试、历史与新对话仍复用。

| 复用 | 不复用 |
|---|---|
| `use-agent-chat-thread.ts`（线程列表/创建/重命名） | 画布资源/设置入口 |
| `use-agent-chat-events.ts`（WS + 缓存合并） | `AgentChatComposer`（附件、链选择器） |
| `chat-message-cache.ts`（乐观消息、delta 合并） | `AgentChainPicker`（本卡链是固定的） |
| `AgentMessageCard` / `AgentRunTimeline` | `AgentAssetsPortalCard` 等 |
| `agent-markdown-security.ts` + `Streamdown`（正文渲染） | |
| `AgentThreadHistoryMenu`（多轮会话切换，M3） | |

`AgentMessageBubble` 里仍需为 `node_form_proposal` 加一个分支——画布级聊天窗若碰巧
渲染到这种 part（例如用户在大聊天窗里翻到这条线程），至少显示只读摘要而不是空白。

## 6. Popover 与画布的共处

```tsx
<Popover modal={false} open={open} onOpenChange={setOpen}>
  <PopoverTrigger asChild><NodeFormAssistantButton /></PopoverTrigger>
  <PopoverContent
    align="end" side="top" sideOffset={10}
    className="nodrag nowheel nopan w-100 …"
    data-mina-canvas-ignore="true"
    onOpenAutoFocus={(e) => e.preventDefault()}      // 不抢走 prompt 输入框焦点
    onInteractOutside={(e) => {                       // 点表单不关卡片
      if (e.target instanceof Element && e.target.closest('.mina-wc-dock-shell')) e.preventDefault()
    }}
  >
```

- `modal={false}`：不锁背景滚动、不设焦点陷阱，用户可以边看提案边改表单。
- `nodrag nowheel nopan` + `data-mina-canvas-ignore`：与 dock/AgentChatOverlay 完全一致的
  React Flow 事件隔离约定，否则卡片内滚动会缩放画布。
- 卡片打开时**不动** `useAgentChatUiStore`，避免触发 `CanvasDock` 的隐藏逻辑。

## 7. 审核反馈补充

- 接受变更后，`MediaTaskFormProvider` 发布 1.6 秒字段定位信号；表单外壳对 prompt、media、
  model/param 对应区域显示短暂 outline/背景脉冲。
- “忽略全部”只更新提案卡本地折叠状态。
- stale 卡的“按最新值重新生成”复用同一发送 mutation，在点击时重新抓取快照，避免把旧
  `baseHash` 再发一次。
- 上下文条明确标注当前节点或草稿作用域；历史按钮展示该作用域下的多条 thread。

## 8. 性能

| 风险 | 处理 |
|---|---|
| 快照每次 keystroke 重算 | 表单选择器驱动提案状态；真正发送时再次调用 `assistant.snapshot()` 取当前真值 |
| `diffWords` 长提示词卡帧 | before+after 超过 40k 字符直接显示 after，否则设置 100ms diff 超时 |
| 卡片开着时画布重渲染 | 卡片订阅 `form.store` 的**选择器**而非整个 store（仓库既有做法） |
| 多节点各自一条 WS | 卡片关闭即断开（`useAgentChatEvents` 依赖 threadId，传 undefined 即断） |

## 9. 与协作的关系

- 接受变更 = 一次 Yjs 事务 ⇒ 协作者实时看到，且落在同一个 undo 栈里。
- 协作者改了同一字段 ⇒ 本地提案自动变 `stale`（三态派生的直接收益），
  UI 显示"基准已变"，避免用一次点击悄悄覆盖别人的编辑。
- 会话本身是**账号级**的（chat_threads.account_id），协作者共享同一条节点会话线——
  这与"画布是共享的"一致；若后续要按人隔离，加 `created_by_user_id` 过滤即可。
