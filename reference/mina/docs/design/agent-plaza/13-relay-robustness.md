# 13 — 中转的怪癖：工具名、原生调用退回、重试不卡死

> 状态：已实施（2026-11-23，分支 `fix/agent-relay-robustness`）。
> 起因：灰度会话 `agent_session_8a03084f9ff54398bf5f` 一直失败。原则：中转的怪癖无法穷举；坏了要能自动绕开，绕不开要说清原因，任何情况下都不卡死。

## 0. 诊断（灰度库只读 + 用该会话的连接实测）

| 时间 | 发生了什么 |
|---|---|
| 14:25:35 | 第一轮（文本信封）成功：模型用文字问了一个问题，没调 `ask_user`，没有工具调用 |
| 14:25:38 | 后台探测只发了一个简单工具，判定这条连接「支持原生工具」 |
| 14:25:45 | 任务模式把「没有工具调用」当成没推进，自动续跑 |
| 14:25:46、14:26:48 | 续跑与用户的「继续」都改用原生工具：上游 200，收到 1 个字符后流内报错（`AI_PROVIDER_REQUEST_FAILED`，无状态码） |
| 之后 | 两次失败的模型调用记为 unknown；恢复查询排除有 unknown 模型调用的会话，「一分钟后重试」永远不会发生 |

实测连接是 `sub2api` 中转（转 OpenAI Responses，请求号 `resp_…`）。逐个单发 26 个工具：只要工具名含 `reference`（`analyze_reference_video`、`set_reference_use`、`read_reference`，乃至单独的 `reference`）就失败——有时 400 `Invalid 'tools[i].name': string does not match pattern '^[a-zA-Z0-9_-]+$'`，有时 200 后流内 `Upstream service temporarily unavailable`；同一结构改名为 `read_ref` / `read_referenc` 即成功。不带工具、单个普通工具都正常。

## 1. 工具名

- 改名：`analyze_reference_video` → `analyze_ref_video`、`set_reference_use` → `set_ref_use`、`set_reference_media_use` → `set_ref_media_use`、`read_reference` → `read_ref`。
- `AgentTool.formerNames`：旧会话里按旧名记录的调用、作业、闸门、授权仍能找到工具（`Dispatcher.find`）。旧名不再发给模型。
- `agent-kernel/public/tool-names.ts`：`TOOL_NAME_PATTERN`（`^[a-zA-Z0-9_-]{1,64}$`）与 `RELAY_UNSAFE_NAME_WORDS`（目前 `reference`）。测试 `app/agent-tool-names.test.ts` 检查每个 Agent 的全部工具名。再遇到新的被拦截词就补进清单。

## 2. 原生工具失败时退回文本信封

- `llm-stream`：带原生工具的一步，在说出任何有内容的文字之前失败（中转常先发一个空格），且失败属于 `NATIVE_TOOLS_SUSPECT_FAILURES`（请求失败、请求被拒、上游不可用、输出中断、响应失败），就抛 `NativeToolCallingRejectedError(failure, definitive=false)`。明确的 tools 拒绝（4xx 且提到 tools）仍是 `definitive=true`，当场把路由改回信封。凭据、额度、限流、上下文过大、取消都不属于此列，不会重做。
- `agent.turn`：收到它就用信封重做这一步；`definitive=false` 时，只有信封这一步成功，才调用 `rejectToolCalling()` 让路由回到信封（一周后再探测）。信封也失败时说明是上游故障，不学习，错误照常上抛。（已由 [17](17-protocol-resilience.md) §1 修改：信封成功只记嫌疑，由全套工具探测或 30 分钟内的第二次嫌疑决定是否回到信封。）
- 探测：`learnToolCalling(tools)` 把这个 Agent 的全套工具连同 `probe_tool` 一起发出（`probeToolCalling(model, { tools })`），只有真实请求形状通过才启用原生调用。探测出错按「未知」处理，不启用；10 分钟后可再探测。代价是每条连接偶尔多一次小请求。

## 3. 重试不卡死

- 模型调用的两种「未知」分开：工具调用结果未知（可能有副作用）仍须核对；模型调用用量未知只保留预留额度，不再挡住任务。`listSessionsNeedingObjectiveRecovery` 与 `hasUnsettledCalls` 只排除仍在进行中的（`held`）模型调用。
- 不计价的调用（用户自有连接）没有预留，结果未知时直接 `released`；租约过期的也一样（`markStaleUnknown`）。
- 一次性重试：失败后会话状态为「进行中」（`deriveSessionStatus` 的 `retrying`），不再显示「失败」；倒计时超过应到时间 90 秒仍未发生则不显示。连续两次同类失败照旧结束任务并写明原因。

## 4. 原因说清楚

- AI SDK 把流内的 `{"error":…}` 当作纯文本或纯对象交给 `onError`。`streamFailure()` 把它包成 `UpstreamStreamError`，`upstreamFailureDetail()` 在没有状态码时也能取出上游原话与代码（同样脱敏）。
- 用户自有连接失败时，错误参数带 `upstreamCode` / `upstreamMessage`（存于 `chat_assistant_runs.error_params`），会话里的报错行显示上游原话，并给「前往连接设置」。模型调用记录对用户连接的上游原话保持既有规则。

## 5. 问题要停下来问

- 信封协议、内核系统提示与「这一轮没有工具变化」的续跑提示都写明：只有用户能决定的事用 `ask_user` 提问；只写在文字里的问题不会等待回答，任务会在没有答案的情况下继续。只改提示词标准，不做问句检测。

## 6. 测试

- `app/agent-tool-names.test.ts`：工具名规则。
- `agent/turn/chain.test.ts`：流内失败 → 信封重做 → 路由学习；信封也失败不学习；凭据错误不重做。
- `ai-routing/llm-pool.test.ts`：模拟中转拒绝含 `reference` 的名字——全套工具探测不启用原生调用，去掉该词则启用。
- `lib/ai/upstream-failure.test.ts`、`llm-stream.test.ts`：流内报错的原话提取与脱敏。
- `objective-model-budget.integration.test.ts`：不计价 unknown 直接释放；用量未知不挡恢复，在途调用仍挡。
- `agent-kernel.test.ts`：失败后的重试时间、停止取消重试。
- Playwright：会话报错行显示上游原话与连接设置入口。

## 7. 上线

无表结构变化。部署后，灰度会话 `8a03…` 点「继续」即可：原生调用若再失败会自动退回信封；改名后这条中转也能接受原生工具。
