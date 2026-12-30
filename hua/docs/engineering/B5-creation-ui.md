# B5 · 创作界面（Client）

## 1. 定位与能力要求

**定位**：人与 Hua 交互的全部界面，包括布局、画布、节点、媒体、资产、文档、任务、设置，以及对话中的工具卡片。B5 不持有业务状态：数据来自 Host（Remote API + Y.Doc 镜像），操作也都回到 Host 的服务。

**能力要求**：React、React Flow（`@xyflow/react`）、Yjs 客户端、复杂交互（拖拽、框选、快捷键、撤销）、富文本或文档编辑器、媒体播放、性能优化、i18n；熟悉 harness Client 的 slot 机制。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| 画布为主的布局（主区域画布，对话在侧栏，可以调整和停靠） | 对话本身的渲染（复用 harness `ui-chat` / `ui-conversation`） |
| 画布：React Flow 外壳、节点体系、连线与槽位、分组、选择、快捷键、撤销、自动布局入口 | 画布数据与执行逻辑（B4） |
| 节点 UI：生图、生视频、文本、上传、分组、文档引用；参数面板（按 ModelSpec 的参数描述动态生成） | 模型参数的定义（B3） |
| 媒体查看器、版本画廊、接续尾帧预览、视频播放 | 媒体处理（B2） |
| 资产板、文档编辑器（剧本、分镜、文本，含版本对比） | 资产与文档的领域逻辑（B7） |
| 任务队列、运行态展示、存储空间页 | |
| 设置：模型与连接（BYOK）、用量；账号与订阅页（M4） | |
| 首页与项目列表 | |
| 对话中的工具卡片（按 B6 定义的 `presentationMeta` 渲染）；审批卡片 | 工具的定义与 metadata（B6） |
| 人与 Agent 之间的交互入口：卡片定位到节点、把节点「@」给 Agent、Agent 修改的高亮 | |
| 文字创作 UI（M3） | 文字创作引擎（B7） |

## 3. 交付的包（全部是 harness Client 插件）

| 包 | 内容 | 里程碑 |
|---|---|---|
| `@hua/ui-layout` | 画布为主的布局（替换或扩展 harness 的 `ui-layout`） | M1 |
| `@hua/ui-kit` | Hua 的共享组件（媒体缩略图、模型选择器、参数表单生成器、空状态与错误状态）；基于 harness `ui-primitives` 和主题 | M1 |
| `@hua/ui-canvas` | 画布外壳 + Yjs 镜像 + 节点注册表 | M1 |
| `@hua/ui-canvas-nodes` | 内置节点的 UI | M1 / M2 |
| `@hua/ui-media` | 媒体查看器、画廊、播放器 | M1 / M2 |
| `@hua/ui-home` | 首页、项目与画布列表 | M1 |
| `@hua/ui-cards` | 对话中的工具卡片 | M1 / M2 |
| `@hua/ui-tasks` | 任务队列、存储空间 | M2 |
| `@hua/ui-settings-models` | 模型与连接设置、用量页 | M2 |
| `@hua/ui-assets` | 资产板 | M2 |
| `@hua/ui-documents` | 文档编辑器 | M2 |
| `@hua/ui-playbooks` | 文字创作 | M3 |
| `@hua/ui-account` | 账号、订阅、额度 | M4 |

## 4. 架构

```text
harness Client（React + slots + ctx.remote + session 事件流）
 ├─ root slot ── @hua/ui-layout
 │     ├─ main：@hua/ui-canvas │ ui-home │ ui-assets │ ui-documents │ ui-playbooks（通过 ctx.layout.selectPanel 切换）
 │     ├─ 对话侧栏：harness ui-conversation（与当前画布绑定的 Session）
 │     └─ sidebar.footer.status：任务入口（进行中的任务数、进度）
 ├─ tool.call.toolview（keyed slot）── @hua/ui-cards：每个 Hua 工具一个卡片
 └─ 设置页 ── ui-settings-models、ui-account

数据流：
  查询与命令：ctx.remote.<namespace>.<method>()   ←→ Host 上各服务的 Remote Controller
  订阅：领域事件流（hua/task/updated、hua/canvas/run-state …）
  画布：Y.Doc 镜像 ←(y-protocols)→ Host CanvasRoom
  媒体：<img>/<video src={mediaStore.urlFor(id)}>（Host HTTP 路由）
```

## 5. 关键设计

### 5.1 布局与「画布 ↔ 会话」的绑定

- M1 一张画布绑定一个主会话，`canvases.session_id` 可为空。打开画布只恢复已有会话，首次发送消息时才创建。M2 新增关联表支持多个会话及切换。
- 侧栏可以收起、调整宽度、停靠为浮动面板；画布可以切换为全屏。
- 使用 `ctx.slots.inject('main', …)` 注册 keyed main，在 Hua main 内并排组合画布与公开的 Conversation 渲染入口，通过 SessionProvider 绑定主会话。公共入口不足时可最小扩展 ui-conversation/ui-layout 并补测试。画布视图下隐藏文件、终端等会话工具标签页，切回对话视图使用，M2 再评估。

### 5.2 节点注册表

```ts
interface NodeUiDefinition {
  type: string                                  // 与 B4 的节点类型一致
  render: React.ComponentType<NodeProps>        // 画布上的节点
  inspector?: React.ComponentType<InspectorProps>  // 选中后的详细面板
  defaultSize: { w: number; h: number }
  handles(node): HandleSpec[]                   // 输入与输出槽位
}
```

- 内置节点通过 slot 注册；B7 将来可以注册新的节点类型（例如分镜镜头节点），不需要修改 `ui-canvas`。
- 参数面板**由 ModelSpec 的参数描述自动生成**（mina 的 `model-catalog.schemas` 中已有 select、number、slider、boolean、text 与 basic、advanced 分组），新增模型不需要写 UI。

### 5.3 状态管理

- **画布**：Host 同步下发的 Y.Doc 镜像是唯一读取来源；React Flow 的 nodes 与 edges 从镜像派生（按节点粒度订阅，避免整图重渲染）；用户操作经 Remote canvas 服务提交，由 Host 校验并以 `person` origin 写入权威 Y.Doc，再同步回镜像。
- **其他数据**：TanStack Query 5，以 `ctx.remote` 作为 queryFn，领域事件触发失效（与 mina 现有代码一致）。
- **运行态**：订阅 `hua/canvas/run-state` 事件，不轮询。

### 5.4 人与 Agent 的交互设计

| 交互 | 实现 |
|---|---|
| Agent 新增或修改的节点 | 节点角标显示 Agent 标记，最近一次修改短暂高亮；悬停时显示「由哪次对话修改」 |
| 卡片 → 画布 | 对话卡片上的「定位」按钮 → 切换到对应画布并聚焦节点 |
| 画布 → 对话 | 节点右键「交给 Agent」→ 在输入框中插入节点引用（复用 harness `ui-reference` / `ui-input-trigger`） |
| 撤销 Agent 的修改 | 卡片上的「撤销」按钮 → `canvas.undo(scope = 该次工具调用)` |
| 花钱前的审批 | 审批卡片显示：做什么、用哪个模型、预计多少钱；可以选择「这次同意」或「本会话内同意」 |
| 任务进度 | 节点上显示进度；侧栏任务入口汇总；完成时右下角短提示，窗口不在前台时发系统通知 |

### 5.5 性能

- 节点组件 `memo`，按节点 id 订阅 Y.Map；拖动预览只更新临时 UI，结束时提交一批 move ops，由 Host 更新 `nodeFrames`；
- 画布上只加载缩略图（`urlFor(id, 'thumb')`），点开查看器时才加载原图或视频；
- 画廊与长列表使用虚拟滚动（harness `ui-react` 已提供 TanStack Virtual）；
- 预算：1000 个节点时平移和缩放保持 50fps 以上；打开画布 < 1s。

### 5.6 文档编辑器（M2）

- 剧本与分镜是长文本，带结构（场次、镜头），需要支持版本对比和「上游已更新」提示。编辑器使用 **Plate**（已定，随 mina 的 `packages/editor` 一起移植）。
- 保存走 B7 的 `documents.save(expectedVersion)`，冲突时提示。

### 5.7 规范

- 文案全部走 i18n 字典（zh、en），不硬编码；英文使用 sentence case；
- 每个视图都要处理空状态、加载中、出错三种状态；
- 设计语言跟随 harness 的主题：Tailwind 主题变量映射到 `--dsw-alias-*`；优先复用 `ui-primitives`，Hua 自己的组件集中放在 `ui-kit` 中。

## 6. 对外接口

| 依赖（全部通过 Remote API 或事件） | 来自 |
|---|---|
| 画布同步通道、`canvas` 与 `flows` 的 Remote API、运行态事件 | B4 |
| 模型列表与参数描述、连接管理、任务列表与事件、用量 | B3 |
| 媒体 URL、项目列表、存储空间统计 | B2 |
| 资产、文档、文字创作的 Remote API | B7 |
| 工具 `presentationMeta` 的格式、审批请求的格式 | B6 |
| 账号与权益 | B8（桌面端插件） |

| 提供 | 消费方 |
|---|---|
| 节点 UI 注册表 | B7（新节点类型） |
| 卡片注册方式 | B6（每新增一个工具，就约定好它的卡片） |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `apps/web/src/features/workflow-canvas` + `canvas` | 41,220 | 节点组件、表单、媒体画廊、React Flow 封装：**移植 UI 组件**；数据层（TanStack Query + REST）改为 `ctx.remote`；Yjs 写入函数移到 Host（B4） |
| `apps/web/src/features/assets`、`story-assets` | 4,912 | 资产板：移植 |
| `apps/web/src/features/screenwriting`、`series-studio` | 25,190 | 文字创作 UI：M3 移植 |
| `apps/web/src/features/free-chat`、`chat-core` | 6,633 | 大部分被 harness 的对话界面替代；保留特色组件（例如知识库选择） |
| `packages/ui`、`packages/editor`、`packages/i18n` | — | 共享组件、编辑器、文案：按需移植 |
| `docs/ui-design.md`、`design/canvas-interaction-stability.md`、`workflow-canvas-performance-collaboration-refactor-guidance.md`、`agent-plaza/05-frontend.md` | — | 设计依据 |

**样式**（已定，ADR-0008）：Hua 包内使用 Tailwind 4，主题变量映射到 harness 的 `--dsw-alias-*` token，并开启包级样式隔离，因此 mina 的 UI 组件可以基本原样移植。Tailwind 接入 harness client 构建链的方式在 M0 末验证（[08 C6](../08-tech-stack.md)）。

## 8. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0 | S1（与 B4 一起）：main 面板 + 侧栏会话、React Flow + Yjs 镜像、性能测试；样式方案 |
| M1 | 布局、画布外壳、生图节点、文本节点、上传节点、媒体查看器（图片）、首页、生图与节点变更卡片 |
| M2 | 生视频节点、分组、槽位与连线、运行态、版本选择、接续预览、资产板、文档编辑器、任务队列、设置页、审批卡片 |
| M3 | 文字创作 UI、链路进度卡片、成片预览 |
| M4 | 账号、订阅、额度页面 |

## 9. 验收标准

- 「画一只猫」和「三镜头短片」演示脚本中所有界面操作都可以完成，并且有 Playwright 自动化覆盖；
- 1000 个节点时平移和缩放 ≥ 50fps；打开画布 < 1s；
- 所有视图都有空状态、加载中、出错三种状态；没有硬编码文案；
- 人在界面上做的每一个操作，Agent 都能通过工具做到（反过来也成立），并且结果一致。

## 10. 风险

| 风险 | 应对 |
|---|---|
| harness 外壳以会话为中心，布局改造量不确定 | S1 先验证；必要时替换 `ui-layout` |
| mina 画布 UI 体量大（4.1 万行），数据层耦合深 | 先移植组件，再替换数据层；按节点类型逐个迁移 |
| Tailwind 与 harness 样式并存导致视觉不一致 | token 映射 + 包级样式隔离（ADR-0008）；设计评审时检查明暗两种主题 |
