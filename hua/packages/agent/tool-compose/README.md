# @hua/tool-compose

Host 提供 `composePlanner`、`compose` 和 `localTasks` 后，插件在当前 Agent 作用域注册合成工具并登记后台任务。提交和取消标为 `draft`，查询标为 `read`。助手用 `list_canvases` 和 `open_canvas` 选择目标项目画布。项目无法从对话和现有画布确定时才询问用户，查询和取消限该会话发起的合成任务和当前项目的手动合成任务。

`compose_final_cut` 用 `composePlanner.plan` 读取当前选版，默认按分镜顺序合成，也可指定 `shotIds` 和 `requireConfirmedSeams`。提供 `edl` 时，逐段核对媒体 ID 和顺序，保留裁剪、原声、转场、配乐、字幕与输出画幅。工具不接受导出路径。由 `ctx.compose.create` 按 `sessionId:callId` 幂等提交，再由 `localTasks.attachJob` 关联会话 Job。关联失败时用返回的任务 ID 调用 `check_task`，切勿重新提交。

查询和取消先按任务 ID 与发起会话查找原项目，切换操作画布不影响已提交任务。`check_task` 返回当前阶段、计数、时长和结果媒体 ID 或错误位置。`cancel_task` 返回取消请求后的状态，已结束任务保持原状态。任务不存在、由其他会话发起或手动任务不在当前项目时，两个工具均返回 `HUA_TASK_NOT_FOUND`，不向合成服务查询或发送取消请求。卡片只读 Session 的 `tool/result` 元数据，历史回放不查询任务服务或重启合成。

`read_cut` 返回分镜序号、镜头 ID、节点和选版媒体以及可编辑的 `draft`。用 `check_cut` 预检当前选版或将草稿作为 `edl` 传入，返回时长（毫秒）和所需字节。两者均只读，问题列表中的 index 从 0 开始，shotIndex 是分镜中的镜号。

`export_movie` 使用与查询相同的任务范围。提供成功任务的 `taskId` 和会话可写的 `directory`，工具以任务 ID 新建 MP4，返回相对路径。已有文件保持不变。
