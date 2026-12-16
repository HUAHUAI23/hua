# @hua/attachments-media

图片附件沿用 Harness 的 `ImageAttachmentRef`。输入支持 PNG、JPEG、WebP 和 GIF。服务复用 `prepareImageFile` 完整解码、校验声明类型、清理显示名并规范化图片。附件 ID 是规范化字节的 `sha256:<小写十六进制摘要>`。

单图和消息限制、规范化目标及解码并发上限使用 Harness 的默认值，可通过 [Config](src/admission.ts) 调整。源图超过限制时拒绝写入。规范化字节数是编码目标，缩小时引用保留原始尺寸。

在 `@hua/db` 与 `@hua/media-store` 之后挂载本包的默认导出，作为唯一的 `ctx.attachments`。本包只提供光栅图片存取，普通文件与模型请求变体沿用 `AttachmentStore` 的默认行为。

整批图片校验通过后才开始写入。相同的规范化内容在批内只提交一次，跨批及与其他用途的去重交给 `mediaStore.importStream`。导入用途为 `chat_attachment`，复用已有对象时保留其最初用途。保存失败不会返回部分引用。

本地 `attachment_images` 表只保存附件 ID 与媒体对象 ID 的对应关系和时间戳。索引与 `chat_attachment` 类型的 `media_refs` 引用及其备份队列记录同事务提交。升级时将已有的本机图片引用转为可备份引用。原 Session、fork 和恢复的 Session 按附件 ID 共享引用。删除单个 Session 不释放引用，须等明确的附件释放信号。冷恢复按附件 ID 查到媒体 ID 后直接调用 `mediaStore.open`，核对摘要、类型、字节数和尺寸，无需重新导入或派生。
