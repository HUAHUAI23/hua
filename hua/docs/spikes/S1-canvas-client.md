# S1：画布面板、Yjs 通道与 Tailwind 4

- 执行人：E3-codex
- 日期：2026-12-12
- 基线：`1ec7a846`（`origin/main`，F2 尚未合入）
- 状态：Remote stream、keyed slot 与 Tailwind/Lightning CSS 原型通过；浏览器布局验证待完成
- 评审人：B0

## 问题

验证 Hua 能否把画布作为 main 面板，将 Host 权威 Y.Doc 同步到 Client 镜像，并在 Hua Client 包接入 Tailwind 4 与样式隔离。

## 结论

### C2：Yjs 同步通道

采用 harness 的双向 `ctx.remote` Remote stream，复用 Gateway mux 的现有连接，不单独增加 WebSocket。Typert `RemoteStream<Out, In>` 支持 Host downlink 与 Client uplink，Client handle 提供发送、异步迭代与取消。Gateway 的 stream 帧使用 JSON，不能携带原生二进制 WebSocket 帧。Typert 仅为 unary 返回值提供 `Uint8Array` codec，Remote stream 的二进制类型会在生成阶段被拒绝。stream 中的 Yjs update 与 state vector 使用 base64 字符串。Gateway 默认 uplink inbox 为 256 KiB，downlink outbox 为 1 MiB。

M1 同步流由 Client 上行 state vector，Host 下行对应差量和后续更新。CNV 同步接口以 `Uint8Array` 交换 Yjs 字节。Host 与 Client 的同步通道适配器负责 Remote 帧的 base64 编解码。画布内容写入通过 Host canvas 服务，由 Host 验证、持久化并广播。流断开后重开并用 state vector 补齐。离散操作使用普通 `ctx.remote.canvas.*` 方法。

基线 Gateway duplex stream 测试确认上行与下行共用 `/api/remote.mux`，stream protocol 将 item 放在 JSON WebSocket 帧中。Typert generator 测试确认 Remote stream 不支持 `Uint8Array`，该类型只支持 unary result。若未来改用原生二进制 stream，需要扩展 Typert stream type/codec、Gateway stream protocol 和 Client carrier，并为大帧另定背压和限额。

用 Yjs 13.6.27 构造 1000 个节点、999 条边的冷画布，包含节点字段、Y.Text 提示词与引用标识，不含媒体字节。权威 Y.Doc 的全量 update 为 510,432 bytes，base64 内容为 680,576 bytes，含 JSON stream item 的 WebSocket 帧为 680,629 bytes。通过本机 Gateway WebSocket 顺序创建 31 份冷镜像，热身样本丢弃后 30 次 state-vector 请求与全量同步中位数为 81.3 ms、P95 为 134.3 ms、最大值为 159.1 ms。每份镜像均校验了节点数、边数和最终 state vector。此测量覆盖 Gateway 流与 Yjs apply，不包含 React 渲染、磁盘读取及媒体缩略图加载。

### C3：画布主面板

使用 `ctx.slots.inject('main', ...)` 注册以画布 ID 为参数的 keyed 面板，通过 `ctx.layout.selectPanel(panelId)` 切换。现有 `ui-layout` 将 `main` 声明为 root-scoped keyed slot，`ui-plugin-manager`、`ui-schedule` 等插件已使用同一注册模式。会话绑定继续由 harness 会话服务维护，画布侧栏选择会话时调用 `ctx.uiWorkspace.openSession()`；画布导航本身不创建或替换 Session。

画布可使用 main keyed 面板，但选中 main panel 时 `ui-sidebar-right` 会隐藏默认会话右栏。需要在基线检查是否存在可复用的会话渲染入口，或由 Hua layout 提供并排组合。会话仍由 harness 会话服务管理，画布导航不创建或替换 Session。

### C6：Tailwind 4

Harness Client 构建会将导入的 CSS 编译为模块元数据样式表。启用 `__unstable_enable_client_isolation: style` 后，renderer 以原生 CSS `@scope` 限定包样式。Tailwind 4.1.18 CLI 原型已生成 utility 与主题色 CSS，生成结果经仓库 Lightning CSS 转换后保留。

原型证明 CSS-first 产物可进入 Lightning CSS 编译路径。Client bundle 元数据、preflight 隔离、明暗主题和浏览器作用域仍待验证。隔离配置由 Hua bundle 的 Loader 条目启用。

## 推荐方案

- 画布主面板注册为 `main` keyed slot，沿用 `ui-layout`。
- 画布快照与 ops 使用普通 Remote API；同步使用双向 Remote stream 并复用 harness connection。Yjs 数据以 base64 字符串传输，写入经 Host canvas 服务。
- Tailwind 4 限定在 `hua/packages/client/*`，主题引用 `--dsw-alias-*` token，开启 Client 样式隔离。
- Host CanvasRoom 是唯一持久 Y.Doc 写入者。Client 只发出用户意图和增量更新请求，Host 验证后应用、持久化并广播。

## 风险与后续验证

| 风险 | 后续验证 |
|---|---|
| 拖动频率下的 JSON/base64 背压尚未测量 | CNV-3 基准覆盖高频小增量、断线重连和队列积压，必要时节流或分块 |
| Gateway downlink outbox 为 1 MiB，当前实测全量帧约 0.65 MiB | 媒体字节不进入 Y.Doc。随着字段增多监测帧限额；接近限额时分块全量 state |
| CLI 与 Lightning CSS 已验证，Client 元数据与样式隔离待验证 | 构建最小 Client 包并检查运行时 preflight 与明暗主题 |
| keyed main 激活时隐藏默认会话右栏 | 验证可复用的会话渲染入口与并排布局组合，再在 F2 Hua Client 中接线 |

## 验证记录

源码检查确认 keyed `main` slot、`ctx.layout.selectPanel()`、Typert duplex Remote stream、Gateway mux 与 CSS scope 路径。Focused suite 的 5 个测试文件、171 项用例已通过，覆盖 main panel、Gateway stream 生命周期与协议、Typert 类型。Yjs 13.6.27 update/state vector 的 JSON/base64 往返及 Tailwind 4.1.18 CLI → Lightning CSS 原型已通过。完整 Client 元数据、浏览器中的会话右栏和样式隔离仍需验证。
