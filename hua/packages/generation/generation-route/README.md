# @hua/generation-route

TSK 调用 `ctx.generationRouteResolver.resolve(connection, taskId, submissionToken, signal)`，把返回值交给 `ctx.generation.submit`。每次提交、轮询或取消都用原连接快照重新解析。任务只持久化绑定信息，不能保存或记录路由。

解析器只接受启用的 BYOK 生成连接和 `ctx.credentials.resolve` 返回的 `keychain` 凭据。连接删除、来源或端点等绑定信息变化、钥匙串不可用均报 `HUA_GEN_CONNECTION_MISSING`，不重新选择连接。取消时透传取消原因。

caller 根据 `context.baseUrl` 拼接厂商路径，通过 `context.transport.request` 发送。transport 只向绑定的 HTTPS 地址及其子路径注入 Bearer 凭据，拒绝重定向。密钥只供本次操作使用，不进入 caller 上下文、任务和错误详情。

Hua profile 依赖 `connections` 和 `credentials`。只有显式设置 `HUA_MODEL_MODE=real` 才允许外发 HTTP 请求，默认模式由 adapter 使用离线 fixture。开发测试注入模拟的钥匙串和 HTTP 服务。插件卸载时中止解析和已交付路由上的请求。
