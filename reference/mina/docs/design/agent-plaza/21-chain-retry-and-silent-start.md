# 21 — 写作链超时：作业跟随重试、静默起步不按空闲切断

> 状态：已实施（2026-11-26，分支 `fix/agent-chain-retry-and-idle`）。无表结构变化，不需要升级脚本。
> 起因：灰度会话 `agent_session_a68ae23008bf4e2ca142`（参考片复刻）。第一次写分镜失败；第二次一直卡着，最后也失败。Agent 只能告诉用户"任务未跑完、原因不明"。

## 0. 诊断（灰度库只读）

- 4 次 `writing.storyboard` 调用的情况一样：gpt-6.1-sol，走 su8-shouf 中转。约 2.5 秒收到响应头和 **2 个字符**，之后 300 秒什么都没有，触发 `AI_PROVIDER_TIMEOUT`，phase=idle。
  - 首包宽限是 600 秒，但那 2 个字符到达后，计时就换成了 300 秒的空闲上限。
  - 这条线路以前写分镜时就有 60–95 秒的中途静默，另一条线路有过 225 秒。这次请求约 3.3 万字符，比昨天大一倍。推测是模型在后台长时间推理、中转不发心跳；没有实测证实。
  - 原样重试，结果一样。
- 程序问题：
  - 链运行一结束，`createChainRunObserver` 就用原运行的 id 把作业目标判为失败，没有经过 `currentChainRun` 的"临时故障重试一次"。
  - 接着 `complete → outcome` 才创建 `:retry` 运行。这时重试还没跑完，于是作业失败，原因只有"The run did not finish."。
  - 这个重试没有人等着它，却照样在同一个分集线程上运行。第二次分镜的运行排在它后面，空等了 5 分 13 秒才开始调用模型。

## 1. 作业跟随重试（kernel）

- 能力包新增可选的 `successors[kind](refId, session)`：它返回替代目标的 ref，没有则返回 undefined。
- `JobsService.targetSettled(kind, refId, 'failed')` 先问 `successors`。
  - 有替代：`replaceTarget` 把这个待定目标指向替代的 ref（只改仍待定的目标），作业继续等，不唤醒模型。
  - 替代可能在被指向之前就已经结束，所以会立刻 probe 一次，已结束就直接结算。
- 仓储层新增 `findPendingTarget` 和 `replaceTarget`。主键是 `(kind, ref_id)`：替代已被别的作业占用时返回 false，原来的失败照常成立。
- 作业过了截止时间：
  - 先把仍待定的目标判为失败，这一步不走重试。
  - 再调 `tool.cancel` 停掉这些运行，避免它们无人读取、继续占着队列。
  - 最后结束作业，摘要前面加上"It ran past its time limit and what was still running was stopped."

## 2. 何时重试、怎么告诉 Agent（生产适配器）

- `chains.retry(session, runId)` 返回重试运行的 id，`pack.successors.chain_run` 调用它。`currentChainRun` 仍然按同样的规则读取重试，用于补上漏掉的事件。
- `passingFailure`：断连、上游暂时不可用、输出中断，以及上游自己报的超时，会重试一次。**我们自己等到超时的静默**（`AI_PROVIDER_TIMEOUT` + `failureSource: local_timeout`）不重试：同样的请求会遇到同样的静默，而且已经等了好几分钟。
- `outcome` 报失败时，在用户可见的错误文案后面加上事实：错误码，以及静默的阶段和时长，例如：`AI_PROVIDER_TIMEOUT: the model sent no answer and was given up after 10 min`。重试也失败时，再加上"sent twice and failed both times"。上游的原话仍然不透出。
- 运行还没结束就被读取（截止时间到了）：说明"had not finished when the job ran out of time; it was stopped"，不再显示含糊的"did not finish"。

## 3. 静默起步按首包等待（`createModelCallControl`）

- 流式调用写出 `STREAM_BEGUN_CHARACTERS`（32）个非空白字符，或出现推理、工具事件之后，才算开始作答。
- 开始之前，每个分片之后允许的静默是 `max(idle, 首包截止时间剩余)`，超时的 phase 记为 `first_chunk`。开始之后照旧用 idle。
- `modelWaitLimitMs` 跟着变，前端的倒计时保持一致。
- 连接上已有的"首包等待"设置（`ModelEndpointLimits.firstChunkTimeoutMs`）因此也覆盖"先吐几个字再静默思考"的中转。遇到会长时间思考的线路，在连接上把它调长即可。

## 4. 验证

- `bun run typecheck`、`check:boundaries`。
- `scripts/test-offline.py apps/api/src`：3736 pass / 0 fail。新增的测试覆盖：
  - 作业跟随重试，迟到的重复事件不影响结果。
  - 重试在被指向之前已结束。
  - 过了截止时间就停掉并失败，不重试。
  - 静默超时不重试，失败事实写进结果。
  - 几个字符之后的静默仍按首包等待。
- 没有跑真实模型。
