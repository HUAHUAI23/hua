# @hua/agent-wake

插件通过 `ctx.genTasks.deliveryReceipts(leaseMs)` 读取和更新生成与成片合成任务的通知进度。每次按会话批量领取，租约令牌只属于这次领取。过期后其他 Host 可接管，原持有人的确认无法覆盖新收据状态。

消息来源 `hua-task-notice` 的 `notices` 数组记录每个任务 ID 和状态版本，合成任务附带 `kind: compose` 和项目 ID。按任务种类、ID 和版本在 Session 日志中去重，旧记录缺省为生成任务。合成通知按项目回查并核对发起 Session 和终态版本。仅单项确认成功时，来源的 completed 字段标明图片、视频或成片合成。批量和未确认成功的通知显示后台任务状态更新。正文不包含收据键。核对会话与任务版本后，通过发起 Agent 的 `hua/task/describe-result` 获取工具摘要和结构化结果。匹配的结果写入对应通知的 `result`，未匹配的任务保留通用通知。已记录实际服务的生成任务在正文和 `result.serviceName` 中报告该服务。

启动和订阅建立后各扫描一次，后续由 `hua/task/settled` 和 `hua/task/local-settled` 触发。配置 `leaseMs` 默认 60 秒，`retryMs` 默认 30 秒，用于其他进程占用 Session 写入权时的重查。未到期的租约在到期时自动复查。`liveOnly` 默认关闭，开启后只投递给本进程已打开的会话，不恢复其他会话，用于命令行的一次性任务。

插件通过 `sessionController` 恢复会话，检查收件箱入队事件和用户消息，合并剩余通知。空闲时调用 `followup`，运行时调用 `inject`。只有 Session 刷盘确认后才完成收据。未确认的收据保留为 `unknown`，下次扫描时重新检查日志。

若整批通知都已入过队，且空闲 Agent 的当前收件箱仍有本批通知，插件复用其中一条消息及其原 ID 唤醒 Agent。已消费或已撤回的通知不会重新投递。

插件等待已绑定的 `hua-generation` 和 `hua-compose` Job 结算，`ToolJobs` 因此跳过通用通知。模型只接收带收据键的任务通知。其他类型的 Job 仍由 `ToolJobs` 通知。

工作台冷启动核对后，插件按原会话合并尚未确认的助手写作通知。已由 Job 正常结算或已在会话日志中投递的运行不会重新发送。补发消息的来源为 `hua-writing-notice`，包含运行 ID，正文仅报告恢复状态并提示使用 `check_task` 核对。采纳尚无回执时，恢复状态与 `check_task` 一致，显示为 `unknown`。会话刷盘确认后只清除已核对的记录。单条链查询失败时保留该条，继续处理同会话其余通知。会话不可用时保留到下次启动。`liveOnly` 同样适用于写作。
