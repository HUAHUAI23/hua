# 模块规格：UI-CANVAS-2 生图、文本与上传节点

- 负责人：E3-codex
- 评审人：B0、E1（媒体接口）、E2（ModelSpec 与任务）
- 状态：草稿
- 里程碑：M1
- 相关：ADR-0008、[B4 画布引擎](../engineering/B4-canvas-engine.md)、[B5 创作界面](../engineering/B5-creation-ui.md)、CNV、UI-CANVAS-1、TSK-1、MED-1

## 1. 职责与边界

提供 M1 的生图、文本、上传节点 UI 和 ModelSpec 参数面板。字段编辑、媒体导入、运行与版本选择入口调用 Host 服务。UI 不组装 GenerationTaskDraft，不自行写任务状态或媒体文件。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/ui-canvas-nodes` | Client 节点组件与 inspector | canvas NodeUiDefinition 注册表 |
| `@hua/ui-kit` | ModelSpec 参数表单与媒体缩略图组件 | 插件 slots |
| `@hua/ui-media` | 图片查看器与 M1 版本画廊基础能力 | Host media URL、canvas Remote |

## 3. 服务接口

```ts
interface CanvasNodeActions {
  apply(canvasId: CanvasId, ops: CanvasOp[]): Promise<RemoteResult<ApplyResult>>
  runNode(canvasId: CanvasId, nodeId: NodeId): Promise<RemoteResult<FlowRun>>
  importLocalFile(canvasId: CanvasId, nodeId: NodeId, file: File): Promise<RemoteResult<MediaObjectRef>>
}
```

`runNode` 由 M2 `ctx.flows` 提供，M1 生图节点先呈现任务关联入口和 `ctx.genTasks` 可用的运行动作。实际生成必须采用现有 `genTasks.create(origin = canvas_node)` 路径，并由任务完成消费者通过 CNV 写回版本。

Host Remote Controller 根据认证连接为 apply 和 runNode 设置 person origin。生图节点读取 ModelSpec 的参数 schema 动态生成 basic/advanced 表单。文本节点与提示词按 UI-CANVAS-1 `4 保存本地草稿并防抖提交带 baseSeq 的区间替换，由 Host 原位修改 `Y.Text`。聚焦时合并不重叠的 Agent 修改，重叠时保留草稿并暂停自动提交。上传节点通过 MED 导入文件并只把 media object ID 写入画布。

## 4. 数据

节点身份、类型、提示词、参数、媒体槽位与版本引用持久化于 Y.Doc。媒体二进制由 MED 写入内容寻址文件与关系表。任务运行状态在 SQLite。节点本地弹层、展开项和焦点状态不持久化。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/task/updated` | GenTask 状态变化 | taskId、origin、状态摘要 | 节点运行指示 |
| `hua/canvas/run-state` | 节点运行态投影变化 | canvasId、nodeId、状态与错误摘要 | 节点与任务入口 |
| `hua/canvas/changed` | 版本写回或用户选中版本 | canvasId、nodeId、origin、kind | 版本画廊与高亮 |

## 6. 给模型的工具

不注册 Agent 工具。`canvas_add_nodes`、`canvas_update_node` 与 `generate_image` 由 E4 提供，共用相同 Host 服务。

## 7. 给人的 UI

- 生图节点显示提示词、模型、关键参数、运行状态、最近成功缩略图和版本数。
- 节点选中后 inspector 显示完整 ModelSpec 参数表单。
- 文本节点显示可编辑正文。
- 上传节点显示选择文件入口、导入进度、缩略图与可移除操作。
- 图片媒体通过 `mediaStore.urlFor(id, 'thumb')` 显示，点击打开媒体查看器。画布上已完成的生成节点与 mina 一致：点击画面选中节点；视频节点由中央播放键打开查看器，图片节点由节点工具条的全屏查看打开。
- 空输入、导入进度、失败原因和可重试动作均可见，文案走 i18n。

## 8. 失败与恢复

字段校验失败保留草稿并标出错误；文本冲突时保留草稿及当前 Host 内容，按 UI-CANVAS-1 §4 重新编辑。媒体导入失败保留节点并显示可重试状态，不遗留无主媒体引用。任务失败保留最近成功版本，并展示新任务错误。Host 重启后 UI 从持久化画布与任务状态重新投影。

## 9. 性能预算

- 1000 节点时节点渲染按 nodeId 订阅，单字段修改不触发全画布重绘。
- 画布内仅请求缩略图。
- 文件导入以流式方式交给 Host，Renderer 不生成 base64 副本。

## 10. 测试计划

- ModelSpec select/number/slider/boolean/text 和 basic/advanced 分组渲染。
- Y.Text 提示词与正文修改，经 Remote 写回后同步到镜像。
- 媒体导入成功、格式拒绝、存储失败及取消清理。
- 任务失败时最近成功输出仍可见。
- 不同节点更新的渲染订阅隔离与大画布性能基准。
- Playwright 覆盖生图配置、文本编辑、上传、错误重试和版本定位。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| 生图节点与参数 inspector | 2 人日 | CNV、GEN-1、TSK-1 |
| 文本与上传节点 | 1 人日 | CNV、MED-1 |
| 媒体查看、空/错/加载状态与 E2E | 1 人日 | UI-CANVAS-1 |

## 12. 未决问题

- 验证提示词与正文共用区间编辑逻辑，覆盖 IME、Agent 并发编辑、冲突后重新编辑与撤销合并。
- M1 图片节点是否在 UI-CANVAS-2 直接内嵌查看器或复用 `@hua/ui-media` overlay，由界面原型确定。
