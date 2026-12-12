# ADR-0005：生成任务持久化，独立于进程内的 jobs

- 状态：提议
- 日期：2026-12-12

## 背景

harness 的 `dsh-jobs-local` 只在进程内存中保存任务。视频生成需要几分钟，用户可能中途退出；而厂商侧的任务仍在运行，并且会计费。

## 决定

- `ctx.genTasks` 把任务（含厂商 task id、所用连接、幂等键、状态）写入 `hua.db`；
- Agent 发起的任务额外通过 `ctx.jobs` 注册一个 job，用于完成通知；
- Host 启动时对账：把所有 `submitting`、`running`、`downloading` 状态的任务重新纳入轮询；
- 任务完成时，如果所属的 Agent 不在内存中，先恢复其 Session，再投递通知；
- 状态迁移使用条件更新，幂等键为 `<sessionId>:<callId>`，或 UI 生成的 UUID。

## 理由

不丢结果，不重复扣费；与 mina 的「后台作业 + 通知唤醒」模型一致。
