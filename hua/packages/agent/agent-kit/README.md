# @hua/agent-kit

`productionProject` 为建图、保存分镜和拆分原文确定制作工作区。普通会话沿用所属工作区。作品会话优先用已选画布所在的已登记工作区。没有选择时只接受唯一已登记的工作区。显式建图和工具自动建图遵守同一规则。无法确定时提示先打开目标工作区的画布，保留当前选择。

Host 依赖 `sessionProjections`。工具从 `ctx.canvasSelection` 读取会话操作目标，首次使用时可按对话主题建图。`recordMain` 只在投影中尚无选择时记录已绑定的主画布。普通对话分支沿用分支点之前最后选中的画布，后续选择各自记录。两边编辑同一张画布，不复制内容、任务或花费授权。侧对话和子助手不继承选择。已删除的选择在列表和读取中视为空。会话恢复后同样检查目标，写入前须明确选择或新建画布。选择写入可忽略的 `hua/canvas-selected` 事件，客户端通过 `huaCanvas` 读取，语义见 [CNV §3](../../../docs/modules/CNV.md#3-服务接口)。

Host 插件提供 Hua 工具声明与元数据查询。注册工具和查询元数据只需声明 `inject: ['huaTools']`，用 `ctx.huaTools.register(defineHuaTool({ ...definition, hua }))` 注册。返回的 disposer 和插件卸载都会同时移除工具与元数据。按 Agent 注册时，从 `agent.ctx.get('huaTools')` 取得注册表再调用 `register`。若调用方隔离了 `tools` 且未提供该服务，注册会报错。

`hua` 声明 `sideEffect`（read、draft、model、spend）、`kind`（instant、job）、可选的 `requires` 与 `produces`。model 通过 prepare 绑定输入并返回预算预留，缺价时只记录 token，不发起审批。spend 必须提供 `estimate(args, exec)` 与 `approvalDetails(args, exec)`，两者的参数都会按工具的 parameters 校验。详情回调返回审批显示所需的目标、模型、规格和额度来源，且应从估价使用的输入中解析。输出渲染器可用 `huaToolText(summary)` 只返回公开摘要，卡片字段单独放在 presentationMeta 中。

`ctx.huaTools.get(name, agent)` 和 `list(agent)` 读取 Harness 当前根注册表中对该 Agent 可见的入口，省略 Agent 时读取全局入口。门控检查执行链捕获的定义。环境包装器未复制 `hua` 时，查询和审批均沿 `origin` 链读取元数据，列表保留包装后的工具名。

`assistantGeneration` 在费用审批前核对画布默认值和用户指定的差异。画布未设默认值时保留节点指定的模型，缺少模型才请用户选择。`generationDetails` 从已校验的任务参数中提取审批所需的模型、分辨率、画幅、数量和时长。

同一会话中，并发的同一工具调用 ID 只有首个执行能申请审批、预留预算和提交。收到该执行的工具结果后释放占用。spend 工具可通过 `replay` 在估价前核对已受理的持久任务。命中时仅执行绑定到本次调用的结果读取函数，跳过审批和预算预留。未命中时仍需审批策略放行。

`@hua/agent-kit` 在 `tools/pre-execute` 中估价，并要求 `huaSpendPolicy` 为本次调用返回放行结论；缺少策略、策略拒绝或策略在调用中卸载时，执行 guard 都会拒绝 spend 调用。`@hua/policy` 提供该策略，负责预算决策、审批交互与审计事件。`generationQuote` 按 Host 为本次调用选择的模式询价。直接生成设置了预算时，工具核对输入和账号后通过 `refreshBudget` 更新预留。仅 `true` 表示放行。`approval-denied` 和 `budget-exceeded` 分别向模型说明用户拒绝和预算不足，其他未获批准的调用返回 `HUA_SPEND_NOT_APPROVED`。全局与 preset 作用域同时装配 agent-kit 时，同一次工具执行只使用一个策略结论。每个 spend 工具提供 `estimate` 和 `approvalDetails`，后者从估价使用的输入中返回审批卡片所需的目标、模型和额度来源。

后台任务模块用 `ctx.huaTools.registerTask(kind, handler)` 登记。当前作用域有登记时提供 `check_task`（只读）和 `cancel_task`（草稿操作）。参数 `taskId` 接受任务 ID、运行 ID，也可用本会话提交回执中的 jobId。模块在查询和取消前核对当前权限，未命中返回 undefined，操作失败直接报告。回执统一提供 taskId、kind、status、progress、cost、resultIds 和可选的 errorCode。cost.amount 只计已记录金额，reference 表示账本参考金额，unknownSpend 表示仍有未核实费用，估价单列。历史卡片仍按原有元数据回放。

助手按画布设置补齐本次要生成的节点，在报价前核对所选模型、画幅差异和素材对应的时长限制，不改写原节点。

Host 在工具准备输入前固定本次调用是否需要报价。只有会话策略可允许免报价提交，工具参数不提供该字段。

报价目标按画布快照保存节点名和重名序号。缩略图优先采用报价草稿中的首帧或其他图片、视频。首次生成没有可用输入时可显示节点选中的产物。重试只读取失败任务的草稿。
