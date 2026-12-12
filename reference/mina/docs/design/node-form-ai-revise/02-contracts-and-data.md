# 02 — 合约与数据模型

开发期方针沿用仓库既定：直接改列、不留兼容层。

## 1. 新合约文件

`packages/contracts/src/modules/canvas/node-form-revise.schemas.ts`

### 1.1 表单快照（客户端 → 服务端）

每条用户消息都带一份**当前真实表单值**。这是"AI 能感知改过什么"的机制来源。

```ts
export const NodeFormMediaItemSchema = z.object({
  slot: MediaSlotNameSchema,          // referenceImages / firstFrame / ...
  slotItemId: id,
  order: z.number().int().min(0),
  source: NodeFormMediaSourceSchema,  // media_object / external_url / node_output
  /** 以下字段仅由服务端解析和覆盖 */
  mediaKind: MediaObjectKindSchema.optional(),
  resolvedMediaObjectId: id.optional(),
  visualContext: z.array(NodeFormVisualSchema).max(3).optional(),
})

export const NodeFormSnapshotSchema = z.object({
  workflowId: id,
  /** 草稿态（dock 空态 composer）为空 */
  nodeId: id.optional(),
  nodeTitle: z.string().trim().max(200).optional(),
  kind: TaskKindSchema,               // image_generation | video_generation
  provider: z.string().min(1),
  model: z.string().min(1),
  prompt: z.string().max(20_000),
  params: z.record(z.string(), z.unknown()),
  mediaSlots: z.array(NodeFormMediaItemSchema).max(32).default([]),
  /** 当前成功任务的配置、资源结构和可用视觉帧，仅由服务端填充 */
  outputContext: NodeFormOutputContextSchema.optional(),
  /** 快照指纹；提案带回它，用于陈旧检测 */
  baseHash: z.string().min(8).max(128),
})
```

`baseHash`：客户端对 `{kind,provider,model,prompt,params,mediaSlots}` 做稳定序列化后取
FNV-1a / SHA-256 前 16 位。**只用于展示级陈旧提示**，真正的判定见 01 章的三态派生
（逐字段比对，粒度更细，不会因为无关字段变动就把整张提案打成 stale）。

### 1.2 变更提案（服务端 → 客户端）

```ts
export const NodeFormChangeSchema = z.object({
  id: z.string().min(1).max(64),        // 稳定 id，逐条决策用
  reason: z.string().trim().min(1).max(600),
}).and(z.discriminatedUnion('field', [
  z.object({ field: z.literal('prompt'), before: z.string(), after: z.string().max(20_000) }),
  z.object({
    field: z.literal('model'),
    before: ModelRefSchema, after: ModelRefSchema,       // {kind,provider,model}
    /** 切模型会重置的参数键，服务端算好，UI 直接警示 */
    resetParamKeys: z.array(z.string()).max(32).default([]),
  }),
  z.object({
    field: z.literal('param'),
    key: z.string().min(1).max(64),
    before: z.unknown(),
    /** null = 删除该参数，回落模型默认值 */
    after: z.unknown(),
  }),
  z.object({
    field: z.literal('media'),
    op: z.enum(['remove', 'reorder']),
    slot: MediaSlotNameSchema,
    before: z.array(id).max(32),
    after: z.array(id).max(32),
  }),
  z.object({
    field: z.literal('media_add'),
    slot: MediaSlotNameSchema,
    before: NodeFormMediaAddValueSchema,
    after: NodeFormMediaAddValueSchema,
  }),
]))

export const NodeFormProposalSchema = z.object({
  summary: z.string().trim().min(1).max(600),
  baseHash: z.string().min(8).max(128),
  changes: z.array(NodeFormChangeSchema).min(1).max(24),
})
```

**`before` 一律由服务端从快照回填，不接受模型输出。** 模型只产出 `after` + `reason`。
理由：模型编造的 "before" 会画出一张**看起来正确但事实错误**的 diff，这是本功能最
危险的失败模式。

### 1.3 媒体操作与资产白名单

模型可以 `remove` / `reorder` 已有槽位项，也可以用 `media_add` 建议加入本轮故事资产清单
中的图片或声音。模型只能输出稳定 `refKey`，不能输出 `mediaObjectId`；服务端按本轮已选
资产白名单解析并校验账号作用域、媒体类型、目标槽和模型容量，再把确定的媒体对象写入提案。
清单外 ref、编造 ref 和不兼容槽位一律丢弃，旧 `media` 消息仍按原协议解析。

### 1.4 Agent 视频视觉配置

节点表单视频采样复用账号级 `agent_context_settings.defaults` JSONB，不新增数据库列：

```ts
visualContext: {
  videoFrameIntervalSeconds: z.number().int().min(1).max(10).default(2),
}
```

旧记录缺少 `visualContext` 时由 Zod 在读取时补齐默认值；Web 的 Agent 设置自动保存同一
`GET/PUT /agent/context-settings` 合约，修改后从下一轮节点表单 AI 对话开始生效。

## 2. chat 合约扩展（`packages/contracts/src/modules/chat/chat.schemas.ts`）

```ts
// 1) 新 thread 用途 + 节点归属
export const ChatThreadPurposeSchema = z.enum([
  'series_style', 'series_script', 'episode',
  'node_form',                                   // 新增
])
ChatThreadSchema           .extend({ nodeId: id.optional() })
CreateChatThreadSchema     .extend({ nodeId: id.optional() })
ListChatThreadsQuerySchema .extend({ nodeId: id.optional() })

// 2) 用户消息携带表单快照（与 documentTarget 同级的 run 语义字段）
CreateChatMessageSchema.extend({ formTarget: NodeFormSnapshotSchema.optional() })

// 3) 新的 assistant part
export const ChatNodeFormProposalPartSchema = NodeFormProposalSchema.extend({
  type: z.literal('node_form_proposal'),
})
// 加进 ChatMessagePartSchema 的 discriminatedUnion
```

`CreateChatMessagePartSchema`（用户可发的 part）**不动**——快照走 `formTarget` 字段，
不是消息内容。这样历史里不会塞满一堆巨大的 JSON 气泡。

## 3. 链目录（`packages/contracts/src/modules/agent/chain.schemas.ts`）

```ts
ChainKeySchema: [..., 'production.node_form_revise']
// family: 'production'，resultKind 需要新增 'form_changes'
ChainResultKindSchema: ['text','asset_changes','episode_changes','plan','form_changes']
```

## 4. DB 变更（`apps/api/src/db/schema.ts`）

```ts
// chat_threads：节点会话作用域
nodeId: text('node_id'),                    // 无外键：节点是 Yjs 里的实体，不是表
index('chat_threads_account_workflow_node_status_updated_idx')
  .on(table.accountId, table.workflowId, table.nodeId, table.status, table.updatedAt, table.id),

// chat_assistant_runs：快照随 run 持久化，重试/恢复才能复现同一上下文
formTarget: jsonb('form_target').$type<NodeFormSnapshot>(),
```

不能用唯一索引限制 `(workflowId,nodeId)`，因为产品保留显式“新建对话”和历史切换。
首次懒加载走 `ensure=true`：repository 在事务里对作用域取 PostgreSQL advisory lock，
再查找最近的 active thread；显式新建走普通 insert。草稿态把 `nodeId IS NULL` 作为独立
作用域，同样由 advisory lock 防止并发首开产生重复会话。

### 节点被删除怎么办

不做级联（没有外键）。`node_form` 线在节点消失后成为孤儿，由两处兜底：
1. 打开卡片时按 `nodeId` find-or-create，孤儿线不会被再次打开；
2. 画布删除时 `chat_threads.workflow_id` 的既有清理路径连带处理。

## 5. i18n

`packages/i18n/messages/{en,zh-Hans}.json` 新增（沿用 `workflow_canvas_` / `agent_chain_` 前缀）：

```
workflow_canvas_ai_revise                 ✨ AI 优化 / Refine with AI
workflow_canvas_ai_revise_placeholder     说说哪里不满意…
workflow_canvas_ai_revise_context         {images} 张参考图 · {model} · {params}
workflow_canvas_ai_revise_changes         {count} 处变更
workflow_canvas_ai_revise_accept_all      全部接受
workflow_canvas_ai_revise_applied         已应用
workflow_canvas_ai_revise_revert          还原
workflow_canvas_ai_revise_stale           基准已变，接受将覆盖当前值
workflow_canvas_ai_revise_model_reset     切换后 {count} 个参数将被重置
workflow_canvas_ai_revise_applied_toast   已应用 {count} 处变更 · Ctrl+Z 可撤销
agent_chain_production_node_form_revise_title / _description
```
