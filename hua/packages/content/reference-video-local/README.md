# @hua/reference-video-local

Host 插件在同一个 hua.db 上登记迁移 `reference_video`、备份实体 `reference_videos` 和 MED 的可备份 owner `reference_video`。数据库模块名只允许小写字母、数字与下划线。

绑定保存原片 ID、SHA-256 和时长，原件由 MED 管理。已采纳分镜随 DOC 版本备份。运行、请求键与候选仅在本机的 `reference_runs` 中保存。

`createReferenceStorage(ctx, access)` 供 Host 组合服务使用。每次调用从 `access.current()` 取得可信作用域，`canReadMedia` 判定媒体授权，与原件是否已下载分开。原件暂缺时绑定标记 `previewAvailable: false`。新绑定只接受 MED 已探测出视频画面和正时长的可读文件。

同文档同源重试不重复引用。换源前先解除，排队、运行中或正在取消时拒绝解除。解除仅写绑定和媒体引用的墓碑并清空本机候选，保留请求记录及 DOC 历史。只有提交成功且绑定发生变化时才发出 `hua/reference/changed`。
