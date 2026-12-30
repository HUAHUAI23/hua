# @hua/tool-compose

Host 提供 `composePlanner`、`compose` 和 `localTasks` 后，插件在当前 Agent 作用域注册合成工具并登记后台任务。提交和取消标为 `draft`，查询标为 `read`。助手用 `list_canvases` 和 `open_canvas` 选择目标画布。画布无法从对话和现有画布确定时才询问用户，查询和取消限该会话发起的合成任务和当前项目或独立画布的手动合成任务。

`read_cut`、`check_cut` 和 `compose_final_cut` 在独立画布默认直接选片，项目画布可传 `fromCanvas: true`。清单列出上传视频和生视频节点的有效版本，提交可选取其中的片段并排序。指定镜号或要求确认接缝时须走分镜规划。

项目画布的 `compose_final_cut` 用 `composePlanner.plan` 读取当前选版，默认按分镜顺序合成，也可指定 `shotIds` 和 `requireConfirmedSeams`。提供 `edl` 时，逐段核对媒体 ID 和顺序，保留裁剪、原声、转场、配乐、字幕与输出画幅。工具不接受导出路径。由 `ctx.compose.create` 按 `sessionId:callId` 幂等提交，再由 `localTasks.attachJob` 关联会话 Job。关联失败时用返回的任务 ID 调用 `check_task`，切勿重新提交。

查询和取消先按任务 ID 与发起会话查找原归属，切换操作画布不影响已提交任务。`check_task` 返回当前阶段、计数、时长和结果媒体 ID 或错误位置。`cancel_task` 返回取消请求后的状态，已结束任务保持原状态。任务不存在、由其他会话发起或手动任务不在当前作用域时，两个工具均返回 `HUA_TASK_NOT_FOUND`，不向合成服务查询或发送取消请求。卡片只读 Session 的 `tool/result` 元数据，历史回放不查询任务服务或重启合成。

`read_cut` 返回分镜序号、镜头 ID、节点和选版媒体以及可编辑的 `draft`。用 `check_cut` 预检当前选版或将草稿作为 `edl` 传入，返回时长（毫秒）和所需字节。两者均只读，问题列表中的 index 从 0 开始，shotIndex 是分镜中的镜号。

`export_movie` 使用与查询相同的任务范围。提供成功任务的 `taskId` 和会话可写的 `directory`，工具按来源画布标题新建 MP4，缺少标题时使用片段标题或「成片」。同名时追加序号，返回实际保存的相对路径。

提交时按媒体和 `nodeId` 核对所选片段，多个节点共用媒体时保留选片序号。按任务导出沿用提交时的来源画布，无法确认时省略画布信息。

`export_cut_materials` 与手动成片页「导出剪辑素材」共用 `@hua/compose` 的 `exportComposeMaterials` 服务，按任务 `taskId`、传入 `edl` 或当前画布选版，把按顺序编号的视频、配乐、字幕（`subtitles.srt`）与清单（`manifest.json`）写出到会话允许目录，不覆盖已有文件；未接入剪映扩展时说明当前交付的是素材包并指向使用手册「插件与技能 → 技能与 MCP」。
