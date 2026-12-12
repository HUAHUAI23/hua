# S5 · Session 恢复与 Agent 唤醒 API

2026-12-12，E4-codex，M0。关联 [S5 Issue](https://github.com/HUAHUAI23/hua/issues/25)。结论来自 Harness 代码、已有 Host 测试与可复现的 mock 测试，不调用真实模型。

## 结论

恢复普通会话使用 Host 的 `ctx.sessionController.resolveAgent(sessionId)`。它解析已记录的 preset 并重组 Agent composition 与工具，返回 `{ agent }` 或 `{ error }`。同一 Session 的并发恢复共用一次 resume。subagent Session、缺失 Session、cwd 缺失和 writer 已被占用都不能当成可恢复 Agent 使用。调用方负责处置通过原始 `ctx.agents.resume()` 得到的 Agent handle；`sessionController` 的解析路径由 controller 持有 Agent 生命周期。

将完成通知放入已恢复会话并唤醒 Agent 时，使用 `agent.followup(message)`。它把用户消息加入 Session inbox 并安排新的 Turn。`agent.inject(message)` 把消息放入 Agent inbox，供运行中 Agent 的后续 Step 消费，不会唤醒 idle Agent。两者均通过 Agent 的日志事件记录消息，模型下一次读取的输入可由 Session 日志重建。对 idle Agent 的任务完成通知，`followup()` 是可用的即时唤醒入口。

`ctx.sessions.flush(session)` 在消息排队之后确认已写入存储。`true` 表示 flush 已确认，`false` 或异常表示存储未确认。flush 失败不表示消息未排队，Agent 可能已经开始该 Turn，因此不能盲目重试并重复发送。写入确认失败时需要报告结果未知，同时依靠该 Session 后续事件或启动恢复重新检查。

## 推荐投递顺序

1. 任务域在事务提交后发出 `hua/task/settled` 即时事件。服务启动与重连时另从 `gen_tasks` 扫描已 settled 且没有 Session 投递收据的记录，避免进程内事件丢失任务事实。
2. 以 `(taskId, statusVersion)` 作为一次状态通知的幂等键。这个复合键需进入 Session 可恢复的 `user/message` 记录及任务域投递收据。
3. 通过 `ctx.sessionController.resolveAgent(sessionId)` 恢复 Agent；按错误代码区分 not-found、writer-held 与其他恢复失败。
4. 确认 Agent 仍可接收通知。若 idle，调用 `followup()`；若 running，调用 `inject()`，让 Agent 在下个 Step 看到结果。通知正文携带稳定幂等键、结果状态与可读取产物的位置。
5. 调用 `ctx.sessions.flush(agent.session)`。收到确认后再记为已交付；若未确认，保留待核对状态，不重新发送相同消息。
6. 恢复投递前检查 Session 日志中是否已有相同幂等键。Session 追加和任务域收据不共享事务，恢复时需要比较两边记录，避免 flush 成功而收据写入失败后重复通知。

Harness 现有扩展点没有提供跨 Session 存储与 Hua 任务数据库的共同事务，也没有自动扫描并重投 Hua 任务的机制。该顺序是待 B0 审查的应用层约定，不代表跨存储 exactly-once 保证；并发投递的领取/租约和 Session 已有键检查需由 genTasks 的事务接口覆盖。

## Session 恢复与任务唤醒的区别

可选的 `session-auto-resume` bundle 会为正在运行的普通 Session 记录中断标记。Host 重启后它恢复会话，检查最近 Turn 是否确实中断，再发送已记录的继续消息。它处理的是被中断的 Turn，不会扫描任意后台任务，也不会为 idle Session 的任务完成自动投递。

`dsh-tool-jobs` 的 settled 事件是 Host 内存中的事件。插件只向当前仍注册的 owner Agent 通知。idle owner 通过 followup 唤醒，running owner 通过 inject 等待后续 Step。owner Agent 已释放时通知没有持久回放来源。`jobs-local` 注册表与 producer 都在进程内，Host 重启后不保留它们，因此不能作为生成任务的持久事实来源。

Hua 的生成任务以 B3 `genTasks` 持久化记录为事实来源。B0 在 TSK 规格 PR #24 中说明 `hua/task/settled` 在事务提交后发出，Session 投递恢复需在服务启动或订阅建立后扫描 `gen_tasks` 中未有收据的 settled 任务。重放键采用 `(taskId, statusVersion)`，而不只 task ID，因为同一任务可经历多个可见状态版本。若写入 Session 成功而写入投递收据失败，恢复时从 Session 日志识别已有键；若 Session 写入未知，则先检查日志。genTasks 还需提供并发领取或租约，以覆盖检查后到追加前的并发窗口。相关字段、事务与状态版本的定义由 B3/B0 在 TSK 和后续实现审定。

## mock 验证与复现

Harness 已有以下 Host 测试覆盖恢复、调度与 Session 持久化：

```bash
source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm run build:native-system
source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run \
  packages/experimental/session-auto-resume/tests/composition.host.spec.ts \
  packages/experimental/session-auto-resume/tests/service.host.spec.ts \
  packages/api/session-controller/tests/agent.host.spec.ts \
  packages/jobs/tool-jobs/tests/steer-wait.spec.ts
```

首次运行前构建本机 Linux 的 `system.node` addon，否则 flock 相关 Host 测试无法启动。E4 环境中的 addon 构建通过，focused Vitest 为 4 个文件 69/69 测试通过。`session-auto-resume` 的组合测试使用两个独立 Host 生命周期和 mock 适配器验证中断 Session 重启恢复；服务测试覆盖错误与并发恢复；Session controller 测试覆盖已有 Session 恢复及错误分类；tool-jobs 测试覆盖 busy Agent 的通知排队。这些测试验证 Harness 扩展点行为，不是 Hua 的 genTasks 投递实现测试。

## 尚待决定的应用约定

B0 需审查以下接口约定并在 M2 工作前拍板：

- 持久化任务完成通知由 genTasks outbox/receipt 负责恢复投递，Harness job settled 事件只作即时唤醒信号。
- 启动与订阅重建时扫描 `gen_tasks` 的 settled 记录，通知以 `(taskId, statusVersion)` 幂等；flush 未确认时保留待核对状态，不盲目重投。
- 一条通知按 Session 聚合多个同时完成的任务；idle 用 followup，running 用 inject。
- `sessionController.resolveAgent()` 是 Hua 的后台任务恢复入口；`session-auto-resume` 保持可选，不假设其负责任务唤醒。

S5 mock 验证使用基线 profile。F3 合入 hua profile 后需复测实际组合。

涉及的基线实现包括 `packages/api/session-controller/src/agent.ts`、`packages/experimental/session-auto-resume/src/index.ts`、`packages/jobs/tool-jobs/src/index.ts` 与 `packages/jobs/jobs-local/`。S5 不修改 Harness API 或 Session 格式。
