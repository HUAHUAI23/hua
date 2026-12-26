# 模块规格：PRE-1 Hua 助手

- 负责人：E4-codex
- 评审人：B0-claude、E2、E3
- 状态：按 2026-12-25 产品决定修订（AGT-ONE-1，#806）
- 里程碑：M1、M3
- 相关：`hua/docs/engineering/B6-agent-integration.md` §5.1–5.6；FCT-1、TOOL-CNV、TOOL-GEN；Issue #48

## 1. 目标与边界

Hua 只有一个助手。它先理解目标和交付范围，再选用画布、程序、文件、网络、子任务或电脑操作。每项能力可独立使用，也可与其他能力组合。助手按需读取[制片指南](DIRECTOR.md)，无需用户选择工作模式。

预设只组合插件、工具、静态身份和操作指南。领域服务持有作品、计费和任务状态。Agent Loop 和 Session 格式保持不变。

## 2. Preset 标识与组合

| 字段 | 约定 |
|---|---|
| 稳定 ID | `hua-general` |
| 显示名 | Hua 助手，按 locale 显示 |
| 描述 | 回答问题、处理文件、编辑画布和制作短片 |
| Persona | 通过 Harness `@deepseek-ai/dsh-persona` 定义简洁静态身份，不使用 `complete: true` |
| 生命周期 | `agent-preset` 注册定义，`agent-preset-registry` 绑定当前修订并解析旧 ID |

`hua-base` 停用 Web 的助手列表和选择器，保留 `preset-standard` 的插件配置作为模板。Hua 助手只替换 `persona`，按原顺序继承其余全部标准插件及其配置，包括项目指令（`agent-instructions`）、时间上下文（`time-context`）、工具的平台条件和分组隔离设置。底座新增的标准插件自动继承。

标准预设提供唯一的 `skill` 入口。Hua 在标准插件之后追加一组 `hua-domain`，挂载画布事实、任务通知、制片指南目录、媒体权限校验及画布、资产、文档、链、生成、流程、合成、参考片和工作台工具。

工具是否可用取决于当前 profile、Host 服务、平台条件和用户限制。每个 Agent 的工具限制继续生效。Hua 工具在预设作用域注册，校验和审批由 Host 执行。

新画布直接输入首条消息，已绑定画布直接恢复对话。参见[浅色界面](../assets/AGT-ONE-1/single-assistant-draft-light.png)和[深色界面](../assets/AGT-ONE-1/single-assistant-draft-dark.png)。

## 3. 静态 Persona 与动态上下文

系统提示词保持短小、稳定、版本化。核心内容是助手面向 Hua 创作工作、读取当前会话关联的画布、遵从用户目标和只在需要时调用工具。工具何时使用、参数与副作用由工具本身的定义说明。Persona 不重复各工具 description 或 tool guidance。

静态提示词要求普通问题直接回答，只有短片或具体制片阶段才读取相应指南。缺少能力时说明缺什么、如何补齐。提交和完成状态以已记录的工具或任务回执为准。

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
- 按需用 `canvas_read` 核实画布，复用领域工具编辑。用户明确要求删除普通节点时可用 `canvas_remove_nodes`，处理文件时可编写并运行程序。
- 单个图片或视频任务使用 `generate_image` 或 `generate_video`，流程按节点或整组调用 `flow_run`。按领域回执跟踪任务，同一镜头避免重复提交。
- 提示词中断、节点不存在、模型参数无效等可恢复错误时，利用工具返回的修正建议重试可安全的 read/draft 调用。未经新用户授权，不通过更换模型、增加数量或换连接来扩大已批准的 spend。
- 不推断未记录的后台任务状态，不把媒体 ID 当作已读过内容。需要查看图片或视频时使用 `media_view`，再按该结果回答。
- 需要制片时，从首个缺失或过期的阶段开始，达到用户要求的交付点即停。指南缺失或受限时暂停该阶段，普通问答无需等待。

工具返回稳定错误码与改正建议。若调用被取消或结果未知，按实际结果说明，不自行补造成功状态。

## 5. 工具作用域与执行权限

Preset 声明与领域服务分别通过 Cordis 注册表 / effect 管理生命周期。`ctx.tools` 根据 Agent 作用域注册，`ctx.tools.restrict()` 作用于具体 Agent。新 Agent 绑定当前选定 preset revision；运行中的 Agent 保留其既有 revision，profile 更新只影响后续 Agent。

`media_view` 与 `asset_attach_image` 执行前，`@hua/preset-general/media-access` 校验会话绑定。项目画布按 `mediaStore.projectAccess` 验证当前引用，独立画布只接受当前上传、生成版本、输入槽或本画布资产所引用的媒体。拒绝时保留 `HUA_DIRECTOR_MEDIA_DENIED` 错误码，不保存附件或绑定图片。资产工具继续校验目标作品。

所有 `spend` 调用经 agent-kit 估价和 `@hua/policy` 裁决。预算包括已入账费用和在途预留。用户的自主度、同类授权和单次阈值决定是否弹出审批。需要审批时先等待并复核报价、来源和余额，拒绝、超限、报价失效或策略缺失时不得派发。生成任务写入 `genTasks` 并由 wake 投递状态。

## 6. Token 与 KV cache

- Persona 只保存跨请求稳定的身份、创作范围和最重要的安全动作，不放当前画布数据、时间戳、任务状态或当前模型名。
- Facts 用 `seq` 与 fingerprint 对照，只加入摘要和变化。首次概况不超过 300 tokens，每个变化 Step 不超过 200 tokens。
- 完整 skills 按需调用，不在每个系统提示词中预加载。Skill 目录只保留短描述和明确的调用方式。
- 工具 descriptions 集中在工具定义中，persona 不复制工具 schema、参数与返回格式。
- Persona 有稳定的版本字符串与内容测试。prompt 前缀的所有动态字段只来自 Session 记录或配置版本，不随每次请求临时变化。

2026-12-26 对比同一 Linux Electron 组装和 mock 模型的首次闲聊请求。按 Harness token meter 估算，每段说明取字符数除以 4 向上取整再加 4，完整声明对序列化的 tools 数组整体估算。数值不含静态身份和技能目录。

| 组合 | 工具数 | 说明 tokens | 完整声明 tokens |
|---|---:|---:|---:|
| 合并前通用助手 | 85 | 3,873 | 16,499 |
| 合并前导演 | 30 | 801 | 4,617 |
| 合并后 Hua 助手 | 85 | 3,873 | 16,499 |

原导演的 30 个工具在通用组合中均有同名实现，直接复用。合并后工具名集合与原通用助手一致。精简测试 Host 的 [Session 快照](../../e2e/m3/director/__snapshots__/session.spec.mts.snap) 单独记录工具说明和完整声明开销。

## 7. Session 恢复与变更

新会话默认绑定 `hua-general`。旧会话元数据或 `agent-preset/selected` 记录中的 `hua-director` 通过注册表的 `aliases` 解析到同一修订。冷读、恢复与继续发送共用该定义。历史 ID 和消息保留原值。缺少目标定义时明确报错并列出可用项。

工具声明按 Harness ToolStep 和 scoped registry 重建。facts messages、tool calls/results、approvals、task notice 和媒体引用都按其各自来源写入 Session。Preset 不在启动时重复追加 facts，也不从 React UI 或内存变量恢复用户可见状态。

更新 Persona 或工具集合时，记录变更内容和 token 评测对比。修改 `hua-general` 工具可见性需要变更评审；用户已有的限制保持有效。运行中的 Agent 持续使用其绑定 revision，后续新 Agent 使用新定义。

## 8. 测试与评测

- 定义测试逐行比对标准预设中除 `persona` 外的全部插件及其配置，并验证稳定 ID、本地化显示文案、缺少必需服务和作用域冲突时的失败行为。
- 工具可见性测试：只有一个可选定义，无重复工具。受限 Agent 不显示被禁用工具，服务与声明不会泄漏到全局作用域。
- Persona 测试：静态内容不含画布标题、任务状态、日期或工具 schema 的重复文案，`complete` 模式未开启。
- Mock 录制任务：直接回答普通创作问题；使用 `canvas_read` 查看状态；修改节点；按已批准生成任务；被拒绝或超预算时不提交任务；通过 `media_view` 查看已记录图片。
- Agent Loop 测试：facts 位于当前 Step 而且恰好一份，空变化不重复加入；任务完成通知按 S5 source 去重；Session 恢复后 preset、工具限制、facts 与任务记录可还原。
- 回归指标：工具选用成功率、无意调用率、费用审批绕过数（目标为 0）、错误后修正率、平均回合数、工具结果 tokens 和空 facts Step 的额外 tokens。

同一组离线任务在合并前后均通过 4/4。闲聊验证直接回答且不读制片正文，画布编辑验证节点变化与撤销，三镜头短片用录制的模型输出和模拟视频素材核对 12 秒成片的逐镜解码，文件处理通过 Bash 运行 Python 程序并逐字核对输出。短片链路和助手会话分别在独立 Host 验证。该结果衡量固定回放的执行能力，不能推断真实模型的自主选工具成功率。

## 9. 实施依赖

| 依赖 | 作用 |
|---|---|
| F3 Hua Host profile | 安装 Hua profile 所需的 Harness 服务 |
| F7a `agent-kit` | 工具元数据与 Session 事件声明 |
| FCT-1 | 当前 Step 现场事实消息 |
| Hua 领域工具 | 画布、生成、媒体、文件互通、制片与工作台等操作 |
| `@deepseek-ai/dsh-agent-preset-registry` / `agent-preset` / persona | 注册、选择和作用域组合 |
| `@hua/policy` 与 interaction service | spend 估价后的预算和审批门控 |

Preset 是声明式 composition，不新增第二套工具注册或会话选择流程。
