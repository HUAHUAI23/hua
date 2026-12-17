# @hua/compose

[成片合成规格](../../../docs/modules/CMP.md)的 Host 服务定义。工具和工作台通过 `ctx.compose` 调用 `validate`、`create`、`get`、`list` 和 `cancel`。任务归属项目，TSK 为本地任务分配 `ComposeTaskId`。

`EditListSchema` 解析外部及持久化的 EDL v1。清单含单视频轨、附加混音、纯文本字幕和横版或竖版 30 fps MP4 规格。时间单位为毫秒。素材仅以媒体 ID 引用，字幕保留换行，渲染时仍需作为数据转义。`placeClips` 按每段指向下一段的叠化时长放置片段，帧数按累计时间边界取整。预检负责检查源时长、项目权限、编码能力与峰值空间。

同项目、同提交键只接受同一发起者和同一清单的重放。重放返回原任务的当前快照，失败或取消后重做须换键。调用方按 `ComposeError.code` 处理失败，底层原因仅供 Host 诊断。

## 契约测试

`createFakeCompose({ media, estimateBytes })` 创建独立的内存服务。夹具通过 `media` 提供项目内可读原件的类型和时长，通过 `estimateBytes` 提供空间估算或抛出能力、空间错误。fake 不读取真实文件，也不执行编码或持久化。

`tests/contract.ts` 导出 `composeContract`。每个用例需要两个素材互不可见的项目、各自的清单和可控执行器。参见 `tests/fake.spec.ts`，用 `start` 控制出队，用 `finish` 控制资源释放与结果提交，以复现取消和成功提交的两种顺序。
