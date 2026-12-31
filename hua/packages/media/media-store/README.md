# @hua/media-store

Hua Host 通过 `ctx.mediaStore` 导入本地文件、Web 字节流或供应商 HTTP(S) 输出。TSK 使用 `purpose: 'generation_output'`。返回对象的 `id` 为 MediaObjectId，画布只保存此 ID。相同字节复用首次提交的对象、用途与来源。每个摘要只对应一种 MIME 类型。相同正文以纯文本和 Markdown 先后导入时，第二次导入返回 `HUA_MEDIA_UNAVAILABLE`，保留首次导入的类型。原始 URL、请求头和文件路径不入库。

调用方用 `registerOwnerKind(kind, 'local' | 'backup')` 注册引用类型，在插件释放时调用返回的 disposer。任务运行时使用 local，需备份的实体使用 backup。引用包含 kind、id 和 role。将当前 SqliteSession 传给 ref、unref 或 restore 可与领域操作同事务提交。本地文件或字节流导入写满磁盘时，`MediaError` 保留 `HUA_MEDIA_IMPORT_FAILED`，并通过 `reason` 提供 `ENOSPC`，不转发底层错误消息。文件导入默认复制，move 仅在提交成功后删除源文件。

媒体库按内容去重，本身不知道项目。拥有某个 owner kind 的领域插件用 `registerOwnerScope(kind, (ownerId, role) => projectId | undefined)` 把 owner 解析到项目，并通过 `ctx.effect` 释放。`projectAccess(projectId, mediaId)` 遍历该媒体在 `media_refs` 与 `media_runtime_refs` 中的有效引用，任一 owner 解析到该项目即返回 true；任一有效引用的 owner kind 没有解析器时返回 `HUA_MEDIA_OWNER_SCOPE_MISSING`，不放行也不静默拒绝。任务的 input 引用只保留文件，只有 result 引用能授予项目访问权。它不检查对象状态，读取素材时再调用 `get`。Host 的 `tailFrameSources` 按 PNG 原件的内容摘要查找已完成尾帧派生的可用视频，调用方须单独核验源视频权限。提交后删除失败时，可保留源文件重试，重复导入不会重复创建对象。

`generation_output` 导入遇到纯文本、Markdown 或 PDF 时返回 `HUA_MEDIA_UNSUPPORTED_TYPE`，不会发布原件、写入媒体索引或发出 `hua/media/imported` 事件。对话附件仍可导入这三类文档。

`open(id, { start, end }, signal)` 读取闭区间，返回 object、range 和 stream。消费者须读完或取消流。urlFor 返回同源相对路径，缩略图带有生成器版本参数。pathFor 仅供 Host 内部进程使用。读取原件时拒绝指向库外的符号链接和目录联接。

桌面 Host 通过 `ctx.subprocess` 在独立子进程中运行 sharp，处理元数据、缩略图和视频帧校验。开发启动器和桌面测试通过 `HUA_IMAGE_NODE` 传入普通 Node 的路径。Linux 未指定时使用 PATH 中的 node，macOS 和 Windows 安装包使用独立的 Electron Node 模式进程。子进程以 Host 可执行文件所在的磁盘目录为工作目录，通过模块 URL 加载解码代码，避免将 app.asar 内的虚拟目录传给操作系统。对话附件与媒体库共享媒体库服务实例持有的队列，每个 Host 最多运行一个图片解码子进程。媒体请求按顺序复用同一个进程，每次只收发一条有大小上限的响应。常驻子进程关闭 sharp 的操作缓存，每次响应前释放输入文件，便于导入后立即清理临时文件或彻底删除原件。附件使用独立协议，先关闭媒体进程再启动一次性附件进程。排队和运行都沿用导入或派生任务的取消信号和期限，排队期间取消的请求不会启动进程。Host 卸载时停止接收请求，取消附件限流器与共享队列中的等待项，中止正在运行的解码并等待子进程退出。解码失败、响应越界、运行中取消或子进程崩溃时，本次操作失败，队列等待原进程退出后再为后续请求启动新进程。普通 Node 下的非桌面调用仍在当前进程解码。

导入时先检查文件头。PNG、JPEG、GIF 和 WebP 的元数据由 sharp 读取。支持的音视频容器仅凭文件头无法确定所有轨道信息，使用 [@hua/ffmpeg](../ffmpeg/README.md) 的 `ctx.ffmpeg.probe(path, signal)` 探测，未安装或资源校验失败时返回 HUA_MEDIA_UNAVAILABLE。PDF 通过 `%PDF-` 文件头识别并只记录字节和类型元数据。纯文本与 Markdown 由调用方提供 MIME 提示，导入时校验完整 UTF-8 内容、拒绝 NUL 字节和已识别的二进制文件头。`ImportOptions.maxDurationMs` 可在发布文件和写入索引前拒绝超时音视频。

`ctx.mediaDerive.probe(id, signal)` 返回导入时保存的 `mime`、`width`、`height`、`durationMs`、`fps` 和 `hasAudio`，查询不再启动子进程。帧率优先使用首个非封面视频流的平均帧率，缺失或无效时使用标称帧率。图片、音频、无法确定帧率的视频和升级前的记录使用 null。重新导入可补齐旧记录的帧率。

开发环境的云端生成产物仅在路由核准精确回环来源后传入 `cloudLoopbackOrigin`，下载禁用重定向且不带自定义请求头。其他 URL 导入仍拒绝回环地址。

客户端和助手通过 `@hua/media-store/library-types` 按标题和原件 MIME 生成文件名。文件名排除路径分隔符、控制字符和设备保留名，批量保存时按不区分大小写的名称分配序号。

原件和临时文件位于 HUA_HOME 下的 media 与 tmp/media-imports，需同一支持硬链接的文件系统。启动时先检查目录并完成已提交的清除操作。Host 启动成功后等待 gcIdleMs，再按 gcBatchSize 分批校验原件、清理临时文件并隔离过期孤立文件。清理截止时间按开放导入前的时间计算。导入上限、下载上限、下载超时、重定向次数、探测超时和临时保留期分别由 maxImportBytes、remoteFetchMaxBytes、remoteFetchTimeoutMs、maxRedirects、deriveTimeoutMs、tempFileRetentionMs 控制。详见 [MED 规格](../../../docs/modules/MED.md)。

`ctx.mediaDerive.derive(id, { kind: 'thumb' }, signal)` 提供最长边 512 像素、不放大的 WebP 缩略图。视频缩略图由 `poster` 封面缩小得到，与封面请求共用同一次解码。FFmpeg 不可用时返回 HUA_MEDIA_UNAVAILABLE，`reason` 为 FFMPEG_UNAVAILABLE。通过 `get(派生 ID)` 查看本地状态。生成完成或失败后发出 `hua/media/derived`，事件不含路径与字节。

首次访问尚未核对的原件时只校验该件。打开流、媒体路由和派生请求共享异步校验。同步的 get、pathFor 和恢复引用操作先检查文件大小并分块计算摘要，后台扫描再写入可用状态，以免嵌套调用方的事务。重新导入会使进行中的旧校验结果失效。

图片和视频导入或生成结果入库后，Host 登记本地待处理缩略图，按最近入库优先在后台逐件处理。前台读取直接进入派生队列，后台等当前请求完成后再取下一项。同一来源和生成参数共享任务，最后一位调用方取消时停止生成。deriveConcurrency 限制并行数，取得名额后才开始计算 deriveTimeoutMs。封面与尾帧各自在这段时间内完成选帧、解码和校验。首次超时、FFmpeg 执行失败或文件暂被占用时释放名额，排到队尾再试一次。同种派生的订阅者共享这次重试，取消、空间不足或 FFmpeg 未安装时不重试。缓存写入 media-derived，临时文件校验完成后原子发布，索引只写本机 SQLite。原件扫描后分批恢复中断任务并校验已完成的缓存，缺失或损坏时重新生成。退出时取消扫描，未完成的任务下次启动继续，已在前台执行的同一派生任务由两方共享。修改缩略图规则或封面选帧规则时同步递增 THUMB_REV。

Host 在回环地址提供同源 `GET` 和 `HEAD /hua/media/<UUIDv7>`。用 `urlFor(id)` 取原件，用 `urlFor(id, 'thumb')`、`'poster'` 或 `'tail_frame'` 取派生图。`thumb` 适用于图片和视频，返回 WebP；`poster` 与 `tail_frame` 只适用于视频，返回原分辨率 PNG。缓存未就绪时按需生成，并发请求共用一次派生。Desktop 由主进程注入 Cookie，非回环监听器拒绝访问。只接受单段 bytes Range，支持 If-Range 与 If-None-Match。原件和带 rev 的派生图允许私有长期缓存，不带 rev 时每次重验证，ETag 匹配即返回 304，不读取文件。FFmpeg 不可用时返回 503，视频无法解码等派生失败时返回 500，两者的 JSON 正文含错误码 `code` 且不缓存；原件的读取与播放不受影响。媒体不存在、字节缺失或类型不支持该派生时返回 404。不能把文件名、路径或凭据传进 URL。

视频通过同一 `ctx.mediaDerive.derive` 服务请求 [poster、tail_frame 和 frames](../media-derive/README.md)。单图返回 bytes，多图返回 frames。视频抽帧默认最多 32 帧、视频最长 600000 毫秒，单项 PNG 总量最多 64 MiB，分别由 maxFrames、maxFrameDurationMs、maxFrameBytes 配置。媒体库迁移 v3 仅在本地索引保存抽帧时间序列，用于重启校验和重新生成。

媒体入库期间按并发导入数阻止更新重启，完成或失败后解除。

`mediaStore.list(filter, tasks)` 只读分页列出本机可用的图片、视频、音频和成片，按创建时间与 ID 倒序，每页默认 48 条，最多 100 条。继续查询时保持筛选条件并传回 `next` 作为 `cursor`。
列表排除与画布、类型或来源筛选无关的读取错误。单个来源读取失败时保留可确认归属的媒体。响应按页用 `unreadableCanvasIds` 报告无法读取的画布，用 `incomplete` 标记其他来源或记录异常。数据库查询失败仍抛出错误。

同一原件的每条有效引用分别匹配工作区、画布、类型、来源和搜索词。仅汇总匹配的归属，每个媒体 ID 只列一次。多条引用同时匹配时优先展示成片、生成结果，再展示上传。文件名取自 `library_upload` 或画布上传版本，提示词来自生成任务，独立画布的成片由合成任务解析归属。任务输入占用不参与列表。无原件引用且未限定工作区和画布时，按首次入库用途展示无归属原件，排除仅作派生用途的文件。

任务结果和合成输出登记生成来源。资产页上传、聊天附件和角色为 `upload` 的文件引用登记上传来源。故事资产、参考视频和画布复用既有媒体时，按所属工作区（独立画布按画布）继承有效来源。两种来源并存时复用项优先展示生成，实际上传的引用仍可单独查到。没有可继承的来源时按原件用途判断。旧数据中相同字节的再次上传若未单独记录，无法与选取已有媒体区分。

版本 4 在本机的 `media_local_state` 保存全局库可见性和导入版本。列表只返回匹配来源的模型、完整提示词与来源画布。确认删除后，`removeFromLibrary` 在一个事务内核对所有版本，隐藏本机列表项并解除各工作区的 `library_upload` 引用。画布、任务、故事资产等引用保留，未引用的原件沿用回收宽限期。再次导入相同内容会恢复显示并递增版本，旧确认不能删除新导入。

版本 5 新增 `media_image_edits` 与 `media_image_edit_sources` 表，供 `ctx.mediaDerive.editImage`、`recordImageEdit`、`imageLineage`、`derivedFrom` 持久记录非破坏性图片派生（`crop`、`annotate`、`collage`）的结果媒体 ID、有序来源媒体 ID 列表及操作参数。图片编辑不覆写原图，在 `tmp/media-imports` 暂存输出并经 `importFile(..., { purpose: 'derived', move: true })` 与来源记录同事务入库，云端与备份按普通媒体处理。

标注派生记录原图与完整标注参数，和裁切共用导入事务。

`mediaDerive.collage` 未指定目标节点时只读取图片头并返回预览布局。指定目标后，按节点、媒体顺序记录拼图来源，`imageLineage` 可按结果节点区分相同文件。默认最多 24 张、单边 16384 像素、总计 3200 万像素，分别由 maxCollageImages、maxCollageEdge 和 maxCollagePixels 设置。

本地媒体路由的 `?v=waveform` 返回音频波形。Host 按内容摘要合并同时发起的解码请求，并缓存最近计算的 512 份结果。波形不可用时仍可播放原件。
