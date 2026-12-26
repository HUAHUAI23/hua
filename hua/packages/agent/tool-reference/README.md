# @hua/tool-reference

Host 只装配一次 `@hua/tool-reference/host`。它登记本地存储，启动时对账未结束的运行，在异步作业中保留发起会话和调用 ID。每次访问重新核对会话画布及项目。原片必须是同域画布中已上传的视频或视频生成结果。不能靠传入媒体 ID 扩大访问范围。

Host 的 `routes` 数组保留为显式覆盖（逐项设置 `provider`、`model`、`maxFrames`、`maxOutputTokens`、`tokensPerFrame`、`messageOverheadTokens`、`currency`、`inputPerMillion` 和 `outputPerMillion`）。未命中 `routes` 时，统一通过 `@hua/connections` 解析 `provider/model` 的单价（用户本机保存价格优先于内置目录非零价格）、`ctx.llm.resolveModelInfo` 的视觉模态与上下文/输出上限，结合经校验的默认抽帧与每帧 token 预算计价；缺价时只记 token，缺少上限时拒绝外发并附带模型标识 `details.model`。

在通用 Agent 中注册 `@hua/tool-reference`。先 `reference_attach` 绑定分镜，`reference_sample` 本地采样。`reference_analyze` 与对话一样无需花费审批。Host 用 Session ID 和调用 ID 生成请求键，核对采样、报价、外发内容和额度来源后提交。将 runId 传入 taskId，用 `check_task` 查询或用 `cancel_task` 取消，按已确认金额显示用量。

`reference_read` 无参数列出绑定，传绑定 ID 读取分镜，另传运行 ID 查看候选。每页最多五镜，长字段用 `truncated` 标记，按 `shotId` 读取完整一镜。`reference_save` 校验版本并一次写入编辑，`reference_detach` 解除绑定并保留分镜。

Host 登记运行时保存发起会话、模型和额度来源。每批外发前仍核对原片权限。运行结束或启动对账时，按运行 ID 将已确认用量一次计入原会话预算，包含撤权或作业中断前已完成的批次，以及已发送但输出无法解析的批次。失败批次的缺口以 Host 保存的时间和批号为准。
