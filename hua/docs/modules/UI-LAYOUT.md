# 模块规格：UI-LAYOUT 画布为主的应用布局

- 负责人：E3-codex
- 评审人：B0、E1（Client 构建与 profile）
- 状态：草稿
- 里程碑：M1
- 相关：ADR-0008、[B5 创作界面](../engineering/B5-creation-ui.md)、[S1](../spikes/S1-canvas-client.md)

## 1. 职责与边界

UI-LAYOUT 提供画布为主的 Hua Client 页面组合。main 显示当前画布或首页，右侧显示与当前画布关联的 harness Conversation，左侧沿用 harness 导航。UI-LAYOUT 不保存画布业务数据，不替代 harness root frame 或会话管理。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/ui-layout` | Client 插件，导航与画布/会话组合 | `ctx.layout`、`ctx.slots`、`ctx.remote`、`ctx.uiWorkspace` |

插件注册 keyed `main` 面板，通过 `ctx.layout.selectPanel()` 选择画布或首页。对话面板沿用 harness `ui-conversation`，会话切换调用 `ctx.uiWorkspace.openSession()`。

## 3. 服务接口

UI-LAYOUT 不新增 Host Service Definition。Client 导航使用 harness 的 `ctx.layout.selectPanel(panelId)`，数据读取使用 B4 的 canvas Remote 与 harness workspace/session API。

| 操作 | 行为 |
|---|---|
| `openCanvas(canvasId)` | 加载画布元信息，选择对应 keyed main panel，恢复其关联 Session |
| `openHome()` | 选择首页 main panel |
| `openConversation()` | `ctx.layout.selectPanel(null)` |
| `selectSession(canvasId, sessionId)` | 校验 Session 属于可见 workspace 后调用 `ctx.uiWorkspace.openSession(sessionId)`，更新画布关联 |

画布与 Session 的关联最终由 CNV 的 `canvases.session_id` 或经过 B0 确认的多会话关联表维护。导航参数不放进 Session 历史。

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
- 右栏使用 harness 会话能力，并提供关联会话切换。渲染入口待组合原型验证。
- 对话可收起，右栏可拖动宽度与全屏，画布支持全屏。
- 加载中显示单一 spinner；画布列表空时提供新建入口；失败显示 Retry 并保留当前画布。
- 文案使用 Hua locale 字典的 zh/en，英文 sentence case。

基线的 ui-sidebar-right 在 activePanelId 非空时隐藏默认右栏。M1 评审建议由 Hua 的 main 内容组合画布与关联会话，沿用 harness 的 Session API。Conversation 组件可用入口及键盘导航由 F2 后的组合原型验证。

## 8. 失败与恢复

找不到已注册 main panel 时不切换布局。画布读取或 Session 恢复失败时保留上一个可见面板，并给出本地化错误与重试。Host 连接重置后重读画布与会话基线。

## 9. 性能预算

- 打开 1000 节点画布整体 < 1s。
- 主面板切换不重挂全局 layout、sidebar 和 conversation 插件。
- 画布导航期间不触发无关 Session 历史读取。

## 10. 测试计划

- 插件 slot 注册、画布/home/conversation 导航及插件卸载 disposer。
- keyed panel 不存在、Remote 失败、Host 重连与 Session 恢复失败。
- 画布切换保留当前 Session 状态，关联 Session 切换不清空画布镜像。
- Playwright 覆盖新建画布、打开画布、切换会话、收起右栏、返回对话。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| main 面板与导航 | 1 人日 | S1 |
| 画布与会话右栏组合 | 1 人日 | CNV-1、harness UI |
| 视图偏好与端到端验证 | 1 人日 | F2、E2E 环境 |

## 12. 未决问题

- 一张画布多个 Session 的归属数据模型以及默认 Session 创建规则，由 B0 与 harness Session owner 评审。
- `ui-conversation` 的当前右栏组合是否可在不复制其私有组件的情况下按画布场景复用，可先在基线验证，实际 Hua Client 包接线依赖 F2。
