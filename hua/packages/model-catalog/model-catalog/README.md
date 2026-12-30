# @hua/model-catalog

模型目录保存可公开展示的模型 key、能力上限、参数 UI 描述和价格元信息。目录输入通过严格的 zod schema 校验，重复 key 会被拒绝，公共视图不包含可执行函数或密钥。

图片和视频厂商通过 `ctx.connections.registerGenerationVendor` 成批提交模型。Host 把 `catalogEntryFromSpec` 的结果加入当前目录，注册失败或卸载时仅撤回该批条目。`CONNECTION_VENDORS` 保留对话厂商和兼容格式的信息，同名的生成用途由已启用的插件提供。

## 边界

目录与 `ModelSpec` 不发起网络请求，不读取钥匙串，不保存连接或任务状态。具体 HTTP 调用由各厂商 caller 插件负责。
