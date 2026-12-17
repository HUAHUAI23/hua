# @hua/compose

[成片合成规格](../../../docs/modules/CMP.md)的 Host 服务定义。工具和工作台通过 `ctx.compose` 调用 `validate`、`create`、`get`、`list` 和 `cancel`。任务归属项目，TSK 为本地任务分配 `ComposeTaskId`。

`EditListSchema` 解析外部及持久化的 EDL v1。清单含单视频轨、附加混音、纯文本字幕和横版或竖版 30 fps MP4 规格。时间单位为毫秒。素材仅以媒体 ID 引用，字幕保留换行，渲染时仍需作为数据转义。预检负责检查源时长、项目权限、编码能力与剩余空间。

同项目、同提交键只接受同一发起者和同一清单的重放。重放返回原任务的当前快照，失败或取消后重做须换键。调用方按 `ComposeError.code` 处理失败，底层原因仅供 Host 诊断。
