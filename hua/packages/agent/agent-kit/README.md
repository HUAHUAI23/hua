# @hua/agent-kit

Host 插件提供 Hua 工具声明、元数据查询和花费审批入口。工具插件声明 `inject: ['tools', 'huaTools']`，用 `ctx.huaTools.register(defineHuaTool({ ...definition, hua }))` 注册。返回的 disposer 和插件卸载都会同时移除工具与元数据。按 Agent 注册时使用该 Agent 的上下文。

`hua` 声明 `sideEffect`（read、draft、spend）、`kind`（instant、job）、可选的 `requires` 与 `produces`。spend 必须提供 `estimate(args, exec)`，参数按工具的 parameters 校验。输出渲染器可用 `huaToolText(summary)` 只返回公开摘要，卡片字段单独放在 presentationMeta 中。

`ctx.huaTools.get(name, agent)` 和 `list(agent)` 读取 Harness 当前根注册表中对该 Agent 可见的入口，省略 Agent 时读取全局入口。嵌套调用的门控直接检查执行链捕获的定义，避免同名工具互相覆盖审批要求。

M1 不提供审批策略，所有 spend 调用均拒绝，包括 mock。将来由策略插件通过 `ctx.provide('huaSpendPolicy', { approve })` 提供单次审批。`HuaSpendPolicy.approve(exec, estimate)` 接收当前执行信息和估价，只有明确批准且策略仍然挂载时，调用才能继续。估价或审批期间取消调用会返回 `ABORTED_BEFORE_DISPATCH`。策略异常或缺失返回 `HUA_SPEND_NOT_APPROVED`，其他监听器的拒绝或取消仍然有效。自主度、预算和审批记录由后续策略插件负责。
