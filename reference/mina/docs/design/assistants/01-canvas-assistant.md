# 01 — 画布助手：随选中对象工作

> 与 Mina 使用助手是两套独立的 Agent（见 README §4）：这里只改画布自己的入口和链，不为帮助助手留任何接口。
>
> 哲学落地：改什么、怎么改由模型判断。程序只判断两类事实，一是这一项提案出来之后有没有被别人改过（§4），二是这条链接受不接受当前对象（§5）；不评判修改内容本身。用户本轮的全部文字、附件和被引用的节点都完整进入上下文。

## 1. 作用对象

右侧聊天栏只有一个，它此刻对谁工作，由一个纯函数从画布状态推出：

```ts
// apps/web/src/features/workflow-canvas/assistant/target.ts
export type CanvasAssistantTarget =
  | { kind: 'canvas' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'selection'; nodeIds: readonly string[] }  // ≥2 个
  | { kind: 'draft' }                                   // 底部「新建节点」输入框里的草稿

export const resolveAssistantTarget = (input: {
  pinned: CanvasAssistantTarget | undefined
  selectedNodeIds: readonly string[]
  nodeExists(id: string): boolean
}): CanvasAssistantTarget
```

规则：

| 状态 | 对象 |
| --- | --- |
| 已固定，且对象仍存在 | 固定的对象 |
| 已固定，但节点已被删除 | 解除固定，回到下一行规则；面板顶部一行提示「节点已删除」 |
| 选中 1 个节点 | `node` |
| 选中 ≥2 个 | `selection` |
| 未选中 | `canvas` |

`draft` 不从选中状态推出：不选节点时底部输入框就是新建草稿，若那时默认进 `draft`，画布级对话就没有入口了。所以只有在草稿输入框里点「AI 优化」时，才把 `draft` 设为固定对象。

选中状态唯一的来源是 `canvas-ui-store.selectedNodeIds`，助手不另存一份。只认**已提交的选中**：框选或拖动过程中不切换，指针抬起后才切。

## 2. 面板形态

- 打开方式不变：右上角聊天按钮，右侧可拖动栏（默认 30%，范围 30–45%，画布最小 55%）。选中节点**不会**自动打开面板。
- 节点表单里的「AI 优化」按钮改为：打开右侧面板并固定到这个节点（草稿则固定到 `draft`）。画布上的大浮层 `NodeFormAssistantPopover` 删除。对话框等有边界的容器（`surface.openAssistant`）保持嵌入，嵌入的面板固定对象、不随选中切换。
- 顶部是一条面包屑：`画布 / 节点标题`，节点类型图标，右侧一个固定（图钉）按钮。多选时显示 `已选 3 个节点`，展开是节点列表，点某一项就固定到那个节点。
- 上下文条随对象换：节点对象沿用现在的 `NodeFormContextBar`（模型、参数、媒体数量、分镜绑定）；画布对象不显示上下文条；多选对象显示所选节点的 chip，可逐个移除。
- 链选择器只列出接受当前对象的链（见 §5）。节点对象只有一条链，所以不显示选择器。

## 3. 线程：每个对象各自一条线，切换只是换显示

沿用已有的线程范围，不新增线程类型：

| 对象 | 线程范围 | 现状 |
| --- | --- | --- |
| `canvas` | `{ workflowId }` | 已有，多线程 + 历史 |
| `node` | `{ workflowId, nodeId, purpose: 'node_form' }` | 已有，多线程 + 历史 |
| `draft` | `{ workflowId, purpose: 'node_form' }`（无 nodeId） | 已有 |
| `selection` | 画布线程；消息带被选节点的 `canvas_nodes` 部件 | 新：消息级引用，不建线程 |

切换对象时：

- 面板换成该对象的 `useAgentChatThread(scope)`。不同 scope 的查询缓存各自保留，切回来是即时的。
- **已发出的请求不跟着走。** run 属于它所在的线程，线程又属于发送时的对象，后面点了别的节点也改不了它的目标；这一点服务端已经保证。面包屑上给仍在运行的对象一个小圆点，切回去还能看到流式输出。
- **草稿按线程分开。** 文字草稿和附件（`useChatDraftAttachments` 已按 threadId 分）按线程保存，切走再切回不丢。
- 节点被删除时，它的线程保留在服务端。撤销删除后节点 id 不变，再选中它就回到原来的线程。

## 4. 关键改动：节点表单助手从表单组件里拿出来

现在的阻碍是：`assistant.snapshot()` / `assistant.applyChanges()` 由 `MediaTaskFormProvider` 提供，只在这个节点的表单挂载时存在；右侧面板与 `CanvasHost` 是兄弟节点，拿不到这个 context。

但表单本身不是真值：表单 200ms 防抖后经 `setNodeTaskConfig` / `applyNodeFormPatch` 写入 Yjs，真值在 canvas store / Yjs 里。所以把「快照」和「应用」改成以 store 为准的适配器，表单退回成一个视图：

```ts
// apps/web/src/features/workflow-canvas/assistant/node-form-adapter.ts
export interface NodeFormAdapter {
  snapshot(): NodeFormSnapshot                          // 从 canvas store 节点数据生成
  apply(changes: readonly NodeFormChange[]): NodeFormApplyResult
}
export type NodeFormApplyResult = { applied: NodeFormChange[]; stale: NodeFormChange[] }

export const nodeFormAdapter = (workflowId: string, nodeId: string): NodeFormAdapter
export const draftFormAdapter = (workflowId: string): NodeFormAdapter  // 读写 canvas-ui-store.composerDraft
```

三处配套：

1. **先冲刷表单防抖。** 用户刚打完字就发送或接受提案时，最后 200ms 的输入还没进 store。`MediaTaskFormProvider` 挂载时向一个很小的注册表登记 `flush(nodeId)`（立即执行待提交的 `commitTask`），适配器在 `snapshot()` / `apply()` 之前调用；表单没挂载就没有待提交内容，直接跳过。
2. **判定和写入放进同一个事务。** 新增 `workflowYjsCommands.applyNodeFormProposal(context, nodeId, changes)`：在同一次同步调用里读 Yjs 当前节点，用现有的 `nodeFormChangeState` 逐项判定，只对 `pending` 的项调用 `applyNodeFormChanges`，然后照现有 `applyNodeFormPatch` 的写法写入；`stale` 的项原样退回。分镜绑定视频节点不单改提示词的规则（现在写在表单的 `applyChanges` 里）也挪进这个命令。撤销边界沿用 `withYDoc` 的 `stopCapturing()`，一次接受仍然是一步撤销。
3. **已应用的高亮改用 store 事件。** 表单里的 `revision.show(changes)` 改成 `canvasUiStore.flashFormRevision(nodeId, fields)`，表单挂载时订阅；表单没挂载就没人显示高亮，面板里的提案卡本身会显示「已应用」。

`node-form-assistant.ts` 里的纯函数（`createNodeFormSnapshot`、`nodeFormChangeState`、`applyNodeFormChanges`）不变，只是换了调用方。`NodeFormProposalProvider` 的值改由适配器提供，`NodeFormProposalCard` / `BoundShotProposalCard` 不用改。

## 5. 服务端：链声明自己接受什么对象

`ChainDefinition` 增加一个字段：

```ts
accepts: readonly ('canvas' | 'node_form')[]
```

- `production.node_form_revise` → `['node_form']`；`conversation.general` 和写作、资产、制片等画布链 → `['canvas']`。
- `ChatService` 发消息时核对：`node_form` 线程只接受 `accepts` 含 `node_form` 的链，且消息必须带 `formTarget`；画布线程反之。这是协议一致性检查，不是替模型做判断。
- 前端链选择器用同一个字段过滤，不再在组件里手写 `chainKey: 'production.node_form_revise'`。

节点上下文的信任边界不变（见 README §4）：浏览器快照提供提示词、模型、参数和媒体槽顺序；`NodeFormContextResolver` 在服务端重新解析媒体、当前输出和分镜绑定，并核对线程的 workflowId/nodeId 与快照一致。

**多选**不新增链：发送时把选中的节点 id 作为 `canvas_nodes` 部件放进用户消息（实施时没有复用 `ref` 片段，见 03 §E），服务端由画布侧的引用展开器把这些节点的类型、标题、提示词、参数、媒体输入和当前输出**完整展开**进用户消息，不截断、不摘要。展开结果在发送时冻结，以后重放这条消息看到的仍是当时的节点。首期多选只用来提问和规划，不批量改；画布级的图结构修改照旧走现有的计划插入（plan insertion）。

## 6. 各类节点能做什么

前端维护一张按节点类型的注册表，与 `composerRegistry` 并列：

```ts
// assistant/target-profiles.ts
interface NodeAssistantProfile {
  threadPurpose: 'node_form' | undefined  // undefined = 不开节点线程，按多选的方式引用进画布线程
  attachments: ChatAttachmentPolicy
  contextBar?: ComponentType<{ target: NodeTarget }>
  adapter?(workflowId: string, nodeId: string): NodeFormAdapter
}
```

| 节点类型 | 首期 | 之后 |
| --- | --- | --- |
| `image_generation`、`video_generation` | 节点线程 + 修订提案（现有能力） | — |
| `text`、`document_ref`、`local_upload` | 不开节点线程；面包屑仍显示这个节点，消息带它的 `ref`，在画布线程里提问 | `text` 加文本修订提案 |
| `flow_group`、`node_group` | 当作多选：引用组内节点 | — |

## 7. 动作与风险

- **AI 只产出提案。** 接受才写回节点，写回不等于运行。
- 提案卡加一个「接受并生成」按钮：先接受，再走节点现有的运行入口（`onRun`），运行时已有的检查（权限、额度、真人素材审核）照旧。这是用户的操作，不是 AI 的操作。
- 删除节点、改连线、批量编辑：首期画布助手不提供。
- **只读成员（viewer）**：现在只读成员看不到「AI 优化」。统一之后，选中节点时只读成员看到的面包屑仍是节点，但只能提问（按 §6 的引用方式进画布线程），不开节点修订线程，提案卡的接受按钮也不渲染。服务端照旧以 `AccessAuthorizer` 为准。

## 8. 系列工作台里的画布

系列工作台的阶段面板关掉了画布自己的入口（`launchers={false}`），因为两个入口打开的是同一个线程，看起来会像两个对话。这次不改：阶段面板仍是阶段链的对话。阶段里的画布选中节点时，节点修订从节点表单的「AI 优化」打开，面板固定到该节点，嵌在阶段面板的位置。

## 9. 文件地图

| 位置 | 改动 |
| --- | --- |
| `workflow-canvas/assistant/`（新） | `target.ts`、`target-profiles.ts`、`node-form-adapter.ts`、`form-flush-registry.ts`、`CanvasAssistantPanel.tsx`、`AssistantTargetHeader.tsx` |
| `components/WorkflowCanvasPage.tsx` | 右栏改渲染 `CanvasAssistantPanel` |
| `composer/media-task-form.tsx` | 删除 `assistant` 字段；登记 flush；订阅修订高亮 |
| `composer/NodeFormAssistantPopover.tsx` | 改成「打开并固定」按钮；浮层删除 |
| `composer/NodeFormAssistantPanel.tsx` | 拆成节点对象的上下文条与输入框，供 `CanvasAssistantPanel` 使用 |
| `sync/yjs/workflow-yjs-commands.ts` | 新增 `applyNodeFormProposal` |
| `agent-chat/domain/chat-surface.ts` | `nodeSurface` 由 profile 生成 |
| `agent-chat/store/agent-chat-ui-store.ts` | 增加 `pinnedTarget`、`openAssistant({ pin })` |
| `packages/contracts/.../agent/chain` | `ChainDefinition.accepts` |
| `apps/api/src/modules/chat/chat.service.ts` | 发消息时核对线程用途与链的 `accepts` |
| 画布引用展开（新，`app/` 层接线） | 把 `canvas/node` 的 `ref` 展开成节点事实，经 chat 的上下文端口注入，chat 不 import 画布 |
