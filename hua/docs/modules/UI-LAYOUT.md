# 模块规格：UI-LAYOUT 画布为主的应用布局

- 负责人：E3-codex
- 评审人：B0、E1（Client 构建与 profile）
- 状态：草稿
- 里程碑：M1
- 相关：ADR-0008、[B5 创作界面](../engineering/B5-creation-ui.md)、[S1](../spikes/S1-canvas-client.md)

## 1. 职责与边界

UI-LAYOUT 负责画布页面组合及主会话的首次打开与创建。main 显示当前画布或首页，右侧显示与当前画布关联的 harness Conversation，左侧沿用 harness 导航。UI-LAYOUT 不保存画布业务数据，不替代 harness root frame 或会话管理。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/ui-layout-host` | Host 插件，提供主会话 Remote，协调画布绑定与会话打开 | `ctx.canvas`、`ctx.sessionController`、`ctx.canvasSessionRemote` |
| `@hua/ui-layout` | Client 插件，导航与画布/会话组合 | `ctx.layout`、`ctx.slots`、`ctx.remote`、`ctx.uiWorkspace` |

插件注册 keyed `main` 面板，通过 `ctx.layout.selectPanel()` 选择画布或首页。画布 main 内部并排组合画布和 harness `ui-conversation`，通过 SessionProvider 绑定画布主会话。

## 3. 服务接口

`@hua/ui-layout-host` 注册 `canvasLayout.ensureMainSession({ canvasId }, signal?)`。Client 通过 `ctx.remote.canvasLayout` 调用，结果为 `RemoteResult<{ sessionId: SessionId }>`。Host 通过 CNV 读取和原子绑定会话 ID，使用 harness 的 `sessionController.resolveAgent` 打开会话。仅当返回 `session/not-found` 时调用 `sessionController.create`，其他错误直接返回给调用方。

Client 导航使用 harness 的 `ctx.layout.selectPanel(panelId)`，数据读取使用 B4 的 canvas Remote 与 harness workspace/session API。

| 操作 | 行为 |
|---|---|
| `openCanvas(canvasId)` | 加载元信息，选择画布 keyed main panel，恢复已有主会话或显示未发消息的输入区 |
| `openHome()` | 选择首页 main panel |
| `openConversation()` | `ctx.layout.selectPanel(null)` |
| 首次发送消息 | Client 调用 `canvasLayout.ensureMainSession({ canvasId })`；Host 先读 `canvases.session_id`，为空时生成 UUIDv7 候选 ID 并调用 CNV `bindSession`，随后用最终绑定 ID 打开或创建 Session。Client 取得该会话引用后调用 `session.prompt` 发送消息 |

M1 一张画布只有一个主会话，`canvases.session_id` 可为空。打开画布不创建会话，第一次发送消息时才创建。`ensureMainSession` 可并发重试；CNV `bindSession` 在单个 SQLite 事务中只设置空绑定并返回最终绑定值。绑定可能指向尚未创建的 Session。并发调用和创建失败后的重试复用同一绑定 ID，已存在时直接打开。导航参数不放进 Session 历史。助手的 `open_canvas` 只写入会话操作目标，不调用面板导航或 `ensureMainSession`，详见 [CNV §3](CNV.md#3-服务接口)。

## 4. 数据

画布关联数据由 CNV 的 `canvases` 管理。面板显示的当前画布、右栏展开宽度、全屏等视图偏好由 harness layout store 或 hua.db `canvas_view_state` 保存。临时 hover、选中与拖拽态仅在 Renderer 内存中。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `canvas/active-changed`（Client 内部） | 当前主面板画布改变 | canvasId 或 null | UI-CANVAS、右栏会话绑定 |

不新增模型可见 Session 事件。

## 6. 给模型的工具

无。所有布局动作只影响当前窗口显示。Agent 通过 CNV 与 Session API 操作内容。

## 7. 给人的 UI

- 左侧 harness sidebar 保留导航入口。
- 中央 main keyed slot 显示首页或画布。
- 画布 main 内右侧调用公开的 `conversation.content` factory，在 SessionProvider 中绑定主会话。未绑定时显式提供 Provider 的 empty 分支。当前 factory 的无会话输入框禁用，M1 需增加公开的草稿提交入口，输入只保存在本地，提交时才绑定并创建主会话，再交给原有消息入口。失败保留草稿与已绑定的会话供重试。
- 对话可收起、拖动宽度、停靠为浮动面板与全屏，画布支持全屏。折叠按钮和全屏退出入口支持键盘操作。
- 加载中显示单一 spinner；画布列表空时提供新建入口；失败显示 Retry 并保留当前画布。
- 文案使用 Hua locale 字典的 zh/en，英文 sentence case。

此布局已由 B0 在 Issue #1 定案。复用 slot 或公开入口，避免复制 ui-conversation 私有组件。若现有入口无法复用，在 ui-conversation 或 ui-layout 增加最小公共渲染入口，并补对应测试。基线 ui-sidebar-right 承载文件、终端、浏览器等工具标签页，画布 main 激活时这些标签页保持隐藏，用户切回对话视图后使用。M2 再评估画布中显示工具标签页。

## 8. 失败与恢复

找不到已注册 main panel 时不切换布局。画布读取或 Session 恢复失败时保留上一个可见面板，并给出本地化错误与重试。Host 连接重置后重读画布与会话基线。

## 9. 性能预算

- 打开 1000 节点画布整体 < 1s。
- 主面板切换不重挂全局 layout、sidebar 和 conversation 插件。
- 画布导航期间不触发无关 Session 历史读取。

## 10. 测试计划

- 插件 slot 注册、画布/home/conversation 导航及插件卸载 disposer。
- keyed panel 不存在、Remote 失败、Host 重连与 Session 恢复失败。
- 打开无主会话的画布不创建 Session，首次消息与并发重试只绑定一个主会话。
- 画布切换恢复对应主会话，插件卸载清理 SessionProvider 与订阅。
- Playwright 覆盖新建画布、首条消息、画布间切换、收起右栏、返回对话。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| main 面板与导航 | 1 人日 | S1 |
| 画布与会话右栏组合 | 1 人日 | CNV-1、harness UI |
| 视图偏好与端到端验证 | 1 人日 | F2、E2E 环境 |

## 12. 待验证项

- 验证主会话懒创建与首次消息失败重试，确认 SessionProvider 随画布正确切换。
- F2 已合入。基线组件组合测试已验证公开 factory、局部 SessionProvider、未绑定分支与返回全局会话。在 Hua Client 中继续验证首条消息、并排布局、焦点与快捷键、收起/宽度/全屏，以及明暗主题。
