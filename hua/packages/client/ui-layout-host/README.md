# @hua/ui-layout-host

UI-LAYOUT 的 Host 插件提供 canvasLayout.ensureMainSession。CNV 负责原子绑定，插件按最终绑定 ID 打开会话，仅在会话不存在时创建。并发请求复用同一次打开，失败后可用原绑定重试。

`generationPermission(sessionId, direct)` 只允许本机所有者调用。传入 null 读取会话生成权限，布尔值写入后返回当前选择，不修改文件和程序权限。
