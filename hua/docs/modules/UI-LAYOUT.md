# 模块规格：UI-LAYOUT 对话与画布统一布局

- 负责人：E3-codex
- 评审人：B0、E1（Client 构建与 profile）
- 状态：草稿
- 里程碑：M1
- 相关：ADR-0008、[B5 创作界面](../engineering/B5-creation-ui.md)、[S1](../spikes/S1-canvas-client.md)

## 1. 职责与边界

UI-LAYOUT 按[界面升级 §2](../design/ui-refresh.md#2-布局)组合左侧对话、右侧画布面板，负责画布首页导航和主会话的首次创建与恢复。画布内容由 UI-CANVAS 编辑，会话历史与输入框由 harness Conversation 管理。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/ui-layout-host` | Host 插件，提供主会话 Remote，协调画布绑定与会话打开 | `ctx.canvas`、`ctx.sessionController`、`ctx.canvasSessionRemote` |
| `@hua/ui-layout` | Client 插件，导航与画布/会话组合 | `ctx.layout`、`ctx.slots`、`ctx.remote`、`ctx.uiWorkspace` |

画布首页使用 keyed `main`。普通会话通过 `conversation.hero.frame` 传入原有对话内容，画布页通过局部 SessionProvider 使用 `conversation.content`。两个入口共用 `hua.canvas.pane`，保留同一份会话内容和画布实例。

## 3. 服务接口

`@hua/ui-layout-host` 注册 `canvasLayout.ensureMainSession({ canvasId, draft? }, signal?)`。Client 通过 `ctx.remote.canvasLayout` 调用，结果为 `RemoteResult<{ sessionId: SessionId }>`。Host 通过 CNV 读取和原子绑定会话 ID，使用 harness 的 `sessionController.resolveAgent` 打开会话。仅当返回 `session/not-found` 时调用 `sessionController.create`，其他错误直接返回给调用方。

普通会话点击「打开画布」时，`canvasLayout.openSessionCanvas(sessionId)` 校验本机所有者，解析已有会话并调用 `canvasSelection.target`。助手已选画布优先，其次是绑定的主画布，均不存在才按会话主题创建。打开结果节点时按事件给出的画布与节点定位，不改绑主会话。

Client 导航使用 harness 的 `ctx.layout.selectPanel(panelId)`，数据读取使用 B4 的 canvas Remote 与 harness workspace/session API。

| 操作 | 行为 |
|---|---|
| `openCanvas(canvasId)` | 加载元信息，选择画布 keyed main panel，恢复已有主会话或显示未发消息的输入区 |
| `openHome()` | 选择首页 main panel |
| 关闭画布 | 隐藏画布并保留当前会话和视口。重新打开时，画布页恢复原画布，普通会话重新确认助手的目标，目标未变时复用原实例和视口 |
| 首次发送消息 | 画布页以 `draft: true` 打开会话。首条用户消息入队时 Host 用 CNV `bindSession` 固定主会话，输入框继续使用原会话 |

M1 一张画布只有一个主会话，`canvases.session_id` 可为空。打开未绑定画布时，与普通新会话一样使用空白 Session，按画布 ID 隔离并在重开时复用，不写入画布绑定，也不列入最近会话。文字创作等未传 `draft` 的调用立即绑定同一候选 ID。`ensureMainSession` 可并发重试；CNV `bindSession` 在单个 SQLite 事务中只设置空绑定并返回最终绑定值。绑定可能指向尚未创建的 Session。并发调用和创建失败后的重试复用同一绑定 ID，已存在时直接打开。导航参数不放进 Session 历史。助手的 `open_canvas` 只写入会话操作目标，不调用面板导航或 `ensureMainSession`，详见 [CNV §3](CNV.md#3-服务接口)。

## 4. 数据

画布关联数据由 CNV 的 `canvases` 管理。对话宽度和并排、放大画布偏好按画布保存在 hua.db `canvas_view_state`。关闭和窄窗单栏只影响当前窗口。旧 `floating`、`conversation` 偏好按并排显示，`collapsed` 按放大画布显示。临时 hover、选中与拖拽态仅在 Renderer 内存中。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/canvas/navigate` | 点击结果或跳转节点 | canvasId、nodeId | 当前会话或画布页 |
| `hua/canvas/locate-conversation` | 定位来源 | 画布与消息标识 | 当前对话 |
| `hua/canvas/draft-target` | 查找首条消息的 @ 候选 | 草稿会话 ID | 未绑定画布 |
| `hua/canvas/selected-target` | 解析对话引用和 @ 候选 | 会话 ID | 会话已选画布，关闭面板后仍可读取 |
| `hua/canvas/reference-nodes` | 引用选区 | 画布与节点列表 | 当前输入框 |

不新增模型可见 Session 事件。

## 6. 给模型的工具

布局切换仅影响当前窗口。普通会话每次点击「打开画布」都复用助手的目标选择逻辑，自动创建会沿用已有的 `hua/canvas-selected` 事件。助手通过 `list_canvases`、`create_canvas` 和 `open_canvas` 查询、创建与选择画布。

## 7. 给人的 UI

- 对话默认占可用宽度的三分之一。拖动分隔线或用左右方向键调宽，双击复位。拖到左边缘放大画布，右边缘关闭画布。
- 放大时只露出底部居中的原输入框。「展开对话」或 Esc 恢复并排。编辑区宽度不超过 720 px 时单栏切换，展开对话时隐藏画布。
- 切换布局保留草稿、引用、滚动位置、进行中的回答与画布视口。首条消息前后使用同一会话输入框。空白会话展示可点击的示例，只追加草稿，不自动发送。
- 右上角提供撤销、画布设置、放大或展开对话、关闭。加载与失败提示使用中英文词典，失败可重试。

## 8. 失败与恢复

找不到已注册 main panel 时不切换布局。画布读取或 Session 恢复失败时保留上一个可见面板，并给出本地化错误与重试。Host 连接重置后重读画布与会话基线。

## 9. 性能预算

- 打开 1000 节点画布整体 < 1s。
- 主面板切换不重挂全局 layout、sidebar 和 conversation 插件。
- 画布导航期间不触发无关 Session 历史读取。

## 10. 测试计划

- 插件 slot 注册、画布/home/conversation 导航及插件卸载 disposer。
- keyed panel 不存在、Remote 失败、Host 重连与 Session 恢复失败。
- 打开无主会话的画布不写入主会话绑定，首次消息与并发重试只绑定一个主会话。
- 画布切换恢复对应主会话，插件卸载清理 SessionProvider 与订阅。
- Playwright 覆盖新建画布、首条消息、画布间切换、分隔线操作、单栏切换和普通会话打开画布。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| main 面板与导航 | 1 人日 | S1 |
| 对话与画布面板组合 | 1 人日 | CNV-1、harness UI |
| 视图偏好与端到端验证 | 1 人日 | F2、E2E 环境 |
