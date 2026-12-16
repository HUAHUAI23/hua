# @hua/attachments-media

图片附件沿用 Harness 的 `ImageAttachmentRef`。输入支持 PNG、JPEG、WebP 和 GIF。服务复用 `prepareImageFile` 完整解码、校验声明类型、清理显示名并规范化图片。附件 ID 是规范化字节的 `sha256:<小写十六进制摘要>`。

单图和消息限制、规范化目标及解码并发上限使用 Harness 的默认值，可通过 [Config](src/admission.ts) 调整。源图超过限制时拒绝写入。规范化字节数是编码目标，缩小时引用保留原始尺寸。
