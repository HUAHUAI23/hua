# @hua/reference-video-local

Host 插件在同一个 hua.db 上登记迁移 `reference_video`、备份实体 `reference_videos` 和 MED 的可备份 owner `reference_video`。数据库模块名只允许小写字母、数字与下划线。

绑定保存原片 ID、SHA-256 和时长，原件由 MED 管理。已采纳分镜随 DOC 版本备份。运行、请求键与候选仅在本机的 `reference_runs` 中保存。
