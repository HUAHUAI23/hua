# 模块规格：TOOL-CNV 画布 Agent 工具

- 负责人：E4-codex
- 评审人：E3-codex；方向批准：B0-claude
- 状态：评审中
- 里程碑：M1
- 相关：`hua/docs/engineering/B6-agent-integration.md` §5.1–5.2；`hua/docs/engineering/B4-canvas-engine.md` §5.3–5.4；Issue #35

## 1. 职责与依赖

`@hua/tool-canvas` 将画布读取与有限的草稿变更暴露给 Agent。每个工具以 `defineHuaTool` 声明模型 schema、side effect、输出和 presentationMeta，只调用 `ctx.canvas`。工具不生成 Node ID、不复制画布校验或布局逻辑，也不直接访问 Y.Doc、SQLite、Yjs 或界面状态。

工具按单个动作拆分（规则见 [AGT-TOOLS](AGT-TOOLS.md)，#802）：`canvas_read`、`canvas_add_nodes`、`canvas_update_node`、`canvas_move_nodes`、`canvas_remove_nodes`、`canvas_connect`、`canvas_disconnect`、`canvas_group`、`canvas_ungroup`、`canvas_select_output`。文件与画布互通的 `canvas_import_media`、`canvas_export_media` 由 `@hua/tool-media` 提供，约定见其 README。用户操作与工具的完整对照表、不开放的操作及理由写在 `hua/packages/agent/tool-canvas/README.md`。

实现依赖 CNV-2 的 `read`、`apply`、`Origin`、原子校验和变化 fingerprint。Node、NodePatch、Edge、CanvasError 的权威类型来自 B0 contracts 与 `@hua/canvas`，本规格不另建平行 schema。

## 2. 作用域与执行来源

工具只在当前 Agent 的工具注册表作用域可见，preset 可通过作用域限制隐藏工具。执行必须有 `exec.agent`，并从它取得当前 Session。服务通过当前 Session 的 `canvases.session_id` 解析其主会话画布。Session 没有主会话画布时返回 `HUA_CANVAS_NOT_BOUND`，不自动创建或切换画布。

写操作构造 `Origin`，其中 `author: 'agent'`、`sessionId` 来自执行 Agent。Harness `ToolExecutionInput.callId`（`exec.callId`）是模型发起的工具调用 ID。撤销分组使用 `exec.rootCallId ?? exec.callId`，使 PTC 等嵌套调用归入发起它们的顶层调用；工具结果仍记录原始 `exec.callId`。`ctx.canvas.apply` 是唯一写路径，其事务同时提供全批校验、Node ID 分配、布局、变化流和撤销单元。一次调用的所有 ops 原子成功或原子失败。

## 3. 工具元数据与结果

| 工具 | sideEffect | kind | requires | produces | 花费估价 |
|---|---|---|---|---|---|
| `canvas_read` | `read` | `instant` | `canvas` | — | 无 |
| `canvas_add_nodes` | `draft` | `instant` | `canvas` | `canvas-node`、`canvas-change` | 无 |
| `canvas_update_node` | `draft` | `instant` | `canvas`、`canvas-node` | `canvas-change` | 无 |
| `canvas_move_nodes`、`canvas_remove_nodes`、`canvas_connect`、`canvas_disconnect`、`canvas_ungroup`、`canvas_select_output` | `draft` | `instant` | `canvas`、`canvas-node` | `canvas-change` | 无 |
| `canvas_group` | `draft` | `instant` | `canvas`、`canvas-node` | `canvas-node`、`canvas-change` | 无 |

面向模型的描述不超过三句：做什么、何时用、产出什么。文案以工具定义为准，`contract-coverage.spec.ts` 检查句数。

工具结果分为成功与可恢复错误。成功正文包含简短摘要、稳定节点 ID、改变数量和后续可调用的 `canvas_read` 指引。错误正文包含稳定错误码、简短原因和可执行的修正建议。`presentationMeta` 保存完整且可版本化的 UI 结果数据，不并入模型正文。内部异常不得把存储路径、SQL 或原始堆栈交给模型。

## 4. `canvas_read`

**用途**：读取当前主会话画布的摘要，或读取指定节点详情。只有模型需要查看画布状态或事实注入提示检查详情时使用。该工具只读且不花费。

参数对应 `ctx.canvas.read(canvasId, query)`：

| 参数 | 类型 | 必需 | 说明 |
|---|---|---:|---|
| `nodeIds` | `NodeId[]` | 否 | 指定节点；省略时返回画布摘要 |
| `depth` | `'summary' \| 'full'` | 否 | 默认 `summary`；`full` 仅用于明确读取指定节点详情 |

`depth: 'full'` 必须提供 `nodeIds`，防止一次读取全部节点细节。

调用前从执行 Session 解析 `canvasId`。完整节点字段遵守 B0 Node schema；summary 返回标题、节点总数、按类型计数、节点 ID 与简短标题，不返回 prompt 全文。full 仅返回请求的节点和其服务定义允许读取的字段，分组的 `frame.position` 为界面显示的左上角。找不到节点时返回 `HUA_CANVAS_NODE_NOT_FOUND`，建议先重读摘要或检查 ID。CNV 服务的其他稳定 `HUA_CANVAS_*` 错误码原样传给模型，并附 CNV 提供的修正建议。

结果正文为受请求范围约束的 JSON 结构，模型可在后续调用中引用稳定 Node ID。`presentationMeta` 使用 `hua.canvas.read.v1`，保存 `canvasId`、读取范围、显示用节点摘要和可导航的 Node ID，不携带未请求的 Y.Doc 原始结构。

## 5. `canvas_add_nodes`

**用途**：一次新增一个或多个节点。节点内容明确后调用；连线用 `canvas_connect`。可创建的节点类型和字段由 `NodeInitSchema` 推导，契约新增类型或字段时工具参数随之更新。

参数为 `{ nodes: [{ ...NodeInit, frame? }], section? }`。`nodeType` 省略时为 `text`，`frame` 省略时由 Host 自动布局。生图、生视频节点选定模型后，按 `ctx.generation.models` 登记的规格校验模型与参数，错误信息列出可用模型或允许的参数。

工具将全部节点转换成同一个 `ctx.canvas.apply(canvasId, ops, origin)` 调用。任一节点无效时不产生部分画布修改。成功结果正文包含新节点的稳定 ID、节点类型与一行摘要。

节点属于剧本某一集时传 `section: { kind, scriptId, episode }`。工具在同一次 `apply` 中找到或创建该集分区并放入全部新节点，结果和 `presentationMeta` 返回 `sectionNodeId`。`kind` 为 `episode_assets` 或 `episode_shots`，`scriptId` 和 `episode` 原样取自 `playbook_handoff` 返回的 `episodeId`。画布只校验格式，不核对作品是否存在。

`presentationMeta` 使用 `hua.canvas.nodes-added.v1`，保存 `canvasId`、新增的 Node ID、类型、标题和服务返回的变化 seq，供 UI 卡片展示数量并定位画布。节点完整数据只在模型之后调用 `canvas_read` 时返回。

## 6. `canvas_update_node`

**用途**：修改一个既有节点的用户可编辑字段。用于用户明确要求调整标题、正文、提示词、模型、参数、输入素材、媒体或文档引用。位置与大小用 `canvas_move_nodes`，选用版本用 `canvas_select_output`。

参数为 `{ nodeId: NodeId, patch: NodePatch }`。patch 字段由 `NodePatchSchema` 推导，`selectedOutput` 除外。禁止修改节点身份字段、运行态、来源或系统计算字段。只有修改模型或参数时才按登记规格校验，已下线模型的节点仍可改标题和提示词。文本内容由 B4 通过 `Y.Text` 原位修改。工具不把遗漏字段填成默认值。

工具将该 patch 交给一次 `ctx.canvas.apply`。`mediaSlots` 改变已连线素材的用途时，同一事务内断开旧连线并建立新连线；保留已连线素材时可省略条目 `id`，工具沿用原条目。文本字段按字段整体替换，Host 在 Y.Text 中原位写入并将操作归入上述 Agent 调用撤销单元。模型不传 `seq` 或 `baseSeq`，不做工具层的冲突重试；Client 的文本区间提交继续使用 `replaceTextRange` 与 `baseSeq` 检测草稿冲突。UI 正在编辑同一字段时，收到重叠 Agent 修改后保留本地草稿并暂停自动提交。Node 不存在时返回 `HUA_CANVAS_NODE_NOT_FOUND`；字段不适用于该节点类型时返回 CNV 的稳定 `HUA_CANVAS_*` 校验码及修正建议。成功正文包含 Node ID、更新字段名和一句话摘要，不复制完整 prompt 或参数进正文。

`presentationMeta` 使用 `hua.canvas.node-updated.v1`，保存 `canvasId`、Node ID、变更字段列表、显示标题与变化 seq。UI 可以据此定位节点与展示改动字段，不从模型正文重新解析 patch。

`canvas_move_nodes` 移动分组时，按目标位置与显示位置之差，在同一次 `apply` 中平移全部后代。`moves` 中另行指定位置的后代按指定值放置。有成员时分组大小由成员决定，传 `size` 返回 `HUA_CANVAS_INVALID_ARGS`。空组可以调整大小。移出或删除最后一个成员保留空组。

`canvas_group` 传空 `nodeIds` 与 `position` 创建空组，传已有 `groupId` 与非空 `nodeIds` 将同级节点加入原组。

## 7. 错误与并发

| 情况 | 结果 |
|---|---|
| Session 无主会话画布 | `HUA_CANVAS_NOT_BOUND`，建议用户切换到绑定画布的主会话 |
| 参数不符合工具 schema | 工具流水线返回普通参数错误，不调用 `ctx.canvas` |
| 一批 op 有任一项不合法 | 原样保留 CNV 的 `HUA_CANVAS_*` 稳定错误码与修正建议，不产生部分写入 |
| 读取或写入期间 Agent 被取消 | 把 `exec.signal` 传给可取消的服务调用；若 B4 同步方法已提交则返回其确定结果 |
| 两个 Agent 或人与 Agent 同时编辑 | 使用 B4 的 Y.Doc/事务收敛与来源规则；工具不重试过期 patch 或覆盖冲突 |
| 服务不可用或抛出未知错误 | 返回 `HUA_CANVAS_UNAVAILABLE` 与重试建议，记录结构化日志，不暴露内部错误 |

同一 Session 的手动重复调用是新动作，不自动去重。对 Harness 重放，Session 中已记录的工具调用与结果是依据。`exec.callId` 标识原始调用，`exec.rootCallId ?? exec.callId` 作为 `Origin.callId` 供 B4 撤销分组和变化归属使用。CNV 后续提供跨进程幂等写入时，工具只转交其定义的 key。

## 8. UI 与 Session

Host presenter 保持纯函数。Web 工具卡片从持久化的原始 tool call/result 与 `presentationMeta` 派生，不读取未记录的进程内 map。卡片 renderer 可用 `canvasId` 与 Node ID 导航到对应画布节点。

`presentationMeta` 的 schema 名称和版本是 B5 可消费协议。缺少或未知版本时 UI 使用普通工具结果，不猜测字段。卡片数据不能包含完整 prompt、凭据、媒体字节或 Y.Doc 更新。

所有成功和错误结果按 Harness 工具事件记录。`presentationMeta` 和可见结果都从 Session 回放恢复，不需要重新执行工具或查询当前画布来还原历史卡片。

## 9. 测试与评测

- Schema 测试覆盖必需字段、空批次、非法 Node ID、未允许字段和未知节点类型。
- 每个工具的 service parity 测试证明输出状态与直接调用对应 `ctx.canvas.read/apply` 的结果一致。
- `canvas_add_nodes` 测试证明多节点只调用一次 `apply`、应用一个 Agent 撤销单元、B4 拒绝任一无效 op 时不留下部分节点。
- `canvas_update_node` 测试证明只传入 patch 中的字段，不能更改身份或运行态字段。
- 契约覆盖测试要求每种 `CanvasOp` 和每个可编辑字段有 Agent 用例，或在不开放清单中写明理由。
- 回放用例覆盖新建生视频节点、接首帧、改参数、经审批提交生成。
- Session snapshot 测试覆盖读取、新建、修改三类工具的 call、结果、错误及 presentationMeta 回放。回放不触发领域服务。
- UI presenter/card 测试从持久化结果重建节点变更卡并定位到正确 Node ID。
- Mock 评测覆盖「读取画布摘要」「添加两个相连节点」「修改已有节点 prompt」三类指令，断言工具选择、服务调用、错误修复、结果 token 量和重复动作率。

每个工具至少有一个正向服务一致性用例和一个可恢复错误用例。修改工具说明或结果格式时运行上述录制评测并在 PR 记录结果。

## 10. 实施拆分与未决接口

| 子任务 | 依赖 |
|---|---|
| 注册表、`defineHuaTool` metadata 与公共结果格式 | F7a、B0 |
| `canvas_read` | CNV-1、当前主会话绑定 |
| `canvas_add_nodes` 与 `canvas_update_node` | CNV-2、B0 Node / NodePatch schema |
| `presentationMeta` 消费与节点定位卡片 | UI-CARDS、B5 |

B0 与 E3 审查时确认的 M1 Node 类型和 `NodePatch` 字段由 B0 contracts 与 CNV Service Definition 决定，不由工具包另行定义。实现时使用 Harness 的 `exec.callId` 与 `exec.rootCallId ?? exec.callId` 建立调用及撤销分组；CNV 的稳定 `HUA_CANVAS_*` 错误码与修正建议不经工具重命名。
