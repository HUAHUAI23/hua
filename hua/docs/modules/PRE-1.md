# 模块规格：PRE-1 通用 Agent preset

- 负责人：E4-codex
- 评审人：B0-claude、E2、E3
- 状态：评审中
- 里程碑：M1
- 相关：`hua/docs/engineering/B6-agent-integration.md` §5.1–5.6；FCT-1、TOOL-CNV、TOOL-GEN；Issue #48

## 1. 目标与边界

通用 preset 是 Hua 的默认创作助手组合，理解用户当前主会话画布，按需查看和修改画布，提交经授权的图片生成任务，并通过 Harness 通用工具处理跨领域工作。Preset 选择插件、工具、身份文字与可发现的 skill，不修改 Harness Agent Loop，也不执行领域业务逻辑。

M1 只组合已经定义且在当前 profile 中可用的服务。视频生成、导演工作流、剧本工作台、资产/文档专用工具与 M3 skill 不属于 M1 工具列表。preset 不能将缺失的 B3/B4/B7 服务隐藏为可选功能。

## 2. Preset 标识与组合

| 字段 | 约定 |
|---|---|
| 稳定 ID | `hua-general` |
| 显示名 | Hua 通用助手，locale-owned |
| 描述 | 讨论创作、读取和修改当前画布、调用图片生成或通用工作工具 |
| Persona | 通过 Harness `@deepseek-ai/dsh-persona` 定义简洁静态身份，不使用 `complete: true` |
| 生命周期 | 由 `@deepseek-ai/dsh-agent-preset-registry` 选择和绑定；定义通过 `@deepseek-ai/dsh-agent-preset` 声明 |

组合在当前 Agent preset 作用域挂载：Hua `agent-kit` 与 policy、facts、wake、`tool-canvas`、`tool-generate`、`tool-media`，以及产品决定加入默认通用组合的 Harness 工具与 skill registry。每个子插件的 provider 和 consumer 留在同一个 preset composition；仅向该 Agent 的作用域注册工具。不可把 Hua 写入工具或花费审批工具泄漏到全局根 registry。

M1 可见工具至少包括 `canvas_read`、`canvas_add_nodes`、`canvas_update_node`、`generate_image`、`media_view`。Harness 工具列表由 F3 profile 中实际组合锁定，preset 规格不假定文件、网页、todo 或 subagent 插件一定已安装。用户明确设置的 tool restriction 取交集并生效。

## 3. 静态 Persona 与动态上下文

系统提示词保持短小、稳定、版本化。核心内容是助手面向 Hua 创作工作、读取当前会话关联的画布、遵从用户目标和只在需要时调用工具。工具何时使用、参数与副作用由工具本身的定义说明。Persona 不重复各工具 description 或 tool guidance。

费用规则由 policy 强制执行，静态提示词只告知模型：图片生成可能产生费用，必须先查看审批请求并等待用户决定。模型不得将批准、提交或完成状态描述为事实，除非相应 interaction、task result 或 Session 记录已存在。真正的批准检查在 `tools/pre-execute` 和 interaction 服务中，不依赖模型遵守提示词。

以下内容使用动态来源，不拼进系统提示词：

| 内容 | 来源与时机 |
|---|---|
| 当前画布概况或变化 | FCT `agent/pre-step` 在当前 Step 加入有 Session 记录的 facts message |
| 工具调用声明 | 当前 Agent 的 scoped registry 在每个 ToolStep 捕获 |
| 工具使用细节 | Harness `guidance` 随对应工具是否可用而显示 |
| skill 目录和正文 | 通过 Harness skill 工具按任务需要读取，结果保留在 Session history |
| 后台生成状态 | S5 task notice 按 Session 的 delivery receipt 投递；preset 不轮询进程内 job map |

FCT 不调用 `agent.inject()` 延迟注入。Facts 不重复进 Persona 或 skill，保证 Session cold restore 后的模型输入单一且可重建。

## 4. 模型行动规则

- 普通问答先根据用户问题直接回答。简单查询不为了使用工具而调用工具。
- 需要核实画布内容时用 `canvas_read`。用户要求改画布时复用 `canvas_add_nodes` 或 `canvas_update_node`，每次只改明确要求的内容。
- 图片生成依赖已有或先创建并配置的生图节点。`generate_image` 提交前展示费用估算并走 policy 的预算与 interaction 审批。用户拒绝、预算超限或审批服务不可用时，不创建任务。
- 提示词中断、节点不存在、模型参数无效等可恢复错误时，利用工具返回的修正建议重试可安全的 read/draft 调用。未经新用户授权，不通过更换模型、增加数量或换连接来扩大已批准的 spend。
- 不推断未记录的后台任务状态，不把媒体 ID 当作已读过内容。需要查看图片或视频时使用 `media_view`，再按该结果回答。
- 用户要求删除、替换或清除资产等当前工具尚未提供的动作时，说明可用能力，不通过脚本、文件访问或其他工具绕过领域服务。

工具返回稳定错误码与改正建议。若调用被取消或结果未知，按实际结果说明，不自行补造成功状态。

## 5. 工具作用域与执行权限

Preset 声明与领域服务分别通过 Cordis 注册表 / effect 管理生命周期。`ctx.tools` 根据 Agent 作用域注册，`ctx.tools.restrict()` 作用于具体 Agent。新 Agent 绑定当前选定 preset revision；运行中的 Agent 保留其既有 revision，profile 更新只影响后续 Agent。

`read` 和 `draft` 按普通工具执行策略。`spend` 工具的 `estimate` 从已校验任务取得，`@hua/policy` 在 `tools/pre-execute` 中校验自主度、Session 预算与审批结果。policy 不可用时 spend 工具不能被执行。任何 job 都先写入 `genTasks`，`attachJob` 只关联实时 Agent 唤醒，不是持久事实。

Preset 注册失败、依赖服务缺失、工具 scope 配置冲突或 spend policy 未挂载时，启动或 Agent 绑定按最早可判定时机明确失败。M1 不允许在移除 policy 后继续以普通工具执行生图。

## 6. Token 与 KV cache

- Persona 只保存跨请求稳定的身份、创作范围和最重要的安全动作，不放当前画布数据、时间戳、任务状态或当前模型名。
- Facts 用 `seq` 与 fingerprint 对照，只加入摘要和变化。首次概况不超过 300 tokens，每个变化 Step 不超过 200 tokens。
- 完整 skills 按需调用，不在每个系统提示词中预加载。Skill 目录只保留短描述和明确的调用方式。
- 工具 descriptions 集中在工具定义中，persona 不复制工具 schema、参数与返回格式。
- Persona 有稳定的版本字符串与内容测试。prompt 前缀的所有动态字段只来自 Session 记录或配置版本，不随每次请求临时变化。

评测测量首次 ToolStep 的 token 数、首个 facts message tokens、后续空变化 Step 的额外 tokens，以及 persona 修改前后的 system prefix cache key。没有实际 provider 请求时使用 Harness token meter 的 mock 估值，不能索取真实 API key。

## 7. Session 恢复与变更

Session 创建或显式切换 preset 时由 `agent-preset-registry` 写入 `agent-preset/selected`。恢复 Session 时读取该记录绑定当前同 ID 定义。M1 `hua-general` 定义缺失时加载失败并显示可用 preset，不把会话静默改绑到其他组合。

工具声明按 Harness ToolStep 和 scoped registry 重建。facts messages、tool calls/results、approvals、task notice 和媒体引用都按其各自来源写入 Session。Preset 不在启动时重复追加 facts，也不从 React UI 或内存变量恢复用户可见状态。

更新 Persona 或工具集合时，记录变更内容和 token 评测对比。修改 `hua-general` 工具可见性需要变更评审；用户已有的限制保持有效。运行中的 Agent 持续使用其绑定 revision，后续新 Agent 使用新定义。

## 8. 测试与评测

- 定义测试：稳定 ID、locale-owned 显示文案、缺少必需服务与 scope 冲突失败。
- 工具可见性测试：当前 M1 Agent 只能看见组合内工具，受限 Agent 不显示被 deny 工具，服务与声明不会泄漏到全局 scope。
- Persona 测试：静态内容不含画布标题、任务状态、日期或工具 schema 的重复文案，`complete` 模式未开启。
- Mock 录制任务：直接回答普通创作问题；使用 `canvas_read` 查看状态；修改节点；按已批准生成任务；被拒绝或超预算时不提交任务；通过 `media_view` 查看已记录图片。
- Agent Loop 测试：facts 位于当前 Step 而且恰好一份，空变化不重复加入；任务完成通知按 S5 source 去重；Session 恢复后 preset、工具限制、facts 与任务记录可还原。
- 回归指标：工具选用成功率、无意调用率、费用审批绕过数（目标为 0）、错误后修正率、平均回合数、工具结果 tokens 和空 facts Step 的额外 tokens。

所有模型和生成测试使用 `HUA_MODEL_MODE=mock`。不调用真实模型，不使用真实 key。

## 9. 实施依赖

| 依赖 | 作用 |
|---|---|
| F3 Hua Host profile | 安装 Hua profile 所需的 Harness 服务 |
| F7a `agent-kit` | 工具元数据与 Session 事件声明 |
| FCT-1 | 当前 Step 现场事实消息 |
| TOOL-CNV、TOOL-GEN | M1 画布、生成与媒体工具 |
| `@deepseek-ai/dsh-agent-preset-registry` / `agent-preset` / persona | 注册、选择和作用域组合 |
| `@hua/policy` 与 interaction service | spend 估价后的预算和审批门控 |

Preset 是声明式 composition，不新增第二套工具注册或会话选择流程。
