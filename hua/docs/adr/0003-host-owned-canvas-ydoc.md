# ADR-0003：画布的 Y.Doc 由 Host 持有

- 状态：已接受（2026-12-13 定稿：S1 于 PR #17 验证画布作为 main 面板、Host 持有 Y.Doc 并经 Remote 同步，结论见 `hua/docs/spikes/`）
- 日期：2026-12-12

## 背景

mina 的固定决策是「服务器从不写画布，Plan 插入是客户端的 ydoc 事务」，那是多副本 Web 服务下的取舍。桌面端只有一个 Host 进程，Agent 的工具也运行在 Host 中。

## 决定

- Host（`@hua/canvas-yjs`）持有每个画布的权威 Y.Doc，持久化为 SQLite 中的更新日志 + 定期快照（沿用 mina 的追加日志与压缩算法）；
- Agent 工具直接调用 `ctx.canvas.apply()`；
- Renderer 通过 y-protocols 同步一份镜像，人的修改以 `origin = person` 提交；
- 撤销栈按 origin 区分，「撤销 Agent 的修改」是一个独立的操作。

## 理由

人和 Agent 修改同一份数据，不需要「先发给客户端再插入」的绕路；窗口关闭后 Agent 仍然可以工作。

## 待 S1 确定

同步通道是走 harness connection，还是走独立的 WebSocket 路由。
