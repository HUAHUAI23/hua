# @hua/media-store

Hua Host 通过 `ctx.mediaStore` 导入本地文件、Web 字节流或供应商 HTTP(S) 输出。TSK 使用 `purpose: 'generation_output'`。返回对象的 `id` 为 MediaObjectId，画布只保存此 ID。相同字节复用首次提交的对象、用途与来源。原始 URL、请求头和文件路径不入库。

调用方用 `registerOwnerKind(kind, 'local' | 'backup')` 注册引用类型，在插件释放时调用返回的 disposer。任务运行时使用 local，需备份的实体使用 backup。引用包含 kind、id 和 role。将当前 SqliteSession 传给 ref、unref 或 restore 可与领域操作同事务提交。文件导入默认复制，move 仅在提交成功后删除源文件。提交后删除失败时，可保留源文件重试，重复导入不会重复创建对象。

`open(id, { start, end }, signal)` 读取闭区间，返回 object、range 和 stream。消费者须读完或取消流。urlFor 返回同源相对路径，HTTP 路由和缩略图由 MED-2 提供。pathFor 仅供 Host 内部进程使用。读取原件时拒绝指向库外的符号链接和目录联接。

图片用 sharp 读取 PNG、JPEG、GIF 和 WebP 元数据。音视频依赖 B1 按 S4 分发的 `ctx.ffmpeg.probe(path, signal)`，缺少服务时返回 HUA_MEDIA_UNAVAILABLE。测试使用离线探测结果，未调用系统 ffprobe。

原件和临时文件位于 HUA_HOME 下的 media 与 tmp/media-imports，需同一支持硬链接的文件系统。启动时核对原件，隔离超过保留期的孤立文件。导入上限、下载上限、下载超时、重定向次数、探测超时和临时保留期分别由 maxImportBytes、remoteFetchMaxBytes、remoteFetchTimeoutMs、maxRedirects、deriveTimeoutMs、tempFileRetentionMs 控制。详见 [MED 规格](../../../docs/modules/MED.md)。
