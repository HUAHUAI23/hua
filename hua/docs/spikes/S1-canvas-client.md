# S1：画布面板、Yjs 通道与 Tailwind 4

- 执行人：E3-codex
- 日期：2026-12-12
- 基线：`60f07bc1`（F2 合入前的 harness 基线）
- 状态：S1 基线结论经 B0 确认，规格审查修改已补充
- 评审人：B0

## 问题

验证 Hua 能否把画布作为 main 面板，将 Host 权威 Y.Doc 同步到 Client 镜像，并在 Hua Client 包接入 Tailwind 4 与样式隔离。

## 结论

### C2：Yjs 同步通道

采用 harness 的双向 `ctx.remote` Remote stream，复用 Gateway mux 的现有连接，不单独增加 WebSocket。Typert `RemoteStream<Out, In>` 支持 Host downlink 与 Client uplink，Client handle 提供发送、异步迭代与取消。Gateway 的 stream 帧使用 JSON，不能携带原生二进制 WebSocket 帧。Typert 仅为 unary 返回值提供 `Uint8Array` codec，Remote stream 的二进制类型会在生成阶段被拒绝。stream 中的 Yjs update 与 state vector 使用 base64 字符串。Gateway 默认 uplink inbox 为 256 KiB，downlink outbox 为 1 MiB。

M1 首次打开和重连走 unary snapshot，返回二进制差量与持久化 seq，随后从该 seq 开 Remote stream 接收后续更新。Host 重放快照后的日志再接入实时提交，避免订阅期间丢更新。进程内 CNV 接口使用 `Uint8Array`，wire state vector 入参和 stream 更新由通道适配器编码为 base64；Typert 不接受 Uint8Array 入参。Client 只提交 ops，Host Remote Controller 从认证连接确定 person origin。

基线 Gateway duplex stream 测试确认上行与下行共用 `/api/remote.mux`，stream protocol 将 item 放在 JSON WebSocket 帧中。Typert generator 测试确认 Remote stream 不支持 `Uint8Array`，该类型只支持 unary result。若未来改用原生二进制 stream，需要扩展 Typert stream type/codec、Gateway stream protocol 和 Client carrier，并为大帧另定背压和限额。

用 Yjs 13.6.27 构造 1000 个节点、999 条边的冷画布，包含节点字段、Y.Text 提示词与引用标识，不含媒体字节。权威 Y.Doc 的全量 update 为 510,432 bytes，base64 内容为 680,576 bytes，JSON stream item payload 为 680,629 bytes（不含 WebSocket framing）。通过本机 Gateway WebSocket 顺序创建 31 份冷镜像，热身样本丢弃后 30 次 state-vector 请求与全量同步中位数为 81.3 ms、P95 为 134.3 ms、最大值为 159.1 ms。每份镜像均校验了节点数、边数和最终 state vector。此测量覆盖 Gateway 流与 Yjs apply，不包含 React 渲染、磁盘读取及媒体缩略图加载。这是基线 stream 探测数据，M1 改用 unary 后需另测完整打开耗时。

Unary 大小检查覆盖 `rpc-host.ts` 的 FormData/Blob 输出、`http-bridge.ts` 的响应背压写入与 Client `rpc.ts` 的 multipart 解码。现行实现没有应用层响应大小上限，300 MiB 默认限额作用于请求体。M1 采用单个二进制附件返回快照。2026-12-12 的 `binary-rpc.host.spec.ts` 43 项测试通过，包含 gzip 与无压缩下 1 MiB 原始附件经真实 HTTP bridge 往返。Client 会缓冲 multipart，CNV-3 仍需检查大画布内存与实际 Hua 载体。后续 stream 采取逐笔确认，日志缺失或单笔超过帧预算时重取 unary 差量，详见 CNV `3。

### C3：画布主面板

使用 `ctx.slots.inject('main', ...)` 注册以画布 ID 为参数的 keyed 面板，通过 `ctx.layout.selectPanel(panelId)` 切换。现有 `ui-layout` 将 `main` 声明为 root-scoped keyed slot，`ui-plugin-manager`、`ui-schedule` 等插件已使用同一注册模式。会话绑定继续由 harness 会话服务维护，画布侧栏选择会话时调用 `ctx.uiWorkspace.openSession()`；画布导航本身不创建或替换 Session。

选中 main panel 时基线 Conversation 条目退出主列，`ui-sidebar-right` 的文件、终端等工具标签页也隐藏。B0 在 Issue #1 决定由 Hua main 内部组合画布和 Conversation，通过公开 slot/入口和 SessionProvider 绑定主会话，允许最小扩展公开入口并补测试。M1 每张画布只有一个可空的主会话，首次发送消息才创建，M2 再支持多会话。

新增的 `packages/client/ui-conversation/tests/canvas-composition.client.spec.tsx` 通过真实 SlotTestRuntime 安装 Conversation 插件，注册独立 keyed main 并调用公开 `conversation.content` factory。测试验证局部画布会话不会改变外层会话、返回全局对话、无会话时的 empty 分支与后续重新绑定。连同 apply wiring 和 SessionProvider 测试共 18 项通过。现有公开 factory 可复用，Conversation 私有组件可继续由原插件持有。无会话输入框当前禁用，M1 的首次消息懒创建需补草稿提交入口。此测试在 jsdom 运行，浏览器布局与视觉验收仍待完成。

### C6：Tailwind 4

Harness Client 构建会将导入的 CSS 编译为模块元数据样式表。启用 `__unstable_enable_client_isolation: style` 后，renderer 以原生 CSS `@scope` 限定包样式。临时包通过仓库 clientBundle 和 Lightning CSS 将 Tailwind 4.1.18 CSS 写入 Client 样式表元数据。产物为 4096 bytes，保留了 utility、主题变量和 preflight。renderer 测试确认用原生 CSS @scope 安装包样式。

F2 已通过 PR #18 合入。Hua profile 的 Loader 接线、主题 token 映射和明暗视觉验收继续在该基线上验证，隔离配置由 Hua bundle 的 Loader 条目启用。

## 推荐方案

- 画布主面板注册为 `main` keyed slot，沿用 `ui-layout`。
- 快照与 ops 使用普通 Remote API；快照返回原生二进制，后续增量使用 Remote stream 的 base64 帧与 seq 确认，复用 harness connection。
- Tailwind 4 限定在 `hua/packages/client/*`，主题引用 `--dsw-alias-*` token，开启 Client 样式隔离。
- Host CanvasRoom 是唯一持久 Y.Doc 写入者。Client 只发出用户意图和增量更新请求，Host 验证后应用、持久化并广播。

## 风险与后续验证

| 风险 | 后续验证 |
|---|---|
| 拖动频率下的 JSON/base64 背压尚未测量 | CNV-3 基准覆盖高频小增量、断线重连和队列积压，必要时节流或分块 |
| Gateway downlink outbox 为 1 MiB，基线全量 JSON payload 约 0.65 MiB | 首次与重连改走 unary 二进制快照，stream 超限时重新取快照 |
| 基线 Client 构建及 renderer scope 已验证，Hua profile 待接线 | 在已合入的 F2 上验证 Hua profile 主题 token 与明暗主题 |
| keyed main 激活时 Conversation 和工具标签页退出 | 按 B0 决定组合公共 Conversation 入口并验证 SessionProvider、焦点与折叠 |

## 验证记录

源码检查确认 keyed `main` slot、`ctx.layout.selectPanel()`、Typert duplex Remote stream、Gateway mux 与 CSS scope 路径。9 个定向测试文件共 307 项用例通过，覆盖 keyed main panel、Gateway duplex stream、Remote stream protocol、Typert binary stream rejection 与 Remote Uint8Array unary codec。Yjs 13.6.27 update/state vector 的 JSON/base64 往返、1000 节点冷镜像同步和 Tailwind 4.1.18 CLI → Lightning CSS 原型已通过。Tailwind 样式已写入临时 Client bundle 元数据，renderer scope 与右侧栏行为测试通过。F2 后验证 Hua profile 和画布与会话并排组合。
