# @hua/tool-generate

Host 插件通过 `@hua/agent-kit` 注册 `generate_image`，依赖 `canvas`、`generation` 和 `genTasks`。与当前画布生图操作一致，任务使用 BYOK，不跨来源切换。M1 默认没有 `huaSpendPolicy`，包括 mock 在内的花费调用都会被拒绝。

## Model Experience

仅在用户明确要求生成或重新生成图片时调用。用 `canvas_read` 查找当前会话中已配置模型、提示词和参数的生图节点，仅传 `{ nodeId }`。缺少节点或配置无效时，根据错误码刷新画布或修正节点。缺少审批、被拒绝或超出预算时停止，不自动重试。

工具用 `generation.fromCanvasNode` 读取节点，调用 `validate` 和 `estimate` 估价。审批后再次核对画布、草稿、模型配置和费用，变化时需要重新审批。通过后以 `<sessionId>:<callId>` 创建任务并关联到发起会话的 job。创建前取消会中止提交，创建后如需取消请在任务界面操作。

调用立即返回 `{ taskId, jobId, status, summary }` 并结束回合，模型正文只显示任务 ID、状态和摘要。若状态为 `unknown` 或无法确认提交结果，请用户在任务界面核实，避免重复扣费。关联 job 失败时使用已返回的任务 ID 查询。

Session 的 `tool/result` 保存 `hua.generate-image.v1` 卡片数据，包括任务与 job ID、画布与节点 ID、模型展示名、估价金额和币种、状态以及已有输出媒体 ID。回放直接使用记录，不重新提交。提示词、凭据、厂商 URL 和媒体字节均不进入卡片。
