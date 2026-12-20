# @hua/tool-compose

Host 提供 `composePlanner`、`compose` 和 `localTasks` 后，插件在当前 Agent 作用域注册三个本地免费工具。提交和取消标为 `draft`，查询标为 `read`。项目来自当前 Agent 会话绑定的画布，查询和取消仅限该会话发起的合成任务。

`compose_final_cut` 用 `composePlanner.plan` 读取当前选版，默认按分镜顺序合成，也可指定 `shotIds` 和 `requireConfirmedSeams`。提供 `edl` 时，逐段核对媒体 ID 和顺序，保留裁剪、原声、转场、配乐、字幕与输出画幅。工具不接受导出路径。由 `ctx.compose.create` 按 `sessionId:callId` 幂等提交，再由 `localTasks.attachJob` 关联会话 Job。关联失败时用返回的任务 ID 调用 `compose_status`，切勿重新提交。

`compose_status` 返回当前阶段、计数、时长和结果媒体 ID 或错误位置。`compose_cancel` 返回取消请求后的状态，已结束任务保持原状态。任务不存在或并非当前会话发起时，两个工具均返回 `HUA_COMPOSE_NOT_FOUND`，不向合成服务查询或发送取消请求。卡片只读 Session 的 `tool/result` 元数据，历史回放不查询任务服务或重启合成。
