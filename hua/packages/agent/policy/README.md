# @hua/policy

权限菜单的「生成前问我」和「直接生成」按会话保存为 `hua/generation-permission`，不影响程序和文件权限。生成确认独立于会话的沙箱预设，仍遵守部署级禁止询问的配置。切回询问会撤销同类授权。达到用户设置的上限时，提示调整预算，本次不提交。文字与视觉分析只核对预算，不申请生成授权。

后台工具登记运行后，按会话、工具和原请求键接管派发中的预留。付费链按运行 ID 扣除已经入账的调用金额，终态释放剩余额度。未决的调用继续预留。

Host 加载 `@hua/policy` 时需要 `huaDb`、`huaUsage`、`huaTools` 、`approval` 和 `sessionProjections`。插件提供 `huaSpendPolicy`，由 `@hua/agent-kit` 在调用工具前使用。spend 工具按经过 schema 校验的参数估价，再按实时设置、已入账用量和在途预留决定放行、拒绝或通过 `ctx.approval.request()` 请求用户确认。agent-kit 会拒绝没有策略放行结论的 spend 调用。

审批请求的说明包括动作、目标、模型、影响价格的规格、估算金额、当前币种本会话已用金额和额度来源，供 interaction answerer 展示。每次策略请求和结果都会写入 `hua/approval` Session 事件，包含相同的调用 ID、估价、当前币种本会话已用金额（`sessionSpent`）和额度来源，以及预算决策与可用的用户结论。用户明确拒绝时返回 `HUA_POLICY_APPROVAL_DENIED` 并提示模型不要自动重试。用户批准后会重新读取完整的工具输入快照、最新报价、额度来源和会话用量。原报价过期本身不使审批失效，只触发免费重新询价；输入或来源变化时拒绝派发，云端新报价还核对未过自身有效期、账号、环境、计量项、规格与价格版本一致且金额不高于获批上限（任一项变化、金额上涨或询价失败时拒绝派发），等待期间新增费用使获批上限超预算时以 `HUA_POLICY_BUDGET_EXCEEDED` 拒绝，并在结果事件记录最终已用金额与预算决策。事件另存规格和报价时的目标画布 ID，云端报价附价格版本和截止时间，不含账号 ID 与环境。该事件用于恢复后的审计，不包含完整工具参数或凭据。

`ctx.huaPolicy.hasSessionBudget()` 供写作链判断缺价时是否需要补价。

`ctx.huaPolicy.evaluate(session, tool, estimate)` 按 `session.id` 查询最新用量，并读取 Host 设置中的三个实时字段。查询本身不占用额度。自动放行与人工批准后的复核均在 Host 同一同步调用中检查已入账费用、在途预留和本次估价，并在放行前预留。审批事件的 `sessionSpent` 仍只表示已入账金额。

直接生成设置了预算时，按最新估价同步替换本次调用的预留，保留其他在途调用的金额。价格或版本变化不触发审批，超限提示用户调整预算并停止提交。

派发中的估价按工具执行实例保留。TSK 创建任务或将助手获批的重试重新入队后，按会话、币种和调用 ID 逐项将预留交给持久任务。`flow_run` 接受时，Flows 随运行持久化逐节点预留，排队和等待派生的成员在工具返回及重启后仍占用预算。写审批记录失败或收到 `tools/result` 时只释放尚未交给流程或任务的临时预留。每次决策都从 SQLite 读取未入账的任务估价，重启后同样生效。未计费的失败、取消或跳过释放预留，成功回执入账前保留待结算金额，入账后只算实收，结果未知时继续预留。

用户选择「本会话内同意同类操作」后，客户端通过同一条 `approval/request` 瀑布流通道（经 Gateway `$events/result`）返回 `'allowed-session'`。策略前置监听器仅对当前待审批的 spend 请求识别该结果并转换为 `'allowed-once'` 交回 `ApprovalService`，已转交或断开的投递会被 Gateway 忽略且无法结算审批；只有在该请求通过审批后复核且 `hua/approval` 结果事件成功写入后才调用 `ctx.huaPolicy.grant(session, tool)`。非 spend 审批收到 `'allowed-session'` 会由 `ApprovalService` 归并为 `'unavailable'`（默认拒绝）。取消、转交、断开、提交失败或超时不会留下授权。调用 `revoke(session, tool)` 撤销。恢复或派生的会话不继承授权。单次批准只对当次已估价的调用有效，不能写入同类授权。每次调用仍需重新估价，确认后再次核对报价和额度来源。

`@hua/agent-kit` 的 spend 元数据必须提供 `estimate(args, exec)` 和 `approvalDetails(args, exec)`。详情回调根据估价使用的输入返回审批卡所需的目标、模型和额度来源。策略在等待用户回复前复制估价和详情，避免后续原地修改覆盖审批依据。生图详情中的输入摘要仅用于本次调用的比较，不写入会话。估价或详情读取失败时策略停止派发。

`decideSpend(config, estimate, usage, granted)` 评估单次 spend 调用。传入经 `Config` 校验的用户设置、本次估价、当前会话的 `@hua/usage` 汇总和同类授权状态。只有 `allow` 可以执行，`require_approval` 需要用户确认。

| 设置 | 默认值 | 行为 |
| --- | --- | --- |
| `autonomy` | `ask_every_time` | 新会话仅 `full_auto` 默认为直接生成，`ask_every_time` 与旧配置 `auto_within_budget` 均为生成前询问。菜单与调用共用此默认值。 |
| `singleCallThreshold` | 1 | 兼容旧配置，不再根据金额自动切换生成权限。 |
| `sessionBudget` | `unlimited`（不设上限） | 会话预算按币种独立累加：仅累加与本次估价同币种的已入账费用、在途预留并与该币种上限比较，其他币种费用不影响本次决策且不做汇率换算。已用尽或本次估价超过剩余额度时返回 `deny_budget` 和 `HUA_POLICY_BUDGET_EXCEEDED`。按币种配置时使用 `USD`、`CNY` 与云端额度 `HUA_CREDIT` 三个上限，未配置上限的币种按缺少配置拒绝放行。 |

单次阈值和预算使用估价币种，支持非负金额和最多六位小数。所有自主度和同类授权都遵守对应币种的预算上限。合计同币种各计量项的 `costRef`，同一组的 `byModel` 明细不重复计费。未计价的零费用行不影响预算。非零费用缺少币种或金额异常时抛出 `PolicyError`，未配置该币种预算上限时同样抛出 `PolicyError`，调用方须停止派发。

审批请求和结论保留相同的报价目标快照，关联仍使用原调用和目标编号。
