# 模块规格：FCT-1 现场事实注入

- 负责人：E4-codex
- 评审人：B0-claude、E3
- 状态：评审中
- 里程碑：M1
- 相关：`hua/docs/engineering/B6-agent-integration.md` §5.3；`hua/docs/engineering/B4-canvas-engine.md` §5.4；`hua/docs/DECISIONS.md` C7

## 1. 职责与边界

`@hua/facts` 在 Agent 每个请求步骤前读取当前 Session 所绑定画布的初始概况或变化，按事实来源过滤、压缩和预算后，将消息加入当前 Step。它负责模型上下文的相关性、变化水位和 Session 恢复去重，不执行画布写入，不复述 Agent 自己已产生的改动。

M1 仅读取画布概况与 CNV-2 的变化记录。M2 可在相同协议中扩展资产、文档与 genTasks 的持久化事实来源。背景任务通知由 genTasks 与投递收据负责恢复，FCT 不以进程内 `ctx.jobs` settled 事件作为事实来源。

事实是状态描述，不是程序闸门。是否调用工具、选择范围或改变产物由 Agent 与用户决定。需要观察某个具体节点时，事实摘要提供 `canvas_read` 入口。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/facts` | Service Definition、Host provider、Agent Loop 消费者；facts Session event 与 Message source 类型声明 | `ctx.huaFacts`；Session 与 LLM 类型扩展 |
| `@hua/canvas` | Service Definition | `ctx.canvas` |
| harness token meter | 事实消息 token 估算 | `ctx.tokenMeter` |

`@hua/facts` 只依赖 `@hua/canvas` 的服务定义，不依赖 `@hua/canvas-yjs` provider。Agent Loop 监听安装在 Hua Host profile 中；卸载时通过 `ctx.effect()` / `ctx.on()` disposer 移除。

## 3. 服务接口

```ts
interface HuaFacts {
  snapshot(sessionId: SessionId): Promise<CanvasFactsSnapshot | undefined>
  changes(sessionId: SessionId, sinceSeq: number): Promise<CanvasFactsDelta>
}

interface CanvasFactsSnapshot {
  canvasId: CanvasId
  seq: number
  fingerprint: string
  overview: CanvasOverview
}

interface CanvasFactsDelta {
  canvasId: CanvasId
  seq: number
  fingerprint: string
  changes: readonly CanvasChange[]
}
```

`SessionId`、`CanvasId` 使用 `@hua/ids` 品牌类型。`snapshot()` 通过 `canvases.session_id` 查找该 Session 作为主会话绑定的画布。M1 每个画布只有一个主会话，不是该画布主会话的 Session 返回 `undefined`，不创建画布。`changes()` 的 `sinceSeq` 是 CNV-2 单调递增的画布 `seq`，返回的 `fingerprint` 是画布状态指纹，用于判断状态是否变化，不能作为水位。查询排除 `origin.author` 为 `agent` 或 `plan` 的记录，并按节点与字段归并同一批变化。卸载中的画布或无法读取的 seq 返回带稳定错误码的 `HarnessError`，不得伪装为空变化。

事实 provider 在 `agent/pre-step` waterfall 中先 `await next()`，再基于该 decision 追加当前 Step 的消息，并返回 `{ ...decision, messages }`。每个 listener 都调用 `next()`。不调用 `agent.inject()`，因为该方法会延迟到下一 Step，`agent/pre-step` 是当前请求的唯一 facts 来源。运行中异步到达的任务结果由 agent-wake 按 S5 协议投递。

Hook 仅在 decision 为 `enter`、Signal 未取消且有本次请求时生成事实。`reject`、取消、无请求的空 Step 不追加消息。Facts 排在本次用户输入之后，其他 Session snapshot context 之前。它不改系统提示词。

## 4. 数据

FCT 不创建 SQLite 表或媒体文件。画布数据与来源由 B4 保存。已注入水位保存在 Session 事件日志中，可在 cold restore 后重建。

每条由成功读取产生的事实消息使用 `user/message` 记录，并在持久化 Message source 中包含 `canvasId`、`seq`、`fingerprint`、事实类型和内容摘要校验值。`seq` 是最后包含在消息中的变化水位，`fingerprint` 只用于判断画布状态是否变化。消息正文只包含模型需要的概况或变化以及可调用的 `canvas_read` 指引，水位与 fingerprint 不写进模型可见正文。读取失败时追加简短的 `user/message`，其 source 为 `hua-facts-read-error` 并包含结构化错误码，不包含水位，不推进恢复水位；消息正文提示画布状态暂时不可读并建议调用 `canvas_read` 重试。

每条成功纳入请求的 facts message 同时对应 `hua/facts-injected` 事件，载荷包括 `sessionId`、`canvasId`、`seq`、`fingerprint`、`messageId`、初次概况或增量类别、纳入条目数与被折叠条目数。恢复模型可见事实的水位以 Session 中已记录的 facts `user/message` source 为准；仅有 `hua/facts-injected` 而缺少对应 message 时不得推进该事实水位。这样即使事件与 inbox 消息写入之间发生中断，Agent Loop 已写入的模型输入仍可恢复，未进入请求的候选事实会在下次重试。

若自上次水位后的变化全由 Agent 或 plan 自己造成，FCT 不创建模型输入消息，改写入 `hua/facts-watermark` 事件推进 `seq` 并记录状态 `fingerprint`。恢复时，该事件只可推进到其记录的 seq；存在更晚的 facts message source 时以 message 的 seq 为准。新消息 source 与 event type 属于 Session 持久化类型扩展，实施时需增加未知 source kind / 未知 event 的读取兼容测试。不修改 Session 格式版本，除非既有未知事件读取行为无法安全解释该事件。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/facts-injected` | facts 消息已被接受到当前 Step 后 | Session、画布、消息 ID、seq、fingerprint、事实类别与预算裁剪计数 | facts 水位投影、评测与调试 |
| `hua/facts-watermark` | 变化只有 Agent / plan 自身操作且无需模型输入时 | Session、画布、seq、fingerprint | 避免重复扫描自身变化 |
| `hua/facts-read-failed` | 读取画布失败且错误提示消息已进入当前 Step 后 | Session、画布（若已知）、错误码、消息 ID | 调试与评测，不影响水位 |
| 画布更新事件 | B4 事务提交后 | CNV-2 的 seq、origin 与变化类型 | `ctx.canvas.describeChanges()`，不直接送模型 |

模型可见内容仍以 `user/message` 为权威记录；facts message source 恢复模型可见事实水位，`hua/facts-injected` 仅作审计副本，`hua/facts-watermark` 仅记录不产生模型输入的自有变化，读取失败消息不推进水位。每个 waterfall listener 调用 `next()`。

## 6. 给模型的工具

FCT 不注册工具。画布细节由 `canvas_read` 返回，工具卡片由 TOOL-CNV / UI-CARDS 规格负责。

| 消息 | 内容 | token 上限 |
|---|---|---:|
| 首次概况 | 画布标题、节点总量与类型计数 | 300 |
| 后续变化 | 自上次已记录 seq 后的用户/外部变化，含节点稳定 ID、字段与新状态摘要 | 200 |

预算由 `ctx.tokenMeter.estimateMessage()` 的固定估算器统一计量，计入 Message 结构开销。`@hua/facts` 的 Config 可调低两个上限，不能超过 300 / 200。若当前 composition 没有 token meter，插件加载失败，不以字符数猜测并继续运行。估算是上下文预算指标，不承诺等于厂商计费 tokenizer。

渲染只保留完整变化条目。超过预算时按变化顺序保留能放入预算的条目，结尾说明还有多少条未展开并提示调用 `canvas_read`。被折叠项不在后续 Step 无限重复，Session 水位以整批变化的最后 `seq` 前进，并记录对应状态 fingerprint。

## 7. 给人的 UI

没有独立 UI。事实消息以普通的可回放 Session 消息呈现；内容说明事实发生在哪个画布、变化数量以及详情可用 `canvas_read` 查询。

## 8. 失败与恢复

| 情况 | 处理 |
|---|---|
| Session 未绑定画布 | 不追加 facts，继续当前 Step |
| 首次快照或变化读取成功 | 构造预算内消息并加入当前 Step decision |
| 读取画布失败 | 结构化记录稳定错误码；本次仍照常进入 Step，追加一条简短且可从 Session 重建的 facts 消息，说明画布暂时无法读取并建议用 `canvas_read` 重试；不推进 `seq` 或 fingerprint |
| 已记录 seq 因画布压缩而失效 | 读取当前快照并重新注入一次画布概况，以新 seq 与 fingerprint 建立水位 |
| token meter 未装载或估算异常 | profile 加载失败或当前 Step 返回可见的运行错误，不绕过预算 |
| facts 消息进入 Session 前 Step 被取消 | 没有水位推进，下次 Step 重试读取 |
| 消息已持久化但恢复水位事件缺失 | 从消息 source 恢复水位，避免漏掉已经给模型的事实 |
| 恢复水位事件存在但对应消息缺失 | 忽略该水位，重新生成事实消息 |
| 多个画布变更同时发生 | 按 CNV seq 归并至一次状态 fingerprint；后续变更在下一次读取投递 |
| 画布只发生 Agent/plan 自有变更 | 写入 `hua/facts-watermark` 事件，更新可恢复 seq 与 fingerprint，但不唤醒、不增加模型输入 |

只有缺少 token meter 这类 composition 配置错误会阻止插件加载。画布读取错误不拒绝 Step，也不丢弃当前 inbox；短错误事实作为本 Step 的持久化消息，与结构化错误日志对应。

## 9. 性能预算

- 单次读取只取当前 Session 绑定画布的摘要或 sinceSeq 变化，不扫描其他画布。
- 首次概况 ≤ 300 token estimate；每次增量 ≤ 200 token estimate。
- 事实渲染与 fingerprint 计算不调用 LLM，不执行数据库长事务。
- 画布变化查询目标为 ≤ 50 ms（不含首次载入 Y.Doc）；性能按 CNV-2 500 节点基准记录。

## 10. 测试计划

- 单元：变化归并、Agent/plan origin 过滤、稳定 fingerprint、确定性排序、混合中英文 budget truncation、预算恰好命中与下一个完整条目超限。
- 服务契约：未绑定画布、缺失画布、过期 seq、来源过滤参数传递与取消。
- Agent Loop 集成：waterfall 必调 `next()`；facts 出现在当前 Step request；不调用 `agent.inject()` 导致延后一 Step；reject、空请求及 AbortSignal 不追加消息。
- Session 恢复：首次概况只一次；后续 delta 从已记录 seq 继续并比较 fingerprint；Agent 自己刚写入的节点不重复；事件/消息交错故障路径恢复不漏事实或错推进水位；失效 seq 时重新发送概况；已折叠事实可经 canvas_read 读取当前状态。
- 重启 Host 后用相同 Session 与 mock LLM 校验消息和 watermark 可从 Session 日志复原。
- 兼容回放：未知 Message source kind 的旧 `user/message` 正文仍能从 Session 日志投影并回放。
- 录制回放用例：用户手动改节点标题后，下一次模型请求中出现新标题；纯 Agent 改动不增加 facts tokens；超预算时摘要包含折叠数量与读取指引。
- 评测记录每次请求的估算 token、变化命中率、折叠数量、重复事实率与事实后正确选取工具的比例。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| Service Definition、Message source 与 Session event 声明 | 0.5 人日 | F7a、B0 review |
| Canvas snapshot/delta provider、origin filtering 与 watermark projection | 0.5 人日 | CNV-2 |
| Agent Loop hook、预算渲染与 Session 恢复集成测试 | 0.75 人日 | F3、token-meter |
| 录制评测场景与指标 | 0.25 人日 | TOOL-CNV、FCT provider |

## 12. 已确认约束与后续扩展

- M1 概况不包含运行中或失败计数；TSK/FLW 提供持久状态查询后再扩展该内容，不能用零代表尚未实现的状态来源。
- `seq` 是唯一变化水位，`fingerprint` 只表示状态指纹。CNV 变化历史因压缩或迁移前缺少逐变更记录而不可用时，`describeChanges` 返回稳定错误码，FCT 使用当前快照重发一次概况并建立新水位。
- `hua/facts-injected`、`hua/facts-watermark` 与 `hua/facts-read-failed` envelope 标记 `ignorable: true`，不升 Session 格式版本。facts 消息 source 是模型可见事实水位的权威记录；watermark 只能推进到自身记录的 seq，若存在更晚的 facts message source，以消息水位为准；审计事件不参与恢复。
- 迁移前的 `canvas_updates` 不回填变化记录。旧 cursor 若早于最早可描述的 seq，按历史不可用处理并重发概况。
- M2 增加 genTasks、资产或文档事实时，由对应领域提供持久水位和确定性 probe；不以 Harness `ctx.jobs` 内存事件作为可恢复事实。
