# @hua/tool-media

Host 插件通过 `ctx.huaTools` 注册只读、即时的 `media_view`。调用方传入已导入图片的 `mediaId`（UUIDv7）。`frameTimesMs` 为视频帧预留，当前仅支持静态图片，应省略此参数。

## Model Experience

例如，调用 `media_view({"mediaId":"018f2f4e-7a50-7cc0-8a13-000000000001"})` 后，模型会在同一条工具结果中收到媒体 ID、原始 MIME、宽高和一个图片块。需要查看画面细节时使用此工具。只需要知道图片 ID 时，无需把图片加入上下文。

当前模型须明确声明支持图片输入。否则工具在读取原件前返回 `HUA_MEDIA_MODALITY_UNSUPPORTED`，可切换视觉模型或请用户描述图片。媒体不存在或已删除时返回 `HUA_MEDIA_NOT_FOUND`，请核对 ID 或重新导入。失败时不能声称看过图片。

## 持久化与展示

工具通过 `ctx.mediaStore.get/open` 读取图片，按附件服务的 MIME 与字节限制预检，再由 `ctx.attachments.saveImages` 校验、规范化并保存。成功后 `tool/result` 记录 `{ type: 'image', attachment: ImageAttachmentRef }`。重开 Session 时，模型适配器直接通过附件引用读取请求图片，无需再次访问原始媒体。共享附件的保留由 Host 的附件服务管理。

`presentationMeta` 使用 `hua.media-view.v1`。图片卡片通过 `thumbnail` 中的 `mediaId` 和 `variant: 'thumb'` 重新生成缩略图地址，原件信息保存在 `mediaId`、`mime`、`width`、`height` 中。静态图片的 `durationMs` 为 `null`，`frames` 为空数组。工具结果和卡片元数据均不含图片编码、文件路径或临时 URL。
