# @hua/tool-compose

Host 插件注册 `compose_final_cut`、`compose_status` 和 `compose_cancel`。提交从当前 Agent 会话绑定画布取得项目范围，先由 `composePlanner.plan` 固定已选镜头版本，再以 `ctx.compose` 创建本地免费任务，并由 `localTasks` 关联会话 Job。工具不接受导出路径。

模型只收到任务 ID、状态和固定摘要。状态与取消操作只允许访问当前 Agent 会话发起的任务。工具结果卡片只依赖 Session 已记录的 `tool/result` 元数据，历史回放不会查询任务服务或重启合成。
