# @hua/ui-cards

Web 插件在 `tool.call.toolview` 注册 `canvas_add_nodes`、`canvas_update_node`、`canvas_read`、`generate_image`、`generate_video`、`compose_final_cut`、`compose_status`、`compose_cancel`、`flow_run`、`create_asset`、`update_asset`、旧版 `asset_upsert`、`asset_attach_image`、`doc_create` 和 `doc_save`。路由按工具名调用对应的 v1 解析器，支持直接元数据和 `presentationMeta` 封装。未完成、报错、被拒绝、缺字段、错误版本和无法识别的 JSON 均显示 Harness 通用工具行。

画布节点卡片只用记录中的数据重建内容。图片裁切卡片按结果媒体 ID 显示缩略图，点击可查看原尺寸图片。修改记录没有新标题时，节点编号只显示一行，悬停可查看完整编号。「撤销这次修改」只撤销该卡片记录的调用，后续修改已覆盖时显示原因。读取卡默认折叠，展开后按当前语言显示节点类型，包括视频生成、流程组、节点组和文档引用。新增和修改卡向 Host 查询撤销状态，在连接重置或收到 `hua/canvas/changed` 后刷新。撤销后显示“已撤销”和“重做”，恢复后可再次撤销。查询、撤销与重做都传画布 ID、调用 ID 和工具回执的写入序号。只有点击按钮才提交撤销或重做。

生成任务由发起对话管理。分支卡片从 Host 同步原任务状态和媒体，标明来源。取消和重试仅在 Host 确认任务归属后向原对话开放。

插件停用时，图片和视频卡片按[任务阶段](../ui-kit/README.md)提供操作。只停止本地轮询时，Host 返回 `localCancellation` 标记，卡片提示厂商仍可能计费，不转发错误原文。

生图任务卡（`hua.generate-image.v1`）与视频生成卡（`hua.generate-video.v1`）通过 Host 端 `CardTasksRemote`（`cardTasks.get` / `cardTasks.watch` / `cardTasks.retry` / `cardTasks.cancel`）按持久任务状态派生展示 `queued`、`submitting`、`running`、`downloading`、`succeeded`、`failed`、`cancelled` 与 `unknown`。同一 `taskId` 仅渲染一张卡，并按服务端单调递增的 `statusVersion` 合并乱序和重复事件。两类任务在对话正文中共用一张卡，收起工作详情后仍可查看进度、取消或重试。同组图片按输出顺序显示，点击后打开原图查看器。视频使用同源封面与原件在消息中播放，也可放大查看。全局媒体查看器不可用时，卡片用 `@hua/ui-kit` 的弹窗显示原图或播放视频。仅点击「在画布中查看」才定位节点。

「修改」向当前草稿加入节点与具体媒体的引用。「重新生成」向同一会话发送请求，沿用助手的花费策略。下载使用原件地址。存入素材库时按画布所属项目或独立画布新建素材，名称重复时不会覆盖。视频随素材创建一起保存，图片关联失败后保留所选类型和名称，重试时复用已创建的素材。

`failed` 态提供稳定 i18n 错误摘要与重试入口；`unknown` 态需用户核实任务记录并勾选确认后才允许重试；事件流或缩略图暂不可用时保留当前状态和自备密钥任务的媒体 ID，并提供重试入口。

成片卡按提交、查询、取消分别读取 `hua.compose.final-cut.v1`、`hua.compose.status.v1`、`hua.compose.cancel.v1`，展示记录时的阶段进度、时长、结果媒体 ID 或错误位置。提交卡还显示镜头数和输出规格。展开任务详情可查看任务 ID 与提交时的 Job ID。渲染和冷恢复不访问任务、模型或媒体服务。

流程运行进度卡（`hua.flow.run.v1`，对应 `flow_run`）通过 `CardTasksRemote` 的 `getFlowRun` / `watchFlowRun` / `cancelFlowRun` 读取并订阅持久流程运行快照。同一 `runId` 仅渲染一张卡，按时间戳与状态单调推进合并乱序和重复事件；展示完成/失败/跳过计数、各节点状态与错误摘要，提供定位到画布节点（或流程组）与运行中取消入口。

点击定位时先用 `hasNode` 验证目标，失败时留在当前对话并提示。成功后通过 Cordis 事件 `hua/canvas/navigate` 传递 `canvasId` 与 `nodeId`，由布局打开画布并让 React Flow 居中选中节点。`canvas_add_nodes` 结果和计划回执只列出各节点，忽略旧记录里的 `sectionNodeId`。

故事资产变更卡（`hua.asset.changed.v1`，对应 `create_asset`、`update_asset`、旧版 `asset_upsert`、`asset_attach_image`）与文档变更卡（`hua.document.changed.v1`，对应 `doc_create`、`doc_save`）通过 `CardTasksRemote` 的 `getAsset` / `getDocument` 只读查询最新元信息与同源缩略图 URL。故事资产卡展示名称、类型、`@ref`、缩略图摘要及「打开资产板定位」动作，点击前先向 Host 校验资产是否存在，成功后发出 `hua/assets/navigate` 并切换至 `hua-assets` 面板；文档卡展示标题、类型、版本号变更摘要、上游依据数量及「在编辑器打开」动作，校验通过后发出 `hua/documents/navigate` 并切换至 `hua-documents` 面板。目标已删除时留在当前对话并优雅显示不可定位提示，未知版本或非法元数据回退通用工具结果。

花钱操作审批卡接入 Harness `conversation.composer` 链（`priority: 0`，仅在能关联到当前未决 Hua 花费请求时接管，同名工具的其他审批交回默认审批面板），展示动作名称、报价时的画布和节点名、模型展示名、影响价格的规格、预估费用（自备密钥参考价或云端额度）、当前币种本会话已用金额与当前额度来源，提供「本次同意」（`allowed-once`）、「本会话内不再问」（通过同一条 `approval/request` 瀑布流与 Gateway `$events/result` 通道回传 `allowed-session`，确保已转交或断开的投递无法结算审批）与「拒绝」（`rejected`）操作。60 秒云端报价过期不在卡片上显示为需用户处理的异常状态，提交前由 Host 自动免费重新询价并复核条款。同时通过 `uiConversation.events.register` 投影持久化 `hua/approval` Session 事件并在 `conversation.chat.node`（`key: 'hua-approval'`）渲染只读结论态（待审批、已同意（本次）、已同意（本会话）、已自动放行、已拒绝、超出预算、已超时、审批不可用、已取消），冷恢复后只保留定位操作，不可再次批准。重名时显示序号，审批卡和历史的名称、缩略图与费用均来自同一次报价记录。记录尚未到达或目标无效时只允许拒绝，两种同意按钮和回车确认均不可用。没有可用媒体时显示节点类型图标。

生图与视频审批逐项展示报价时的模型、分辨率、画幅和视频时长。单节点下方省略重复的模型和尺寸，保留其他计价参数、费用、已用和额度来源。

生成结果卡优先显示回执中的实际费用。自备密钥模型未报价时，审批卡和结果卡显示“价格未知”，隐藏缺价占位金额。整组成功且各任务均有实扣时汇总显示。无实扣时保留估价标识，缺价时标记为暂不可用。

## Session 回放测试

在仓库根目录运行 `pnpm run test:snapshot hua/packages/client/ui-cards/tests/cards.snapshot.client.tsx`。用例读取 `tests/session.v4.jsonl`、`tests/generate-image.session.v4.jsonl`、`tests/asset-document.session.v4.jsonl`、`tests/approval.session.v4.jsonl`、`tests/approval-cloud.session.v4.jsonl`、`tests/video-flow.session.v4.jsonl` 和 `tests/compose.session.v4.jsonl`，通过 Harness 的 `parseSessionLog` 恢复事件，再由 Conversation、Chat 和 Tool 插件配对调用与结果并选择卡片。冷恢复回放仅通过 `ctx.remote` 读取撤销状态、持久任务/流程快照以及资产/文档只读摘要，不触发画布写入、资产或文档写入、任务创建、流程启动、取消、重试、审批授权或媒体派生。成片卡仅使用记录的结果元数据，不需要外部服务。

文字创作的九个工具共用 `hua.playbook.v1`。只有 `playbook_read` 的方法详情接受内置入口 `builtin`，发布结果必须有真实方法 ID。审批记录由 `hua/approval` 按调用 ID 还原。工具名、版本或操作不匹配时使用通用工具行。卡片只显示当时的步骤、费用、候选状态、依据变化与版本回执，不订阅最新稿。点击「打开文字创作」后按来源画布、作用域和回执中的作品位置、方法或列表导航。缺少来源的旧回执仍显示摘要，隐藏文字创作跳转。点击「在编辑器打开」后按回执版本打开文档。

文字创作卡片回放覆盖从过期输入、检查点和输入变更跳转到记录的画布与集号。展开分集选择器时才估算连写费用。估价失败时不能启动连写，仍可切集，再次点击卡片会回到记录的集号。

画布能力结果卡的「编辑提示词」按记录中的能力与调用参数的语言（缺省为简体中文）发送 `hua/prompts/open`，打开当前生效包的对应内容。对提示词的修改只影响新任务。

链工具卡按工具名验证五种 v1 记录。回放保留记录时的费用和阶段，有待调整镜头时提示展开报告。编译报告按序号和标题展示镜头、生成方式、时长选择及需要补齐的条件。点击「审阅最新结果」后才通过当前 Session 订阅 Host，订阅使用基础配置中 ui-reference 挂载的 chains 服务。看片按匹配、差异、未知项分组，审阅按偏差、建议、未知项分组。报告只读，文字创作稿件在 PLY 检查点决定。普通候选需显式确认，确认前展示资产新增或更新的描述与变体、风格档案的正负提示词与参考说明，资产逐项确认，有阻塞的计划整图禁用。镜号打开来源文档，阻塞引用只在运行所属项目或画布内定位，资产回执还须匹配资产 ID，已插入节点按回执定位。

导演阶段沿用会话工具卡。文档卡按记录的依据版本打开作品，流程卡可只显示失败节点并定位到画布，筛选不改变全程统计。成片卡仅在成功回执带媒体 ID 时提供预览，点击后交给媒体查看器，不重新提交合成任务。

素材卡片和分镜预览按作用域展示素材名称，历史事件与定位操作保留稳定键。打开编译结果后可查看每镜请求与可选秒数，整批调整到最近可用时长。重连后沿用同一计划，校验通过再确认插入。

云端图片、视频卡按任务版本和展示序号合并更新。取消中和核对扣费中等待原任务确认，取回失败仅重试原回执，过期后提示检查媒体库。离线、退出和切换账号时保留任务并提示恢复方式。生成失败、提交结果待确认或取回失败的卡片在连接重置或订阅中断后重新订阅任务。换号后隐藏重试操作，原账号登录后恢复对应的重试、确认重试或重新取回操作。云端缩略图不可用时隐藏媒体编号。

原文拆分卡（`hua.canvas.split.v1`）按原文顺序列出画布，显示未复制的字符区间和字数。点击「打开」会校验并定位对应文本节点，进入画布自己的对话页，不自动发送消息。再次拆分时展示现存画布，按可用操作询问更新或另建。无法更新时只询问是否另建，原文节点缺失的行显示删除提示并隐藏定位按钮。

画布图片标注卡展示新版本的缩略图和图片尺寸。

拼图结果卡显示本地化的拼图字段与缩略图，沿用图片预览、定位和撤销。
