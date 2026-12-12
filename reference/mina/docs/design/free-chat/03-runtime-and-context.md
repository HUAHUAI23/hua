# 03 — Agent 运行时与上下文

> 立场：自由对话是**单代理、无工具、上下文可控**的对话 agent。它的难点不在
> 编排，而在三件事：回复必须在服务端跑完（关窗不中断）；每次发给模型的上下文
> 必须由代码确定、可解释、可复现；在多租户下每轮的成本（SQL、token、内存）
> 有上界。

## 1. 一轮的完整链路

```text
POST /api/free-chat/conversations/:id/messages
 1  free-chat 路由：断言归属；FreeChatMessagesService.send
 2  校验 laneId、上限；解析 output_ref → 钉 revision；估算本轮 token
 3  ChatService.createMessage(chainKey='conversation.free', laneId, parts)
      └ 单事务：user + assistant 消息、run(queued)、旁表 last_message 更新   ← 现有事务内多写一行
 4  scheduleAssistantRunDrain(threadId)       ← 现有，受进程运行槽 + 每账户上限约束
────────────────────────── 请求返回，之后与浏览器无关 ──────────────────────────
 5  claimNextAssistantRun → generateAssistantResponse（心跳、截止、所有权）  ← 现有
 6  executeAssistantResponse：
      purpose='free_chat' → contextSource.assemble(run)        ← 新端口（§3）
      其余 → listAssistantContext(limit 24)                       ← 原样
 7  AgentResponder → chain 'conversation.free' 执行器                ← 新链（§4）
      streamChainText：渠道池路由、首包/空闲时限、输出上限自适应、追踪
 8  LiveChatStream：50ms 合并 delta → WS + Redis 在途文本               ← 现有
 9  落库：assistant 部件 + preview + token_estimate（实际 output tokens）
10  chargeUsage；agent_llm_calls 记录；activity sink → 账户级 WS          ← 现有 + 新 sink
```

第 5–10 步完全在服务端；浏览器断开不影响。重新连接时：

- 会话内：WS `chat.connected` 后客户端请求快照，`getLiveSnapshot` 从本副本内存或
  Redis 在途文本补齐（现有 `chat-stream-consumer` 的序号与偏移保证不重不漏）；
- 列表：账户级通道推 `running=false, unread=true`，左侧列表出现未读点。

## 2. “关窗不中断”的保证从哪里来

全部来自现有 chat 运行时，自由对话不改其语义，只在测试里补齐自由对话路径：

| 情形 | 机制 |
|---|---|
| 浏览器关闭 / 刷新 | 运行与请求解耦（第 4 步后返回） |
| API 进程重启 / 发布 | 运行行是 durable 的；`reconcileAssistantRuns` 回收陈旧 `running` 并重排 |
| 多副本 | 任意副本认领；取消经 `CHAT_CONTROL_CHANNEL` 跨副本；在途文本在 Redis |
| 上游抖动 | 渠道池可证明未受理才切换；流式按首包 / 空闲判活，不按总时长误杀 |
| 已输出部分后失败 | 不自动重试（避免重复文字），消息标失败 + 恢复卡片（`aiFailureRecovery`） |

## 3. 上下文装配端口

chat 模块新增端口（`ChatServiceOptions.conversationContext`），chat 不 import free-chat：

```ts
/** modules/chat/conversation-context.ts */
export interface ConversationContextSource {
  /** Called only for threads with purpose 'free_chat'. */
  assemble(run: ChatAssistantRun, thread: ChatThread, control: AssistantRunControl): Promise<AssembledConversation>
}

export interface AssembledConversation {
  system: string                 // preset revision's system prompt, or the default persona
  opening?: string               // preset revision's assistant prompt
  references: string[]           // frozen <reference_transcript> blocks, chronological
  history: ChatMessage[]         // chosen messages, oldest first, current turn last
  report: ContextReport          // shown in run details and as a notice when trimmed
}

export interface ContextReport {
  laneId: string
  // references include kind 'transcript' and 'summary' blocks
  presetRevision?: { presetId: string; revision: number }
  includedMessages: number       // turns carried as turns + own turns
  references: Array<{ sourceLaneId: string; turns: number; tokens: number }>
  omittedTurns: number           // dropped by the budget, oldest first
  omittedReferences: number      // whole reference blocks dropped by the budget
  compaction?: { seq: number; upToOrder: number; created: boolean; failed?: boolean }  // checkpoint used / written this turn
  estimatedInputTokens: number
  budgetTokens: number
}
```

`GenerateAssistantMessageInput` 增加可选字段 `conversation?: AssembledConversation`，
由 chat 服务填入、链执行器读取。`ContextReport` 作为一个 `chat.run.step`
（`kind: 'chain'`, `stepId: 'context'`）发布并持久化，运行详情可见。

### 3.1 装配算法（`free-chat/context/assemble-lane-context.ts`）

```text
输入：run（含 userMessageId、model 覆盖）、lane（seed、references）、模型窗口 W
 1  presetRevision ← LRU(presetId, revision)                       命中率≈100%，不可变
    references    ← free_chat_lane_references where lane_id=$lane（主键范围，通常 0–3 行；
                    与第 3 步并行，可按 lane 缓存——冻结后不变）
 2  budget = W − reserveOutput − tokens(system) − tokens(opening) − tokens(references) − tokens(本轮用户消息)
      reserveOutput = min(模型输出上限, 16K)；W 未知时取 64K（05 §4）
      预算不足时先丢最旧的参考记录块（整块），仍不足 → FREE_CHAT_CONTEXT_TOO_LARGE（不调模型、不计费）
 3  元数据扫描（只读 id/role/status/order/token_estimate/lane_id，不读 jsonb）：
      自身：  thread_id=$t and lane_id=$lane and order_index < $current  order by order desc
      种子：  按 seed 区间倒序逐段同样扫描
      合并为一条 SQL（区间用 unnest 展开成 OR 条件），按 order 倒序 LIMIT 400
 4  过滤“可进上下文”的消息（01 §6.3），按轮倒序累加 token_estimate，超预算即停
      —— 以“轮”为单位裁剪，不拆开一问一答
 5  只对选中的 id 读部件：chat_message_parts where message_id = any($ids)
 6  output_ref 展开：(outputId, revision) 主键点查（LRU），在原用户消息内替换为 <output> 块
 7  附件：沿用 ChatAttachmentReader（最新一条多模态，历史降级为文本说明）
```

一轮固定 **2–3 条读 SQL**（第 3、5 步，参考记录一条且可缓存；第 6 步大多命中缓存），
与轮数、种子段数、来源线程数无关。
第 3 步的 `LIMIT 400` 是兜底：模型窗口再大，单轮也不会去扫上千行元数据；
超过 400 条可进上下文的消息才会触发 §5 的裁剪提示。

### 3.2 消息顺序与前缀缓存

```text
[system]     preset.systemPrompt                         ← 线程内恒定
[assistant]  preset.assistantPrompt（开场，可空）           ← 线程内恒定
[user]       <reference_transcript> × N（参考记录，可无）     ← 线程内恒定（创建时冻结）
[user/assistant …] 种子历史 → 本线程历史（按 order）        ← 只追加
[user]       本轮（引用已展开、附件）                       ← 末尾
```

- **其他线程的系统提示词与开场永不进入**：参考记录与种子都只由消息构成（01 §3.2）。
- 参考记录放在开场之后、真实轮次之前：它是背景资料，不是对话的一部分；作为一条
  user 消息发送，归一时若与后续首条 user 相邻则合并（§3.3），满足严格交替的路由。
  框定说明是参考记录块的一部分，只在用户选择了参考记录时出现（01 §3.3）。
- 只在末尾追加 → OpenAI / DeepSeek / Qwen 等自动前缀缓存天然命中；
  对 Anthropic 系路由，在 system 末尾与“上一轮最后一条消息”上打 `cache_control`
  （由 `streamChainText` 的 provider options 统一处理，链执行器不感知厂商）。
- 引用展开在**发送当时那条用户消息**内部，之后不变；产出物改了也不回写旧消息，
  前缀永远稳定（要用新内容就重新引用）。
- 裁剪（§5）只从最旧端丢整轮；一旦开始裁剪，每次多丢一个“裁剪步长”（默认 8 轮）
  而不是每轮丢 1 轮——否则前缀每轮都变，缓存永远不命中。

### 3.3 跨厂商的消息归一

`conversation.free` 执行器在交给 `streamChainText` 前做一次纯函数归一：

- 相邻同角色消息合并（失败轮被跳过后可能出现两个连续 user）；
- 目标路由要求首条非 system 消息为 user（Anthropic 原生、Gemini）时，把开场
  助手提示词并入 system 末尾：`以下是你在对话开始时已经说过的话：\n…`；
- 空 system 时不发 system 段。

归一规则按 `language_models` 目录的路由格式判断，不按模型名字符串猜。

## 4. 新链 `conversation.free`

放在 `modules/agent/chains/conversation/free/`，与 `conversation.general` 并列：

```ts
export const freeConversationChain: ChainModule = {
  definition: {
    key: 'conversation.free',
    family: 'conversation',
    resultKind: 'text',
    contextNeeds: { attachments: true, history: true, generationProfile: false, storyAssets: false, styleProfile: false },
    …
  },
  prompts: freeConversationPrompts,   // only the default persona for an empty preset
  createExecutor: deps => createFreeConversationExecutor(deps),
}
```

`ChainKeySchema` 增加 `'conversation.free'`。链目录（`GET /api/agent/chains`，画布
链选择器的数据源）**不列出**它：catalog 条目增加 `surfaces: ('canvas' | 'free_chat')[]`，
画布只取含 `canvas` 的链；服务端 `createMessage` 也拒绝非自由对话线程使用该链键，
自由对话线程只接受该链键。

与 `conversation.general` 的区别只有三点：

1. **提示词来自 `input.conversation`**，不经 `assemblePrompt`，不读提示词包模块，
   不附加输出语言强制段（用户写什么语言就用什么语言回答，由用户提示词决定）；
2. **历史已装配好**，执行器不再做 `historyForChain` 之类的筛选；
3. **模型**：`run.model ?? thread.model ?? 账户默认`，与平台可选模型策略
   `assertSelectable` 一致（换模型重试也走同一个校验）。

流式、重试（仅在零输出时）、输出上限自适应、`assertCompleteModelOutput`、
网页响应拦截、追踪，全部由 `streamChainText` 提供。

### 4.1 新链 `conversation.compact`：压缩为参考摘要（01 §3.6）

压缩也是一次普通的后台运行，**完全走现有 durable run**——关窗不中断、跨副本接续、
可停止、可重试、计费与追踪都现成。

**创建线程（单事务）**

```text
free_chat_lanes            status='preparing'，compress_source = 冻结的待压缩区间（SeedRange[]）
chat_messages (user)       lane_id=新线程，part { type: 'compress_request', sources, turns, detail, focus }
chat_messages (assistant)  lane_id=新线程，part { type: 'reference_summary' }（流式写入）
chat_assistant_runs        chain_key='conversation.compact'，model = compression.model ?? 对话模型
```

用一条可见的请求消息承载运行，是为了不改 chat 运行“一问一答”的不变量
（`user_message_id` 仍非空）；时间线上它渲染为摘要卡片的标题行“压缩线程 1–3 的 42 轮 · 标准”，
不是普通气泡。这两条消息**永不进入任何线程的上下文**（01 §6.3）。

**执行器**

```text
 1  读 compress_source 区间内的消息正文（一次 message_id = any(...)），按 render-reference 的规则
    渲染为带线程标注的记录：只有用户消息与 AI 回答，无任何线程提示词
 2  原文 ≤ 压缩模型窗口的 60% → 一次调用，流式写入摘要卡片
    否则按轮切块（每块 ≤ 60% 窗口）：逐块摘要（step 预览显示“压缩 2/5 段”），
    再把各块摘要合并为一份（合并调用流式写入卡片）
 3  系统提示词 = 平台内置的压缩标准（01 §3.6），用户的 focus 与 detail 作为本次参数写在用户段
```

**完成（与助手消息落库同一事务）**：chat 新增端口
`ChatServiceOptions.runSettled?(tx, run, message)`；free-chat 实现它：成功时写
`free_chat_lane_references(kind='summary')` 并把线程置 `ready`，失败时置 `failed`。
同一事务保证不会出现“摘要已完成但线程还在 preparing”的半状态。
线程菜单里的「立即压缩」（01 §3.7）复用这条链与卡片，`runSettled` 对它写入
`free_chat_lane_compactions(trigger='manual')` 而不是参考记录。

**线程准备期间与之后**

| 操作 | 规则 |
|---|---|
| 向 preparing 线程发送 | `409 FREE_CHAT_LANE_PREPARING`（前端禁用发送键） |
| 不等了，直接带入原文 | 取消压缩运行；把 `compress_source` 按 01 §3.3 规则渲染为轮次 / 参考记录；线程 `ready` |
| 重新生成摘要 | 沿用版本机制（§6），完成后替换参考记录；只允许在线程第一条消息之前 |
| 手动编辑摘要 | 写新版本并同事务更新参考记录；只允许在线程第一条消息之前，否则 `409 FREE_CHAT_SUMMARY_FROZEN` |
| 失败 | 恢复卡片：重试 / 改为原文带入 / 删除线程（空线程硬删，`ordinal` 不回收） |

**计费与追踪**：用途 `compaction`，按压缩所用模型计价；创建前做与发送相同的准入检查，
携带预览里显示待压缩的输入 token 估算。追踪 `chain_key='conversation.compact'`，运行详情可见
压缩输入与各分块。

## 5. 超出窗口与自动压缩

### 5.1 未开启自动压缩：滑动窗口 + 显式告知

- 装配时裁掉的最旧轮数写进 `ContextReport.omittedTurns`；
- 助手消息上方显示一行细字提示：“较早的 12 轮未发送给模型 · 详情”，详情里给三个出路：
  开启自动压缩、开一个“携带最近 N 轮 / AI 压缩”的新线程、把关键内容收录为产出物后引用；
- 上游仍以“上下文过长”拒绝（窗口估计偏小 / 中转限制）→ 按裁剪步长再丢一档、
  只重试一次；仍失败则沿用现有 `AI_CONTEXT_TOO_LARGE` + 恢复卡片。重试发生在零输出阶段，
  不会重复文字。

### 5.2 开启自动压缩（01 §3.7）

装配算法（§3.1）在第 3 步之后多一个判断：

```text
3a  checkpoint ← 最新有效的 free_chat_lane_compactions（主键范围，可按线程缓存）
    uncompacted ← 第 3 步结果中 order > checkpoint.upToOrder 的“轮次”部分（不含当前轮）
3b  if uncompacted.turns > N or 预算不足:
        fold = uncompacted 中除最近 K 轮以外的轮次（预算不足时 K 按预算再缩小）
        publishStep('context.compact', running)                 ← 运行时间线“整理上下文”
        summary = compactor(checkpoint.summary, render(fold))   ← §4.1 的同一个摘要器，非流式
        写入新检查点（同时记 agent_llm_calls，用途 compaction）
        publishStep('context.compact', complete)
    失败 → publishStep(failed)，本轮按 5.1 滑动窗口继续，不让回复失败
 4  上下文 = … 参考 ++ <earlier_context_summary>checkpoint.summary</earlier_context_summary> ++ 未压缩轮次
```

- 压缩调用在回复之前、零输出阶段，任何失败都不会造成重复文字；
- 检查点写入在独立的短事务里完成（回复失败也保留，下次直接复用，不重复花钱）；
- 滚动摘要块放在冻结参考之后、未压缩轮次之前，作为一条 user 消息（归一规则见 §3.3）；
- **前缀缓存**：摘要只在压缩点变化，每 N − K 轮失效一次；两次压缩之间只在末尾追加，照常命中；
- 同一线程并发安全：一个对话同一时刻只有一个运行，检查点序号在线程内递增，唯一约束兜底。

## 6. 版本操作在运行时里的样子

| 操作 | chat 仓储新方法 | 运行 |
|---|---|---|
| 重新生成 | `archiveAndRequeueAssistant({ messageId, model? })`：当前部件 → `chat_message_versions(version_count+1)`；消息 `status='pending'`；新 run（`model` 覆盖） | 同一 `assistant_message_id`，前端 `‹ n/n ›` 立即出现新的空版本 |
| 编辑重发 | `archiveTurnAndRequeue({ userMessageId, parts })`：用户与助手各存档一版；写新用户部件、重算 preview/token；新 run | 同上 |
| 切换版本 | `selectMessageVersion({ messageId, version })`：交换部件；用户版本切换时助手切到 `paired_user_version` 匹配的最新版本 | 无运行 |

三者都在**一个事务**里完成，并以 `chat_assistant_runs_thread_running_uidx` 作为互斥：
运行中直接 `409`。现有 `retryAssistantMessage`（失败后重试，覆盖不存档）保持不变，
用于“失败 → 重试”这一主流行为。

## 7. 计费、准入与追踪

- 准入：`operationGuard.assertBillingAllowed` + 会员闸门，与画布对话一致；平台 AI
  关闭且无自有密钥时，空状态页直接提示去配置（不让用户写完一段话才被拒）。
- 计费：`chargeUsage`，用途 `conversation`，按模型输入 / 输出分开计价（现有
  `estimateTokenCharge`）。账单页按模型汇总已覆盖。
- 追踪：`agent_llm_calls`（`chain_key='conversation.free'`，`prompt_source='user'`）；
  运行详情展示实际请求的 system、消息与 `ContextReport`。payload 保留期沿用现有
  运行数据保留策略。

## 8. 隐藏提示词（为上架市场预留）

当线程的提示词来自 `market_hidden` 包时：

- `GET` 线程只返回名称与摘要，不返回 `systemPrompt / assistantPrompt`；
- 追踪 `visibility='platform_restricted'`，运行详情里 system 段显示为“来自已购提示词，内容不公开”；
- 开场提示词不作为可见消息渲染；
- 导出、复制为私人组被拒。

这与 creative-market 已有的 `PromptSource` 语义一致，v1 只需在读路径上按
`prompt_source` 分支即可，不需要新机制。

## 9. 标题与列表活动

- 标题：沿用 `applyDerivedThreadTitle`（首条消息前 20 个码点），可改名。
- 活动 sink：`ChatServiceOptions.threadActivity?: (e: { accountId; threadId; purpose; running; lastMessageAt; title }) => void`，
  chat 在运行开始、结束、标题变化时调用；free-chat 组合层只转发 `purpose='free_chat'`
  的事件到账户级频道。每次运行最多 2 次发布，不做逐 token 推送。
