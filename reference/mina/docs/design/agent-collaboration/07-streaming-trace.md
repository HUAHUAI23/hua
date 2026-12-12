# 07 — 全链流式、运行时间线与 LLM 调用追踪（V3）

> 状态：已实施（2026-06-12）。typecheck / 全量测试 / build / boundaries 全绿。
> 表结构变更（agent_llm_calls）需要在有 DB 的环境执行 `bun run db:push`。

## 动机

V2 之后仍有三个缺口：

1. **流式不完整**：只有普通对话与小说/剧本写作走 `streamText`；分镜与全部协议链是一次性 `generateText`，用户面对长时间 spinner。
2. **过程不可见**：`chat.run.phase` 只有 start/complete/failed 三态单行提示，看不到模型正在输出什么、每步进行到哪。
3. **零可观测**：没有任何一次 LLM 调用被记录——请求了什么、回了什么、花了多少 token 全部丢失。

参照外部设计：AG-UI 协议的 16 类事件生命周期（TEXT_MESSAGE/TOOL_CALL 的 start/content/end 三段式）、
Vercel AI SDK v5+ 的 transient data parts（流中可见、不进历史）、
OpenTelemetry GenAI semantic conventions（gen_ai.usage.input_tokens / output_tokens、可选全量内容记录）。

## 设计

### 1. 唯一咽喉 `streamChainText`（core/runtime/llm-stream.ts）

所有模型调用（含普通对话）都走这一个函数：

```
streamChainText(deps, input, { messages, system, stepId, purpose, onText?, data? })
```

- **纯文本链**（onText 接通）：token 直接流入消息气泡（既有 `chat.message.delta` 通道，50ms/240 字符节流）。
- **协议链**（无 onText）：token 以节流 preview（80ms，尾部 600 字符）作为 `chat.run.step` 的 `delta` 事件流出——
  瞬态展示，不持久化（AI SDK transient part 思路）；权威记录在 trace 表。
- 自动发 step 生命周期（start/delta/complete/failed），complete 携带 totalTokens。
- **必录 trace**：成功失败都写 agent_llm_calls；写失败仅 console.error，不影响运行。
- v6 陷阱：`streamText` 的流错误进 `onError` 而不是从迭代器抛出——咽喉里捕获后 rethrow，
  保证 provider 失败让 run 失败而非静默截断。
- `AiChatService` 类删除；conversation.general 与 novel/screenplay 共用
  `chains/shared/streaming-text-executor.ts`；storyboard 流式输出原文再升格为 document part。
- `chat/assistant-responder.ts`（原 ai-chat.service.ts）只剩 responder 契约类型。

### 2. `chat.run.step` 事件（替代 chat.run.phase）

```
{ type: 'chat.run.step', runId, messageId, stepId, kind: llm|compile|apply|persist|chain,
  status: start|delta|complete|failed, sequence, preview?, data? }
```

- sequence 由 chat.service 按 run 单调分配，客户端以此丢弃乱序事件。
- step id 是链与 UI 的稳定契约：`item.<n>.generate/repair/compile`、`asset.<n>.prompt.*`、
  `curation/extract/style.*`、`plan.persist`、`chain.generate`。
- 非 LLM 步骤用 `withStep`（core/runtime/step-events.ts）。
- 后端把每个 step 的最新快照写入 `chat_run_steps`，同一 step 保留首次出现顺序并用内部事件序号防止乱序覆盖；
  `ChatMessage.runTimeline` 随消息历史返回，刷新页面后前端从 REST 历史恢复完整工作过程。

### 3. agent_llm_calls 追踪表 + trace API

每次调用一行：run/thread/message/chain/step/purpose/attempt、provider_name、model_id、
request_system + request_messages（文本逐字记录；二进制附件折叠为尺寸注记，不存字节与预签名 URL）、
response_text、finish_reason、input/output/total_tokens、duration_ms、error_*、started/finished_at。
成功调用的 token 账单使用同一条 trace 的 `provider_name + model_id` 匹配 `ai_chat/token` pricing rule，并把这两个维度写入账单交易，支持按 provider/model 筛 AI 用量。

读取：`GET /api/chat/threads/:threadId/messages/:messageId/trace`（先校验账号下的 thread/message，LLM trace 再按
account/thread/message 列出）。服务 `LlmTraceService`：record 永不抛；listMessageTrace 供调试面板。计划调试数据优先读取
assistantMessageId 绑定的计划；当历史 message part 只有 planId 且绑定关系缺失时，兜底读取也必须限定在当前 thread 内，避免同账号其他线程的计划摘要出现在当前 trace。

### 4. 前端

- `run-timeline-store`：按 thread 聚合当前 run 的步骤时间线（首见有序、乱序保护、preview 跟随），并从消息历史的
  `runTimeline` 水合已完成 run。
- `AgentRunTimeline`：替代单行 AgentRunPhaseLine——逐步行（spinner/✓/✗ + 本地化标签 + token 数），
  运行中的 llm 步骤下方流式显示原始输出尾部；完成后折叠为可重新展开、可复制的 inline work log。
- trace：展开具体步骤时按消息拉取 `agent_llm_calls`，展示 step、purpose、模型、token、耗时以及系统提示词、
  请求消息和响应文本。
- step 标签映射集中在 `plan/step-labels.ts`。

### 5. 上下文可见性矩阵（同轮需求）

`ChainContextNeeds` 新增 `history`，并按链重定义：

| 链 | 历史消息 | 项目资产 | 风格 | 生成配置 | 附件 |
|---|---|---|---|---|---|
| conversation.general | ✓ | ✗ | ✗ | ✗ | ✓ |
| writing.novel / screenplay / storyboard | ✓ | ✗ | ✗ | ✗ | ✓ |
| production.single_shot | ✓ | ✗ | ✗ | ✓（编译需要） | ✓ |
| assets.curation | ✗ | ✓ | ✗ | ✗ | ✓ |
| assets.extract | ✗ | ✓ | ✓ | ✓ | ✓ |
| style.bind | ✗ | （读旧风格） | ✓ | ✗ | ✓ |
| production.storyboard_to_video | ✗ | ✓ | ✓ | ✓ | ✗ |

- 单镜视频"不参与项目上下文"：任务规划只受当次输入与上传媒体影响；但保留历史消息以便对话式迭代
  （`chainModelMessages` 新增 `excludeLatestUser` 选项把历史与当次成帧分开，见 single-shot chain）。
- 写作链提示词随之收紧：novel/screenplay/storyboard 不再内嵌 manifest 文档；
  single_shot 用新的 `uploadsFormatPrompt`（与 manifestWithUploads 同文件，"协议两端同文件"）。
- 风格的确定性注入随项目上下文走：storyboard_to_video 与 extract 注入，single_shot 不再注入。

## 实施落点

- contracts：chat.schemas.ts（ChatRunStepEvent、ChatRunTimeline）、agent/llm-trace.schemas.ts（AgentLlmCall、trace 响应）。
- api：db/schema.ts（agent_llm_calls、chat_run_steps）、core/runtime/{llm-stream,llm-trace,step-events,protocol-completion}、
  repositories/{llm-calls,drizzle-llm-calls}、services/llm-trace.service、chat.repository run-step 持久化、chat.routes trace 端点、client.ts 条目；
  AgentResponder 单参构造（无 plainConversation）。
- web：plan/{run-timeline-store,step-labels}、components/{AgentRunTimeline}、
  chat-client.getChatMessageTrace、agent-chat-ui-store.traceMessageId、i18n step/trace 键。
- 测试：llm-stream.test.ts（SSE 流、trace 记录、step preview、错误脱敏、附件、降级——
  原 AiChatService 供应商测试迁移于此）；agent-responder 测试全部改 doStream mock；
  run-timeline-store.spec、chat-ws.spec 更新。
