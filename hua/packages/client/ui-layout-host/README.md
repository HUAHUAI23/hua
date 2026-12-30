# @hua/ui-layout-host

UI-LAYOUT 的 Host 插件提供 canvasLayout.ensureMainSession。传入 `scriptId` 时由 PLY 按作品 ID 打开独立的写作会话。传入 `canvasId` 时 CNV 负责原子绑定，插件按最终绑定 ID 打开会话，仅在会话不存在时创建。并发请求复用同一次打开，失败后可用原绑定重试。

画布页传入 `draft: true` 时，未绑定的画布按画布 ID 复用独立的空白会话，首条用户消息入队才绑定。文字创作等显式要求主会话的调用立即绑定同一 ID。已有绑定优先。

用户消息入队时，若会话已绑定主画布且没有画布选择记录，Host 记录主画布供普通分支继承。再次打开画布页或发送消息都保留会话已有的选择。

`generationPermission(sessionId, direct)` 只允许本机所有者调用。传入 null 读取会话生成权限，布尔值写入后返回当前选择，不修改文件和程序权限。

本机所有者在普通会话点击「打开画布」时，`openSessionCanvas(sessionId)` 使用助手的画布选择服务，按当前选择、主画布、首次创建的顺序取得目标。它不创建会话，也不改绑画布的主会话。
