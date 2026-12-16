# @hua/agent-wake

Host 使用 `gen_task_deliveries` 保存通知进度。每次按会话批量领取，租约令牌只属于这次领取。过期后其他 Host 可接管，原持有人的确认无法覆盖新收据状态。

消息来源 `hua-task-notice` 的 `notices` 数组记录每个任务 ID 和状态版本，供 Session 重放去重。正文不包含收据键。
