# @hua/tool-media

Host 插件通过 `ctx.huaTools` 注册只读、即时的 `media_view`。调用方提供已导入、当前 Host 可读的 `mediaId`（UUIDv7）。工具遵守 Host 工具策略，仅经 MED 读取媒体，不接受路径或 URL。

## Model Experience

- 静态图片只传 `mediaId`。例如 `media_view({"mediaId":"018f2f4e-7a50-7cc0-8a13-000000000001"})` 返回媒体 ID、原始 MIME、宽高和一个图片块。
- 视频另传非空的 `frameTimesMs`。例如 `media_view({"mediaId":"018f2f4e-7a50-7cc0-8a13-000000000002","frameTimesMs":[0,1250]})` 返回视频信息、时长、时间点和按请求顺序排列的图片块。每个时间点都是从 0 起、小于视频时长的整数毫秒。只选需要核对的画面，每帧占用一个图片块。

当前模型须明确声明支持图片输入。否则工具在访问媒体前返回 `HUA_MEDIA_MODALITY_UNSUPPORTED`，可切换视觉模型或请用户描述画面。媒体不存在或已删除时返回 `HUA_MEDIA_NOT_FOUND`，请核对 ID 或重新导入。时间越界时按 `HUA_MEDIA_INVALID_ARGS` 返回的范围调整。抽帧或附件保存失败时不返回部分画面。

## 持久化与展示

工具通过 `ctx.mediaStore.get/open` 读取静态图片。视频通过 `ctx.mediaStore.get` 读取元数据，再由 `ctx.mediaDerive.derive` 按指定时间抽帧。帧数受 MED 与附件服务的数量限制，视频时长与抽帧总字节数受 MED 限制。工具将同一次请求的图片一起交给 `ctx.attachments.saveImages` 校验、规范化并保存。成功后 `tool/result` 记录每个 `{ type: 'image', attachment: ImageAttachmentRef }`。清除派生缓存后重开 Session，模型适配器直接读取附件，无需再次访问原件或抽帧。

`presentationMeta` 使用 `hua.media-view.v1`。卡片通过 `thumbnail` 中的 `mediaId` 和 `variant: 'thumb'` 重新生成缩略图地址。视频的 `frames` 记录每帧的 `timeMs`、同批次的 `derivationId`、从 0 开始的批内 `index` 和 `attachmentId`。静态图片的 `durationMs` 为 `null`，`frames` 为空数组。工具结果和卡片元数据均不含图片编码、文件路径或临时 URL。
