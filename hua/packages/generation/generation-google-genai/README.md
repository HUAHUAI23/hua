# @hua/generation-google-genai

Host 在 hua-base 中挂载此插件。插件通过 `ctx.connections.registerGenerationVendor` 注册 Imagen、Gemini 图片与 Veo 视频的模型参数、美元估价、调用器、连接测试和中转路径。卸载时撤回整批注册。

提交和轮询只接受 BYOK。显式设置 HUA_MODEL_MODE=real 时使用 Host 路由的 HTTPS 地址和 `x-goog-api-key` 鉴权 transport，连接地址应包含 /v1beta。插件不读取或保存密钥。

其他模式在本地回放 REST 响应。图片返回一张 PNG，Veo 提交后首次轮询返回模拟视频地址，地址仅用于验证结果结构，不能下载。回放沿用真实 caller 的请求构造、参数校验和响应解析。
