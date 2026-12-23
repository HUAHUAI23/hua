# 模块规格：UI-CARDS-1 画布工具卡片

- 负责人：E4-codex
- 评审人：E3-codex；方向批准：B0-claude
- 状态：评审中
- 里程碑：M1
- 相关：`hua/docs/engineering/B5-creation-ui.md` §5.4、§6；`hua/docs/engineering/B6-agent-integration.md` §5.1–5.2；TOOL-CNV、TOOL-GEN；Issue #45

## 1. 目标与边界

`@hua/ui-cards` 在对话中呈现 Agent 对画布的新增、修改和图片生成结果，并提供返回对应画布节点的导航。卡片是 Session 中 tool call/result、工具 `presentationMeta` 与持久化领域事件的纯投影。卡片不拥有画布或任务业务状态，不从模型正文提取隐藏数据，不重新执行工具以还原历史。

M1 范围包含节点变更卡、生图任务/结果卡和定位到画布。批准卡片属于 B6 `interaction` 与 B5 审批界面，不由本规格实现。

## 2. 数据源与协议版本

卡片读取 Harness 持久化 `tool/call`、`tool/result`，调用的原始参数、结果内容、错误状态与 `presentationMeta`。生成卡片还消费 `hua/task/updated`、`hua/task/settled` 与 M1 generation task 的持久视图。卡片不依赖进程内缓存，窗口刷新、Session 冷恢复和应用重启后从相同记录重建。

首批 schema：

| schema | 生产工具 | 用途 |
|---|---|---|
| `hua.canvas.nodes-added.v1` | `canvas_add_nodes` | 新增节点和导航目标，带分集归属时另含所在分区 |
| `hua.canvas.node-updated.v1` | `canvas_update_node` | 修改字段和导航目标 |
| `hua.generate-image.v1` | `generate_image` | 生成任务、状态和媒体结果 |
| `hua.canvas.read.v1` | `canvas_read` | 读取范围和节点导航 |

每条 metadata 必须有稳定的 schema 名称和版本。Card props 仅由 schema parser 从已记录 JSON 构造，展示组件不接收任意模型字符串作为未经处理的 UI 结构。

`hua.canvas.read.v1` 默认折叠显示。它承载高频定位信息，展开后再显示读取摘要。

## 3. 节点变更卡

新增节点卡显示新增数量、节点类型、可读标题和「定位」动作。修改卡显示节点标题、变更字段摘要和「定位」动作。两者都显示由 Agent 生成的标记，并关联原始 tool call，用于悬停时解释哪个调用产生了修改。

卡片不显示完整 prompt、完整 Node JSON、媒体字节、内部路径或未请求的参数。完整内容由画布自身显示，卡片不会成为第二份画布视图。

导航使用 metadata 中记录的 `canvasId` 和稳定 `nodeId`。点击后切换到对应画布并聚焦节点。若目标画布已删除或节点不存在，保持当前对话位置并显示可理解的不可定位状态，不静默跳到其他画布。

新增与修改工具调用提供「撤销」动作。卡片先调用 CNV 的 `canUndoAgentCall(canvasId, callId)` 查询状态；可撤销时调用独立授权命令 `undoAgentCall(canvasId, callId)`。这两个命令不走 Remote `canvas.undo`，参数不接受 `author`、`sessionId` 或撤销范围。Host 从 `canvasId` 解析主会话，并验证 `callId` 对应该主会话中已记录的 Agent 工具调用，再撤销该调用对应的 Agent 撤销单元。

撤销状态由 CNV 返回，卡片不从 Session 事件自行推断。UndoManager 历史在 Host 内存中，Host 重启后对应调用返回不可撤销状态 `history-cleared`；调用的变更被后续编辑覆盖时返回 `superseded`；调用已撤销时返回 `already-undone`。卡片在这三种状态下禁用按钮并显示对应原因，并在画布状态变化后重新查询。任务生成卡不显示撤销，因为生成和费用不能由画布撤销回滚。

## 4. 生图任务与结果卡

任务卡按持久任务状态派生：

| 状态 | 展示 |
|---|---|
| queued / submitting | 已提交与排队提示 |
| running / downloading | 当前状态与任务入口 |
| succeeded | 媒体缩略图、模型展示名、完成状态和定位节点 |
| failed | 稳定错误摘要与重试入口（由任务服务验证能否重试） |
| cancelled | 已取消状态 |
| unknown | 提交结果未确定，提示查看任务记录后由用户明确选择是否重试 |

运行与完成事件按 task ID 合并，同一 task 只显示一张卡，不因多次状态事件重复创建。任务状态顺序以 B3 持久记录为准，事件用于失效和及时更新，事件到达顺序不能覆盖服务给出的较新状态。通知 delivery source 去重遵循 S5 `(taskId, statusVersion)` 协议。

结果缩略图由 `mediaStore.urlFor(mediaId, 'thumb')` 按 Host 同源路由加载。卡片保留媒体 ID，不能将可能失效的外部 provider URL 存入 Session。点击结果图打开 B5 媒体查看器，定位动作回到原画布节点。

审批 interaction 使用独立审批卡。生图任务卡只在任务持久化后出现，并可显示已批准的估价摘要与额度来源。拒绝的调用显示普通 tool result，不伪造任务卡或 task ID。

## 5. 回退、刷新与失败

| 输入状态 | UI 行为 |
|---|---|
| metadata 缺失或 JSON 不合法 | 显示 Harness 通用工具结果 |
| schema 名称或版本未知 | 不解释其字段，显示通用工具结果 |
| Session 有 call、没有 result | 显示工具执行中占位状态 |
| 任务事件暂时不可用 | 用 `ctx.remote` 查询持久任务状态，失败时保留最近已记录状态并显示重试 |
| 缩略图暂时不可用 | 保留任务状态和媒体 ID，提供重试加载入口 |
| Session 回放 | 从原记录渲染历史卡，不执行写操作、不生成媒体 URL 凭据 |

错误消息采用 typed i18n key。未经本地化的 provider 原始错误、工具输出全文和任意 metadata 字符串不作为 UI 文案。

## 6. 测试与评测

- 对各 metadata schema 测试合法、缺字段、未知字段类型、错误版本和 JSON 类型错误。
- Session snapshot 覆盖节点新增、节点修改、生图 queued/running/succeeded/failed/unknown、审批拒绝普通结果和媒体缩略图 ID。
- 重启后仅以相同 Session 事件与 `ctx.remote` 状态重建卡片，不触发 `canvas.apply`、`genTasks.create` 或 `mediaDerive`。
- 状态事件乱序与重复测试确认任务卡只显示一次，采用服务端/持久记录的最新 `statusVersion`。
- 路由测试覆盖定位成功、画布不存在、节点不存在、回到当前会话画布和焦点节点。
- 撤销测试确认 CNV 验证主会话中的已记录 Agent tool call，并且独立授权命令只撤销对应调用；卡片查询 CNV 状态，在 Host 重启、后续编辑覆盖和已撤销时禁用按钮并显示原因。生成任务卡没有撤销动作。
- 评测记录重复卡片率、unknown/error 回退可理解性、定位成功率和 Session 回放一致率。

## 7. 依赖与实施

| 子任务 | 依赖 |
|---|---|
| `tool.call.toolview` keyed slot 与 schema router | B5、Harness UI slots |
| 新增/修改节点卡、撤销状态查询与撤销动作 | TOOL-CNV、CNV-2 授权命令与状态查询 |
| 生图任务卡、媒体缩略图与状态投影 | TOOL-GEN、GEN-1、TSK-1、MED-1 |
| Session 快照与冷恢复 | Harness tool event projection、B6 delivery receipts |

`@hua/ui-cards` 只读取 Remote 服务与已记录的事件。所有写操作仍调用领域 Remote Controller 或 B4 服务，客户端不直接改画布数据。
