# 模块规格：TOOL-GEN 生图与媒体查看工具

- 负责人：E4-codex
- 评审人：E2-codex；方向批准：B0-claude
- 状态：评审中
- 里程碑：M1
- 相关：`hua/docs/engineering/B6-agent-integration.md` §5.1–5.5；`hua/docs/engineering/B3-models-generation.md` §5.4–5.6；`hua/docs/engineering/B2-data-media.md` §5.3–5.6；Issue #42

## 1. 职责与依赖

`@hua/tool-generate` 将图片生成任务作为受控的 Agent 动作提交，`@hua/tool-media` 为模型读取已存媒体。工具是服务适配器，不组装 provider 请求、不下载厂商结果、不操作文件或 SQLite，也不实现 ffmpeg、预算或任务状态逻辑。

M1 暴露 `generate_image` 与 `media_view`。依赖 B3 的 ModelSpec、`generation.validate/estimate`、`genTasks.create/attachJob`，B2 的 `mediaStore`、`mediaDerive` 与媒体输入桥接。服务定义须在工具实现开始前由 B2/B3 确认。

## 2. 工具元数据

| 工具 | sideEffect | kind | requires | produces | estimate |
|---|---|---|---|---|---|
| `generate_image` | `spend` | `job` | `canvas`、`image-generation-node` | `gen-task`、`image` | 必须，调用 `ctx.generation.estimate` |
| `media_view` | `read` | `instant` | `media` | — | 无 |

所有部署都使用同一工具定义。开发阶段设置 `HUA_MODEL_MODE=mock`，工具仍经过审批、预算判断和任务记录，mock 结果不能绕过 policy。

## 3. `generate_image`

**用途**：按已有生图节点中的 prompt、模型和参数提交一次图片生成。只在用户要求创建或重新生成图片时调用；若还没有节点，先用 `canvas_add_nodes` 创建并补齐节点字段。工具不要求模型重复携带已保存在节点中的 prompt 或 ModelSpec 参数。

面向模型的描述为：「按当前生图节点的提示词和参数提交图片生成。需要用户明确要求生成，且节点已配置可用模型。执行前会展示费用估算并按当前自主度和预算请求审批；通过后后台运行并返回任务 ID。此操作可能产生费用。」

输入为 `{ nodeId: NodeId }`。执行时从 Agent Session 解析主会话画布，读取指定节点并确认其为可运行的 M1 生图节点。TaskDraft 的构造与 ModelSpec 校验必须由 B3/B4 已定的领域服务完成。工具本身不得复制节点到 TaskDraft 的字段映射。`generation.fromCanvasNode(canvasId, nodeId)` 由 B3/E2 在 GEN-1 中定义，本规格只引用该接口。

### 花费审批与预算

1. `tools/pre-execute` waterfall 在调用任何提交服务前读取 `defineHuaTool.hua.sideEffect = 'spend'`，估价回调调用 `ctx.generation.estimate`。每个 waterfall listener 必须调用 `next()`。
2. `@hua/policy` 校验自主度和 Session 预算。默认每次都需通过 harness interaction / approval seam 批准；达到预算或用户拒绝时不创建任务。工具不可绕过 policy 直接暴露给模型。
3. 批准只对当前调用和其已估价的模型、参数、预估费用有效。执行参数或估价变化时需重新审批。审批请求、预算决策与结果以 Session 事件记录。
4. 只有 policy 放行后才调用 `ctx.genTasks.create`。幂等键为 `<sessionId>:<callId>`，任务来源记录 Agent 和画布节点。模型来源遵循用户已选定的 BYOK/cloud 来源，不跨来源故障切换。

审批卡显示动作、目标节点、模型、费用估算与额度来源。卡片由 B5 渲染；工具不自行创建 UI interaction。

### 任务提交与结果

任务创建后调用 `ctx.genTasks.attachJob(taskId, agent)`，立即返回 `{ taskId, jobId, status, summary }` 并结束当前回合。不得等待 provider 轮询或媒体下载。完成状态由 B3 持久化，Agent 唤醒由 B6 按 S5 已批准的投递收据机制处理。

提交状态为 `unknown` 时不得自动重试，以免重复扣费。将任务状态和 `unknown` 原因返回模型，并提示用户到任务 UI 确认后决定是否重试。厂商输出 URL 由 B3 立即通过 `mediaStore.importUrl` 保存，工具不接触临时 URL。生成任务失败时返回 task ID、稳定错误码与简短修正建议；最近一次成功图片不被工具覆盖。

成功提交的模型正文只含 task ID、状态和一句话摘要。`presentationMeta` 使用 `hua.generate-image.v1`，含 task ID、job ID、画布与节点 ID、模型展示名、估价摘要、状态和生成完成后的 media ID（若已结算）。不保存 prompt 全文、凭据、provider URL 或媒体字节。任务完成卡从持久化 `hua/task/settled` / delivery 事件与任务记录派生。

## 4. `media_view`

**用途**：读取已导入媒体的可理解内容。图片查看图片本身；视频按指定时间抽取有限帧。模型不需要读取或拼装本地路径。

参数为 `{ mediaId: MediaObjectId, frameTimesMs?: number[] }`。图片省略时间参数，使用 `ctx.mediaStore` 获取受支持的模型输入引用。视频必须给出时间点，或由经过 Config 验证的抽帧策略产生有限的帧请求。参数数量、时间范围和输入时长由 `ctx.mediaDerive` 校验并限流；不得扫描整段视频或把原始视频字节放进 Session。

工具调用 `ctx.mediaStore` 读取 MIME、尺寸与稳定媒体 ID，调用 `ctx.mediaDerive` 读取缓存或生成视频帧，再将图像字节交给 `ctx.attachments.saveImages` 持久保存并取得 `ImageAttachmentRef`。工具结果通过 `{ type: 'image', attachment: ImageAttachmentRef }` 放入同一次持久化 tool result。`ImageBlock` 定义见 `packages/llm/llm/src/types.ts`；工具结果图片引用的已有处理见 `packages/core/tool-registry-ptc/src/program-images.ts`。`ImageAttachmentRef` 与附件持久化接口分别见 `packages/attachment/attachment/src/types.ts` 和 `packages/attachment/attachment/src/index.ts`。附件服务的 Host provider 拥有不可变字节，工具只使用 `ctx.attachments` 服务定义，不实现或删除 provider 数据。禁止 base64、绝对路径和易过期的文件 URL。若当前模型不支持对应模态，返回 `HUA_MEDIA_MODALITY_UNSUPPORTED` 与支持的查看方式，不声称已看过内容。

模型正文包含媒体 ID、类型、尺寸、视频帧时间点与可重建的多模态内容引用，不包含媒体字节的文本编码。`presentationMeta` 使用 `hua.media-view.v1`，保存 media ID、MIME、宽高、时长、缩略图 URL 的可再生成资源键以及抽取帧的派生 media ID 与时间点。Client 按 B2 媒体 URL 规则加载缩略图，不保存 URL 凭据。

## 5. 错误与取消

| 情况 | 处理 |
|---|---|
| 没有当前主会话画布或节点不存在 | 返回 `HUA_CANVAS_NOT_BOUND` / `HUA_CANVAS_NODE_NOT_FOUND`，不估价、不请求审批 |
| 节点字段或模型参数无效 | 使用 B3/B4 稳定错误码与修正建议，不创建任务 |
| 用户拒绝或预算策略拒绝 | 返回 `HUA_POLICY_APPROVAL_DENIED` / `HUA_POLICY_BUDGET_EXCEEDED`，不调用 `genTasks.create` |
| 估价或审批服务不可用 | spend 默认 fail closed，不创建任务 |
| Agent 在任务持久化前取消 | 传递 `exec.signal`；不创建任务 |
| 任务创建后 Agent 取消 | 任务由用户显式调用 `task_cancel` 或任务界面取消，不隐式取消已批准的后台任务 |
| 状态为 `unknown` | 不自动提交第二次，不生成新的幂等键 |
| 媒体不存在或已删除 | 返回 `HUA_MEDIA_NOT_FOUND`，建议检查 ID 或重新导入 |
| 派生失败或取消 | 返回稳定媒体错误，不返回部分帧集合 |
| Session 回放 | 只重放已记录输入、结果和媒体引用，不重新生成或抽帧 |

所有错误用 `HarnessError` 的稳定 code 记录结构化日志。模型输出只提供用户可以采取的修正，不显示密钥、路径或原始厂商响应。

## 6. Session、预算与工具卡片

`generate_image` 的 tool call、approval 事件、已记录的工具结果、job/task ID 和通知 source 共同构成恢复事实。`media_view` 的每个模型可见 `ImageAttachmentRef` 都由附件 provider 在 `tool/result` 事件写入前持久化；该事件保留 `ImageBlock` 和引用，Session 恢复后可以从同一引用读取附件而不再调用 `mediaStore` 或 `mediaDerive`。`ctx.attachments` 服务定义由 Host composition root 装配 provider；`@deepseek-ai/dsh-attachment-local` 是本地 provider，负责不可变字节的持久存储与读取。媒体工具只调用服务定义，不实现 provider、删除引用或拥有附件字节。附件可以被 fork 或恢复的 Session 共享，provider 不在单个 Session 删除时删除附件；引用感知的垃圾回收尚未启用，保留与回收策略由 provider 管理。该附件引用规则见 `packages/attachment/attachment/README.md`。

图片媒体与视频帧都用 `mediaStore` 的稳定 ID 和派生记录管理。UI metadata 仅引用媒体 ID，Web 通过 Host `WebResourceRoute` 生成同源媒体 URL。每种 metadata schema 都带版本；客户端对未知版本回退到普通工具结果。

预算读取 B3 `usage` 记录。BYOK 按公开参考价计算，cloud 按额度消耗计算。`generate_image` 每次估价、审批额度、实际任务费用和结算费用都保留可追溯的关联 ID；重启后由 B3 任务与 B6 delivery receipt 恢复状态，不读取进程内 job map 作为唯一事实。

## 7. 测试与评测

- `generate_image` schema 覆盖生图节点、非生图节点、无画布、字段缺失和无效 ModelSpec 参数。
- policy 测试证明未审批、被拒绝、超预算、估价异常时 `genTasks.create` 调用次数为零；通过审批后恰好创建一次且使用 `<sessionId>:<callId>`。
- mock 任务测试证明立即返回、job 关联、settled 后唤醒与 Session 回放不重发任务；unknown 状态重启后不自动重试。
- B3 service parity 测试证明任务草稿、估价与实际节点字段一致，工具不复制映射逻辑。
- `media_view` 测试覆盖图片、视频多帧、越界时间、空帧、媒体丢失、派生取消和模型模态不支持；重开 Session 后从已记录的 `ImageBlock` 解析附件，且不重新调用 `mediaStore` 或 `mediaDerive`。
- 工具卡片 snapshot 覆盖审批前、任务运行中、成功、失败和 unknown，所有展示数据来自已记录的 metadata 与服务事件。
- Mock 评测覆盖「按生图节点生成图片」和「查看指定图片/视频帧」，断言不调用真实模型、不把长媒体内容复制到文本、不在审批前产生外部调用。

每个工具至少包含一个服务一致性用例和一个可恢复错误用例。任何生成或媒体内容进入模型上下文前都必须有 Session 持久化用例。

## 8. 未决接口

- B3/E2 在 GEN-1 定义 `generation.fromCanvasNode`，从生图节点构造已校验 TaskDraft，并确保任务 `origin` 保留 `canvas_node` 和 Agent Session；本规格仅引用该接口。
- 媒体结果使用 `ctx.attachments.saveImages` 创建持久附件，并随 `tool/result` 记录 `{ type: 'image', attachment: ImageAttachmentRef }`。附件由 Host composition root 挂载的 `ctx.attachments` provider 存储和读取；Session 保留引用，provider 保留共享附件，媒体工具不负责删除。首个实现任务验证 `llm-pi-ai` 会将 tool result 中的 image block 转换为厂商多模态格式。若适配器只接受 user message 图片或验证失败，先向 B0 汇报，不修改 Harness 核心层。
- B3 确认估价、任务提交和 approval decision 之间可锁定相同 `ValidatedTask`，审批批准后不会因模型或参数重选而改变实际请求。
- 视频帧时间数上限、MIME 范围与派生失败错误码由 B2 `mediaDerive` 的 Config 与 Service Definition 定义，本规格引用该配置。
