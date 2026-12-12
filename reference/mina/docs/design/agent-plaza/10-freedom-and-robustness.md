# 10 — 创作自由与鲁棒性：程序只在真的执行不了时失败

> 状态：已实施（2026-11-19，分支 `feat/agent-plaza`）。真实服务商端到端验证由用户完成。
> 与 09 的关系：09 管 Harness 的执行闭环；本文管制片能力本身（工作台链路即 Agent 工具）的失败条件。

## 1. 原则

每一项检查先归类，再决定处理方式：

| 类别 | 例子 | 处理 |
|---|---|---|
| 真的执行不了 | 单镜时长超过模型上限、所需产物不存在、越权、超预算 | 失败，给出原因和下一步可用的工具 |
| 机械格式 | `5 秒`、`5.5s`、`16：9`、`**#shot 3**`、`### 镜头 3` | 确定性归一化，不打扰模型 |
| 模型写错但能改 | 生成提示词里引用了不存在的 @ref | 一轮修复（advisory）；仍未改好就删除该引用并记 warning，镜头照常编译 |
| 创作判断 | 选哪个状态或哪张图、正文怎么写、是否沿用源引用 | 只记 warning；标准写在提示词包里 |
| 交付契约 | 成片是否就绪、是否用了已被替换的镜头视频 | 能确定为假才拒绝；无法验证时允许，记为未验证 |

统一顺序：归一化 → 模型修复 → 降级并记 warning → 继续。

## 2. 制片链路的改动

- **协议容错**（`contracts/series/storyboard-protocol.ts`、`compiler/envelope-parser.ts`）：`readDurationValue` 读人写的时长；`normalizeStoryboardText` 在文本进入流水线处（模型输出、保存、编译）把变体表头写成规范形式，规范行不动、幂等；`---` 缺失时按顶部设置行读；非设置行并入正文；读不出的时长用默认值并记 warning；前言不再是错误（看起来像被删表头的仍是错误，防止镜头静默失去绑定）。单镜输出：中文键名、全角冒号、`9:16 竖屏`、多个静帧段落都可读；只有“没有任何提示词”才是错误。
- **能读的部分照常工作**：编译、预检、确认分镜只在一个镜头都读不出时拒绝；坏块以 `storyboard_format` warning 报告。修复手写分镜只补外壳、不改正文。
- **advisory 修复**（`core/runtime/protocol-completion.ts`）：解析器可返回 `advisories`；一轮修复，修复结果更干净才采用，修复失败也不会让可用输出变差；剩余的作为 `warnings` 带出。
- **引用**：生成提示词里的未知引用 → advisory；仍存在则 `unknown_reference`（warning，已删除）。源分镜失效引用 → `source_reference_stale`（warning），并在模型输入里点名、要求按语义选。
- **状态与时长**：状态替换是 `state_substituted` warning，不再重试；`requiredStates` 改为 `recordedStates`（资产整理登记的参考）。输出时长不同直接用源时长覆盖。
- **写分镜**：时长修复用尽时保存最后一份格式完好的稿子，点名仍超长的镜头；同步视频时跳过这些镜头。
- **选图**（`core/context/select-asset-context.ts`）：整集资产不超上限时，每镜都看到全部资产，按“本镜提到 / 上一镜 / 其他”排序并在清单里标注 `[本镜提到]`、`[上一镜]`；超上限时，未点名地点的镜头也能看到本集全部场景，语义召回总会运行。编译器仍只绑定模型写下的引用。
- **提示词包**：分镜在资产确定后用稳定引用写出；没引用或引用失效时按描述与清单的对应关系选，对应不明确不引用。逐条审查了分镜与视频两个包（中英），把偏好措辞改成可判断的标准：`[本集使用]` 的状态在几个状态都符合时选；主光有可见光源时来自它，否则按时间与环境定；表演在源分镜没写外放时克制；镜头停在承受变化的人身上。两个包里没有示例提示词或反例。

- **缺图的引用**（`compiler/compile-shot.ts` 的 `withoutImagelessReferences`）：引用的资产或状态还没有图时，不占图位、不再标成 blocked。提示词里只留资产名，外观由正文描述，镜头按实际有的图编译（全部缺图时走文生视频），图片编号不会因占位而错位；记 `reference_without_image` warning。清单里该状态标 `[无图]`，提示词包要求此时在正文写清外观。生成设置的 `characterImageFallback`（缺图时先建出图节点）仍可选。

## 2.1 Agent 调用工具这一步（2026-11-19 补充）

真实端问题：会话处于 conversation 模式，模型（自配密钥、文字信封）连续几轮只写“开始生成 / 现提交”却没有调用块，运行时按协议把它当作本轮结束。原因有三：conversation 模式没有空转检查；自配密钥从不走原生工具调用；历史里“说了等于做了”的回复自我强化。处理（都不读回复文字）：

- **信封归一化**（`lib/ai/lenient-json.ts`、`turn/protocol.ts`）：严格 JSON 先试；失败才按字符串感知地修多余逗号、字符串里的裸换行和中文里的英文引号、非法转义、漏掉的右括号、零宽字符；被截断的值不猜。标签大小写、代码块包裹、多个块、`name`/`arguments`/`input` 写法、参数写成 JSON 字符串都能读。一条读不出只报那一条，其余照常执行（同一块里的调用本来就互不依赖）。
- **state 里的“上次实际动作”**（`domain/progress.ts` 的 `actionHistory`）：`last tool call: compile_shots (started); replies since then that called no tool: 4`，只来自条目日志。
- **提示词**：机制段写明“工具只有被调用才运行”；信封格式说明写明“说开始却没有块，什么都不会运行；需要批准的工具也照样调用”；conversation 模式改为“用户要求的事用工具去做，计划里用户此前要求的未完成工作照样继续，不开始没人要求的工作”。
- **conversation 模式的一次提醒**（`turns.service.ts` 的 `idleReminder`）：同一 run 里一次工具都没调用、计划还有未完成项、没有待批准事项和后台作业、用户没有新消息时，在同一 run 里提醒一次（notice `reason: 'idle_with_open_plan'`）。模型对提醒的回复只有在调用工具时才显示（`holdText`），所以普通问答不留痕迹；再次不调用就正常结束，不标停滞。task 模式仍走原有的结束时纠偏与停滞。
- **原生工具调用自动学习**：见 02 §8。
- **可观测**：每条 assistant 条目记 `protocol`（native/envelope）、`repaired`、`problem`；目标指标新增 `nativeStepCount`、`envelopeStepCount`、`envelopeRepairCount`、`envelopeProblemCount`。模型原始请求与回复不在 `agent_llm_calls` 主行，而在 `agent_llm_call_payloads` / `agent_llm_call_results`。

## 2.2 真实端第二轮问题（2026-11-19 补充）

- **零宽字符**：中转的 gpt 输出以 ` \u200b` 开头，分镜首个 `#shot` 被当成前言，两轮修复都白跑。`stripInvisibleMarks`（contracts）在分镜/单镜解析里去掉 U+200B/200C/2060/FEFF（ZWJ 只去行首尾），`streamChainText` 返回值去掉首尾不可见字符，`unwrapJsonFence` 同样处理。
- **风格先于参考图**：图片提示词带风格后缀，计划记录风格版本，绑定按版本判断。风格与抽取并行时计划按"无风格"生成，图片全部 `requirements_changed` 不绑定。标准改为"先定风格再抽取；资产有了之后分镜与参考图可同时开始"。兜底 `compiler/restyle-asset-plan.ts`：出图前按当前风格确定性替换风格后缀（旧后缀须能哈希回计划记录的版本，否则该状态不出图并说明），刷新已有节点时连同 `assetBinding` 一起更新。`generate_asset_images` 完成时报告"渲染 N 张、绑定 M 张"与未绑定原因（`story_asset_image_sync_jobs`）。
- **派生状态图**：资产分区整组运行时，派生图读 `current_media` 拿到的是建 run 时的画布快照。`WorkflowMediaResolver` 在源节点本次运行已成功时直接用本次输出。
- **拒绝与未知**：工具抛 `ToolRejectedError`（kernel public）＝什么都没发生，记为失败并给原因；其他异常仍是 `unknown_outcome`。适配层第一个运行创建前遇到 4xx 即拒绝；估价遇到连接/会员拒绝时报"没有连接能运行该模型"，不出审批卡。`createRun` 的计费预检只看本次运行的节点（所在 flow），画布上的视频节点不再挡图片运行。state 显示视频/图片模型是否有可用连接。审批通过时先更新会话活动时间，避免与孤儿恢复竞态。
- **画幅**：新工具 `set_frame` 把画幅写成画布层的视频默认值；state 显示当前画幅。
- **分镜引用**：没引用、或分镜之后新增的资产按描述选图，不为补引用改写分镜；state 措辞同步。
- **速度**：Agent 发起的链运行带 `runIntent.skipReview`，不做只给人看的质检报告；`update_plan`/`set_brief` 与正事同一步发出；链运行因临时故障（网络、超时、不可用、输出中断）失败时自动重发一次（`clientMessageId:retry`），任务只看到最终结果。

## 3. 过期判定（工作台与 Agent 共用）

`contracts/series/shot-compile-inputs.ts`：编译时为每个镜头记录 `compileInputs`（镜头原文摘要、每个引用绑定的图片、风格摘要），写入计划项和画布节点的 `planItemRef`。`shotCompileStaleness` 给出 `shot_changed / reference_changed / style_changed`：

- 编译时缺图的引用记为 `media: 'none'`（`NO_IMAGE_MEDIA`），之后该资产有了图即判为 `reference_changed`，重新编译就会绑定新图。
- Agent 的 state 和工作台镜头表都按镜头、资产、风格三项判定；镜头表按原因显示“分镜已改 / 参考图有变 / 风格已改，待重新编译”。
- 只改一个镜头只影响这个镜头；没有记录的旧节点不报告（不再按整份分镜版本比较）。
- `generate_shot_videos` 点名过期镜头时照样生成并在结果里说明；`all`/`missing` 跳过过期镜头并列出。

## 4. Agent 能力层与 Harness

- state 新增：没有资产引用的镜头数、分镜之后新增/改动的资产、分镜点名但缺图的引用（来自工作台编译预检 `CompilePreflightService`）、读不懂的分镜段落数。
- `compile_shots` 结果带逐镜 warning 明细（`data.warnings`）。
- “批准且不再询问”只在会话有预算时生效；会话菜单可撤销（`revokeGrants`），并通知模型。
- 进展判定：`update_plan`、`set_brief` 不算进展；工作区事实指纹在本轮内变化算进展。纯文字（包括回复用户的话）不算进展——“我会继续”正是要防的空转；需要用户时用 `ask_user`。
- 制片能力包实现 `verifyCompletion`：`production:final` 必须就绪，且不能包含已被替换的镜头视频；不判断该包含哪些镜头。无产物引用的完成记为 `verified: false`。

## 5. 可观测

`plan.persist` 完成步骤携带编译质量计数（`fail_*`、`warn_*`、`adjust_*`、`maxRepairAttempts`），只有代码与计数，没有模型文本，用来判断规则是否在妨碍创作。

## 6. 明确不做

编译器不按名称启发式绑定；不用 LLM 评审卡流程；不规定固定制作流程；不新增硬校验或比例上限。
