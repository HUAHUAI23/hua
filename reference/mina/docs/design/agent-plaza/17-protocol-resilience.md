# 17 — 原生调用误降级、"说了不做"、名称手误、回复重复

> 状态：已实施（2026-11-24，分支 `fix/agent-protocol-resilience`）。无表结构变化，不需要升级脚本。
> 起因：灰度会话 `agent_session_a443689b685244229205`（参考片复刻）一直不推进。原则：只凭结构信号判断，不读回复内容；一次瞬时故障不留长期后果；机械手误做确定性归一化，判断仍归模型。

## 0. 诊断（灰度库只读）

| 时间 | 发生了什么 |
|---|---|
| 02:38–02:56 | 同一连接（gpt-6.1-sol，用户自配中转，Responses 后端）原生工具调用一直正常（`rawFinishReason: tool_calls`） |
| 02:57:01 | 一次原生调用传输失败（`AI_PROVIDER_REQUEST_FAILED`，`failurePhase: transport`，结果未知）；按"疑似工具问题"用信封重做，重做成功 |
| 02:57:37 | 重做成功即 `rejectToolCalling()`：`ai_model_capabilities.tool_calling=false`，7 天不再探测 |
| 12:56–12:59 | 参考片会话：信封模式下模型 4 轮只写"我先拆解参考视频"，没有 `<actions>` 块；第一轮没有计划所以没有当轮提醒，结算提醒后再空转一轮即停滞；"继续"后同样两轮停滞 |
| 14:05 | 再次继续，这次写了块：`analyze_ref_video` 启动并成功（128 秒、13 镜、按截图读）；但 `load_guide` 的 key 写成 `replicate_reference}}`，之后两轮照抄历史里的错值，复刻指南始终没加载 |
| 全程 | 多条回复同一段话连说两遍（"A。A。"）；重复的那一轮流中段有 22.6 秒空档、3293 推理 token，推测是中转把开场消息和正式消息拼成一条（未抓原始流证实） |

灰度库全库只有这一行 `tool_calling=false`。

## 1. 疑似失败只是嫌疑，不是降级

- `agent.turn`：原生一步在说出内容前失败（`NativeToolCallingRejectedError`），这一步与本次运行余下各步用信封；`definitive=false` 且信封成功时，改调 `suspectToolCalling(tools)`，不再 `rejectToolCalling()`。
- `LlmPoolModels.suspectToolCalling`（只对已在原生调用的路由）：
  - 第一次：记下嫌疑，后台用这个 Agent 的全套工具强制探测一次（即使已学到 `true`）。`unsupported` → 改回信封；`supported` → 清掉嫌疑；`unknown` → 嫌疑保留。
  - 30 分钟内（`TOOL_CALLING_SUSPICION_WINDOW_MS`）第二次嫌疑且其间没有探测清除 → 改回信封。这覆盖了 13 号文档的情形（中转拦截某个工具名，探测也只得到流内故障）。
  - 嫌疑按副本记在内存里，和探测去重一样。
- 明确拒绝（4xx 且提到 tools）仍由 `llm-stream` 当场 `rejectToolCalling()`。
- 每一步开始前重新读一次路由能力：本次运行里后台探测一旦学到可以原生调用，下一步就用原生（发生过原生失败的运行除外）。

## 2. 信封模式下"说了不做"

只看结构：信封模式下解析结果里没有动作块，就是"写了要做但没写块"。

- 当轮提醒（`idleReminder`）在任务模式下不再要求计划有未完成项——任务本身就是未完成的工作，第一轮还没有计划。
- "这一轮回应的是用户"除了用户消息，也包括用户点"继续"：续跑提示带 `reason: 'person_resumed'`（任务续跑与解除暂停两处）。
- 提醒文字按协议说清楚：信封 "This reply had no <actions> block, so nothing in it ran."，原生 "This reply called no tool…"；任务模式结尾指向 `ask_user`。
- 结算时的不推进提醒带 `reason: 'no_progress'`，上一条回复是没有块的信封回复时补一句同样的事实。为此助手条目总是记录 `protocol`（以前只在有调用时记）。
- 没有在历史里给零调用回复加标注：模型会照着历史写，标注本身可能被模仿进回复；紧跟其后的提醒已经说明了事实。

## 3. 名称手误

- `agent-kernel/domain/names.ts` 的 `resolveName`：精确名称，或去掉首尾多余的括号、引号、标点并忽略大小写后唯一匹配的名称；其余不猜。
- `load_guide` 用它解析 key，结果摘要注明原写法；`Dispatcher.dispatch` 找不到工具名时也用它，找到后按工具本名记录（审批、重试按本名找回）。
- `Dispatcher.specs` 给 `load_guide.key` 写入这个 Agent 的指南名 `enum`，模型在工具说明里看到合法值，原生调用时服务商可约束。

## 4. 回复开头整段重复

- `lib/ai/repeated-text.ts` 的 `collapseRepeatedLead`：回复开头一段（至少 24 个字符）紧接着原样再来一遍（中间只有空白），保留一遍；不完全相同的复述、加了格式的复述都不动。
- `agent.turn` 对每一步的可见文字使用它；步骤记 `repeatCollapsed`，助手条目同名标记，便于统计中转是否在拼接。
- 根因需抓一次该中转的原始 SSE 流确认（真实调用，由用户触发）。

## 5. 测试

- `ai-routing/llm-pool.test.ts`：一次嫌疑 + 探测通过保持原生、清除的嫌疑不累计；探测拒绝改回信封；探测不确定后第二次嫌疑改回信封；未在原生的路由不处理。
- `agent/turn/chain.test.ts`：流内失败 → 信封重做 → 只记嫌疑、余下各步信封；信封也失败不记；运行中学到原生 → 下一步用原生；整段重复只留一遍。
- `agent-kernel.test.ts`：任务第一轮无计划也提醒且点名动作块；原生模式措辞；用户"继续"的运行被提醒；结算提醒的措辞与 `protocol`；`load_guide` 的 key 与工具名归一化、`enum`。
- `lib/ai/repeated-text.test.ts`、`agent-kernel/domain/names.test.ts`。

## 6. 上线

无表结构变化。灰度上那一行误学的 `tool_calling=false`：用户在连接设置里"重置检测"，或定向改回（写灰度库需确认）；改后第一轮会按需探测。
