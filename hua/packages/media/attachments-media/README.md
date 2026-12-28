# @hua/attachments-media

本包提供唯一的 `ctx.attachments` Host provider。图片复用 Harness 的 `ImageAttachmentRef` 与图片规范化流程。视频、音频、纯文本、Markdown 和 PDF 使用 `saveMedia()` 导入 `mediaStore`，返回含稳定 `MediaObjectId` 的 `MediaAttachmentRef`。图片与其他媒体原件由 `chat_attachment` 备份引用保护，使用者不得保存本地路径或自行复制媒体字节。

`ctx.mediaAttachments.saveMedia()` 限制单个原件字节数，并由媒体库探测格式与时长。文本在导入时校验 UTF-8 并拒绝 NUL 字节。视频和音频超过各自配置的时长上限时，在发布原件、写入索引和发出导入事件前返回 `HUA_MEDIA_DURATION_LIMIT`。`ctx.mediaAttachments.toModelInput()` 转换媒体引用。支持的原件类型为 MP4/WebM 视频、MP3/WAV/MP4/Ogg 音频、纯文本、Markdown 和 PDF。

桌面端上传的非图片媒体通过 `promptMedia.stage` 限量接收。Host 只向草稿返回原件摘要和当前 Session 的回执，发送时按选中的模型转换。整条消息进入收件箱后才为视频登记会话引用，供参考片工具核对原片权限。转换、整条消息校验或投递失败时保留回执供重试，不影响已有引用。Session 的用户消息保存转换后的文本及图片引用，恢复历史时无需再次抽帧或提取文本。

`toModelInput()` 按模型声明的输入模态生成有序内容块。图片只在模型声明支持图片时直传。视频在时长范围内按 `videoFrameIntervalMs` 和 `maxVideoFrames` 确定采样点，并以持久化图片块及媒体 ID、时长和帧时间说明组成输入；不支持图片时只返回带媒体引用的元数据。音频始终返回名称、格式、时长和媒体 ID，不发送原始音频。纯文本与 Markdown 按 `maxDocumentTokens` 的固定字符预算截断，并附截断提示。PDF 只返回元数据和媒体引用，本包不解析 PDF。

图片限制继承 Harness provider 配置。视频、音频字节上限、时长上限、帧数、帧间隔和文档文本预算均通过本包的 `Config` 校验。媒体帧仍受 `mediaStore` 的抽帧时长、帧总数和总字节限制。

模型请求按路由指定的尺寸和硬字节上限生成图片版本，沿用 Harness 的编码策略和 `DSH_HOME/cache/attachments` 缓存。请求转换和上传规范化共享 `imageCompressionConcurrency`。可配置 `requestImageMinShrinkFactor`（默认 1.1）和 `requestImageByteHeadroom`（默认 0.95）。

Session 恢复和事件读取保留原有图片引用。显式读取时先查媒体索引，索引中缺少引用时才在 `DSH_HOME/attachments/v1` 校验并读取旧 provider 保存的原件。旧原件留在原目录，读取不会将其导入媒体库。若原 provider 配置了自定义 `dshHome`，切换时应沿用该配置。

桌面端对话图片的上传校验、规范化、旧版原件校验和模型请求图片处理都使用[媒体库的受管解码队列](../media-store/README.md)。每次调用的排队与执行共用 `imageTimeoutMs`（默认 30 秒）。失败时保留附件错误码，不在 Host 内重试。

文本附件由接收成功的会话持有 `chat_attachment/text` 引用。`readText` 仅向该会话返回完整 UTF-8 原文，模型消息仍按预算投影。没有接收记录的旧附件不会凭消息里的媒体 ID 获得读取权限。
