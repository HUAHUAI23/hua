# @hua/tool-media

Host 插件通过 `ctx.huaTools` 注册 `media_view`、`canvas_import_media` 和 `canvas_export_media`。媒体导入与导出使用调用时选中的画布，保留会话目录与媒体访问限制。后两个工具在 Host 提供画布服务时才注册，让 Agent 程序产出的文件进入画布，也让画布上的媒体交给其他程序处理。

## `media_view`

`media_view` 只读、即时。调用方提供已导入、当前 Host 可读的 `mediaId`（UUIDv7）。工具遵守 Host 工具策略，仅经 MED 读取媒体，不接受路径或 URL。

### Model Experience

- 静态图片只传 `mediaId`。例如 `media_view({"mediaId":"018f2f4e-7a50-7cc0-8a13-000000000001"})` 返回媒体 ID、原始 MIME、宽高和一个图片块。
- 视频另传非空的 `frameTimesMs`。例如 `media_view({"mediaId":"018f2f4e-7a50-7cc0-8a13-000000000002","frameTimesMs":[0,1250]})` 返回视频信息、时长、时间点和按请求顺序排列的图片块。每个时间点都是从 0 起、小于视频时长的整数毫秒。只选需要核对的画面，每帧占用一个图片块。

当前模型须明确声明支持图片输入。否则工具在访问媒体前返回 `HUA_MEDIA_MODALITY_UNSUPPORTED`，可切换视觉模型或请用户描述画面。媒体不存在或已删除时返回 `HUA_MEDIA_NOT_FOUND`，请核对 ID 或重新导入。时间越界时按 `HUA_MEDIA_INVALID_ARGS` 返回的范围调整。抽帧或附件保存失败时不返回部分画面。

### 持久化与展示

工具通过 `ctx.mediaStore.get/open` 读取静态图片。视频通过 `ctx.mediaStore.get` 读取元数据，再由 `ctx.mediaDerive.derive` 按指定时间抽帧。帧数受 MED 与附件服务的数量限制，视频时长与抽帧总字节数受 MED 限制。工具将同一次请求的图片一起交给 `ctx.attachments.saveImages` 校验、规范化并保存。成功后 `tool/result` 记录每个 `{ type: 'image', attachment: ImageAttachmentRef }`。清除派生缓存后重开 Session，模型适配器直接读取附件，无需再次访问原件或抽帧。

`presentationMeta` 使用 `hua.media-view.v1`。卡片通过 `thumbnail` 中的 `mediaId` 和 `variant: 'thumb'` 重新生成缩略图地址。视频的 `frames` 记录每帧的 `timeMs`、同批次的 `derivationId`、从 0 开始的批内 `index` 和 `attachmentId`。静态图片的 `durationMs` 为 `null`，`frames` 为空数组。工具结果和卡片元数据均不含图片编码、文件路径或临时 URL。

## `canvas_import_media`

把会话允许目录内的图片、视频、音频文件导入为当前画布的上传节点。例如 `canvas_import_media({"files":[{"path":"renders/orbit.webm","title":"环绕镜头"}]})`。`title` 省略时用文件名。传 `section` 时把新节点放入该集分区，`scriptId` 和 `episode` 原样取自 `playbook_handoff` 的 `episodeId`。结果逐个列出节点 ID、媒体 ID、格式、尺寸、时长，以及连到生视频节点时用的 `targetSlot`。

- 相同路径或文件名默认仍新建节点。只有明确要求替换时才传 `{"files":[{"path":"renders/orbit.webm","nodeId":"原上传节点 ID"}]}`。同类素材追加为最新版本，保留原创建者、位置和连线，未指定标题时沿用原标题。用 `{"files":[{"nodeId":"原上传节点 ID","version":1}]}` 切回第一版。每批同一节点只能指定一次，更新已有节点不改变分区。
- 整批文件先完成路径、大小和文件头检查，再逐个入库，最后用一次 `ctx.canvas.apply` 提交全部新增、更新和选用操作。任一文件失败或中途取消时不建节点。已经入库的媒体没有引用，由媒体库的清理任务回收。
- 新建节点的 `createdBy` 为 `agent`，画布显示 Agent 标记。整批导入是一个 Agent 撤销单元。
- 读取时核对文件仍是检查过的那一个，大小也没有变化，否则返回 `HUA_MEDIA_FILE_CHANGED`。

## `canvas_export_media`

把画布当前选用的视频、图片、音频复制到会话允许目录内的文件夹。例如 `canvas_export_media({"directory":"deliverables/ep01","kinds":["video"]})`。`nodeIds` 可指定媒体节点或分组，省略时导出整张画布。生成节点导出的版本与下游节点取用的一致：有选用版本时取该版本，否则取最新成功版本的全部产出。

- 文件名为「序号-镜号-标题」，例如 `01-S01-破晓森林.mp4`。顺序依次比较集号、分区、镜头和画布次序。画布次序让接续关系的上一镜在前，其余先分行、行内从左到右。
- 镜头顺序是分镜文档中 `#shot <n> [sh_xxxx]` 的先后，与成片规划一致，节点归属取自投影记录。文件名用镜头序号（`S01`），稳定镜号 `sh_xxxx` 写在清单的 `shotId`。没有结构化镜号的文档按正文中 `S01` 这类镜号的先后排列，没有投影记录的节点按标题匹配。
- `manifest.json` 记录画布、顺序依据和每个文件的节点 ID、标题、镜号、时长、尺寸、提示词。清单和工具结果都不含媒体库路径。
- 可选 `captions` 沿用合成字幕字段，例如 `[{"startMs":0,"endMs":1500,"text":"天亮了。"}]`。时间按导出顺序拼接后的时间线计算。字幕按起点排序、区间不重叠、正文非空。传入时同批写出 UTF-8 的 `subtitles.srt`，清单与结果的 `subtitleFile` 给出文件名。省略时不生成字幕。
- 全部文件先写成临时文件，写完再一起发布。失败或取消时删除临时文件和已发布的文件。目标文件夹中有同名媒体、待写的字幕文件或 `manifest.json` 时返回 `HUA_MEDIA_EXPORT_EXISTS`，不覆盖。

## 目录与限额

允许目录是会话工作目录和沙箱策略的 `additionalWritableRoots`。越界路径、指向外部或悬空的符号链接、媒体库目录都返回 `HUA_MEDIA_SANDBOX_DENIED`。只读会话可以导入，不能导出。

两个工具都登记为会话作业（`hua-media-import`、`hua-media-export`），在作业列表显示进度并可取消。从作业列表取消时返回 `HUA_MEDIA_TRANSFER_CANCELLED`，提示模型不要自动重试。没有作业服务或作业已满时照常传输，只能随工具调用取消。

| 配置 | 默认值 | 说明 |
|---|---|---|
| `maxImportFileBytes` | 1 GiB | 单个导入文件的上限，媒体库自身的上限同时有效 |
| `maxBatchFiles` | 100 | 一次导入或导出的文件数上限 |
| `ioChunkBytes` | 256 KiB | 每次读写的块大小，也是进度更新的粒度 |

画布媒体导出从批量写入开始到临时文件清理结束阻止更新重启。

成片工具通过 `exportMovieFile` 复用会话可写目录校验和独占发布。调用方先检查任务归属和完成状态，传入结果媒体 ID 与任务 UUID。复制完成并核对字节数后才发布 MP4。
