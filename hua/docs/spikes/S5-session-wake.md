# S5 · Session 恢复与 Agent 唤醒 API

2026-12-12，E4-codex，M0。关联 [S5 Issue](https://github.com/HUAHUAI23/hua/issues/25) 与 [决策补充 Issue](https://github.com/HUAHUAI23/hua/issues/31)。结论来自 Harness 代码、已有 Host 测试与可复现的 mock 测试，不调用真实模型。

## 结论

恢复普通会话使用 Host 的 `ctx.sessionController.resolveAgent(sessionId)`。它解析已记录的 preset 并重组 Agent composition 与工具，返回 `{ agent }` 或 `{ error }`。同一 Session 的并发恢复共用一次 resume。subagent Session、缺失 Session、cwd 缺失和 writer 已被占用都不能当成可恢复 Agent 使用。调用方负责处置通过原始 `ctx.agents.resume()` 得到的 Agent handle；`sessionController` 的解析路径由 controller 持有 Agent 生命周期。

将完成通知放入已恢复会话并唤醒 Agent 时，使用 `agent.followup(message)`。它把用户消息加入 Session inbox 并安排新的 Turn。`agent.inject(message)` 把消息放入 Agent inbox，供运行中 Agent 的后续 Step 消费，不会唤醒 idle Agent。两者均通过 Agent 的日志事件记录消息，模型下一次读取的输入可由 Session 日志重建。对 idle Agent 的任务完成通知，`followup()` 是可用的即时唤醒入口。

`ctx.sessions.flush(session)` 在消息排队之后确认已写入存储。`true` 表示 flush 已确认，`false` 或异常表示存储未确认。flush 失败不表示消息未排队，Agent 可能已经开始该 Turn，因此不能盲目重试并重复发送。写入确认失败时需要报告结果未知，同时依靠该 Session 后续事件或启动恢复重新检查。

## 推荐投递顺序

1. 任务域在事务提交后发出 `hua/task/settled` 即时事件。Host 启动及 `ctx.genTasks` 订阅建立后，扫描投递收据表中 `state != delivered` 的记录，避免进程内事件丢失任务事实。
2. 以 `(taskId, statusVersion)` 作为一次状态通知的幂等键。`gen_tasks.status_version` 在每次状态迁移时于同一事务递增，settled 事件携带该值。Session 消息的扩展 `source` 持久化复合键，正文只包含模型需要的结果、状态和产物位置。
3. 通过 `ctx.sessionController.resolveAgent(sessionId)` 恢复 Agent；按错误代码区分 not-found、writer-held 与其他恢复失败。
4. 确认 Agent 仍可接收通知。若 idle，调用 `followup()`；若 running，调用 `inject()`，让 Agent 在下个 Step 看到结果。同一 Session 的多个待投递通知合并成一条消息，`source.notices` 保存各任务幂等键，正文只写结果状态与可读取产物的位置。
5. `gen_task_deliveries` 以 `(task_id, status_version)` 为主键，保存 `session_id`、`state`、`lease_owner`、`lease_until` 与 `delivered_at`。投递前通过条件更新将 `pending` 领取为 `delivering`，用租约限制并发领取。`ctx.sessions.flush()` 确认后更新为 `delivered`，未确认时更新为 `unknown`。
6. 对 `unknown` 或过期 `delivering` 记录重放前，扫描 Session 日志中的 `source.kind === 'hua-task-notice'` 与匹配的 `source.notices`。找到键则将收据标为 `delivered`，未找到才重新领取投递。Session 消息 source 与任务收据都使用持久化的任务 ID 和状态版本。

Harness 现有扩展点没有提供跨 Session 存储与 Hua 任务数据库的共同事务，也没有自动扫描并重投 Hua 任务的机制。B0 已在 PR #29 批准上述应用约定。租约串行化领取，Session source 支持重启后的日志去重；这不构成跨存储原子事务。

## Session 恢复与任务唤醒的区别

可选的 `session-auto-resume` bundle 会为正在运行的普通 Session 记录中断标记。Host 重启后它恢复会话，检查最近 Turn 是否确实中断，再发送已记录的继续消息。它处理的是被中断的 Turn，不会扫描任意后台任务，也不会为 idle Session 的任务完成自动投递。

`dsh-tool-jobs` 的 settled 事件是 Host 内存中的事件。插件只向当前仍注册的 owner Agent 通知。idle owner 通过 followup 唤醒，running owner 通过 inject 等待后续 Step。owner Agent 已释放时通知没有持久回放来源。`jobs-local` 注册表与 producer 都在进程内，Host 重启后不保留它们，因此不能作为生成任务的持久事实来源。

Hua 的生成任务以 B3 `genTasks` 持久化记录为事实来源。`MessageSourceMap` 增加 `'hua-task-notice': { kind: 'hua-task-notice'; notices: readonly { taskId: GenTaskId; statusVersion: number }[] }` 扩展。该 source 元数据随消息持久化，但不进入模型输入。Session 日志折叠和读取需兼容未知 `source.kind`，实现时为此增加兼容测试。`gen_tasks.status_version INTEGER` 在每次状态迁移的同一事务内递增，settled 事件携带版本。`gen_task_deliveries(task_id, status_version, session_id, state, lease_owner, lease_until, delivered_at)` 主键为 `(task_id, status_version)`，`state` 为 `pending | delivering | delivered | unknown`。Host 启动与 `ctx.genTasks` 订阅建立后扫描 `state != delivered` 的记录，并按 Session 合并。投递前条件更新领取 `pending → delivering` 租约；flush 确认后标为 `delivered`，未确认时标为 `unknown`。重放时先扫描 Session source 匹配的复合键，已存在则更新收据，缺失时才重新投递。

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

## 已批准的应用约定

B0 需审查以下接口约定并在 M2 工作前拍板：

- `gen_tasks` 与投递收据表是任务完成通知的持久事实，Harness jobs 与 `hua/task/settled` 只作即时唤醒信号。
- source 元数据保存 `(taskId, statusVersion)`，正文不含幂等键；未知 source kind 的 Session 读取兼容性需测试。
- 启动与订阅建立时扫描未完成收据；`pending → delivering → delivered | unknown` 由租约、flush 确认与 Session source 日志去重推进。
- 同一 Session 的通知聚合；idle 用 followup，running 用 inject。`sessionController.resolveAgent()` 是 Hua 后台任务的恢复入口；`session-auto-resume` 保持可选。

S5 mock 验证使用基线 profile。F3 合入 hua profile 后需复测实际组合。

涉及的基线实现包括 `packages/api/session-controller/src/agent.ts`、`packages/experimental/session-auto-resume/src/index.ts`、`packages/jobs/tool-jobs/src/index.ts` 与 `packages/jobs/jobs-local/`。S5 不修改 Harness API 或 Session 格式。
