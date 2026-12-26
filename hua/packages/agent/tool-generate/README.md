# @hua/tool-generate

Host 插件通过 `@hua/agent-kit` 注册 `generate_image` 和 `generate_video`，并为 `check_task` 和 `cancel_task` 登记生成任务，依赖 `canvas`、`generation`、`connections`、`flows` 和 `genTasks`。生成任务沿用画布解析的计费来源。缺少 `huaSpendPolicy`，包括 mock 在内的花费调用都会被拒绝。

## Model Experience

仅在用户明确要求生成或重新生成图片、视频时调用。用 `canvas_read` 查找当前会话中已配置模型、提示词和参数的生图或视频生成节点，仅传 `{ nodeId }`。视频模型必须支持异步任务。缺少节点或配置无效时，根据错误码刷新画布或修正节点。缺少审批、被拒绝或超出预算时停止，不自动重试。

工具用 FLW 的 `resolveNodeTaskInput` 解析节点和参考媒体，调用 `validate` 和 `estimate` 估价。每次生图调用在 Host 内存中绑定会话、画布、节点和首次报价。输入身份（草稿、完整 `ValidatedGeneration` 与来源）与获批费用上限分别核对，任务持久化含获批上限估价的摘要，首次调度或重启恢复时在调用厂商前再次核对。输入或计价条件变化、费用上涨时停止提交，需发起新调用并重新审批。通过后以 Agent 会话和调用 ID 为发起人，通过 `flows.run` 单节点运行，从该次运行读取任务并关联到发起会话的 job。同一调用重入时复用已有任务。仅 FLW 在成功时追加 `mediaView.versions`，失败时记录节点错误并保留已有版本。创建前取消会中止提交，创建后使用 `cancel_task` 或任务界面显式取消。

视频续写会先等待上游尾帧提取和导入。FLW 在创建运行前核对上游所选视频、媒体输入、节点参数、计费来源和估价。变化时返回 `HUA_SPEND_NOT_APPROVED`，需要重新审批。

估价使用 `ctx.generation.quote`。云端来源按账号免费询价，规格取自实际提交的参数，与来源、模型和价格一起进入审批摘要。原报价过期只触发免费重新询价；提交前重新询价，账号、环境、模型、参数、输入、规格与价格版本未变且金额不高于获批金额时沿用原审批（临时降价时任务仍保留获批金额上限），任一项变化或金额上涨时返回 `HUA_SPEND_NOT_APPROVED`。未登录、没有价格或询价失败时返回对应错误码和处理方式，不改用自备密钥。

任务绑定并关联 job 后立即返回 `{ taskId, jobId, status, summary }` 并结束回合，无需等待厂商生成完成。模型正文只显示任务 ID、状态和摘要。若状态为 `unknown` 或无法确认提交结果，请用户在任务界面核实，避免重复扣费。`check_task` 仅查询当前 Agent 会话发起的任务，返回状态摘要与已保存媒体 ID。`cancel_task` 仅取消当前会话发起的任务，并返回取消后的状态。关联 job 失败时使用已返回的任务 ID 查询。

Session 的 `tool/result` 保存 `hua.generate-image.v1` 或 `hua.generate-video.v1` 卡片数据，包括任务与 job ID、画布与节点 ID、模型展示名、估价金额和币种、状态以及已有输出媒体 ID。回放直接使用记录，不重新提交。任务摘要仅投影任务 ID、状态、模型、时间、估价、错误码和输出媒体 ID，不返回连接 ID、提交令牌、厂商任务 ID、厂商 URL、提示词、凭据或媒体字节。

真实模式下，Seedance 的本地参考视频在费用审批前拒绝。提示中说明厂商要求公网 HTTPS 地址，不上传本地视频。
