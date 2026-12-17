# @hua/generation-google-genai

Host 在 hua-base 中挂载此插件。插件向 ctx.generation 注册 google-genai 格式的 Imagen、Gemini 图片和 Veo 视频 caller，卸载时逐一注销。模型参数和美元估价由 @hua/model-catalog 提供。

提交和轮询只接受 BYOK。显式设置 HUA_MODEL_MODE=real 时使用 Host 路由的 HTTPS 地址和 Bearer 鉴权 transport，连接地址应包含 /v1beta。插件不读取或保存密钥。

其他模式在本地回放 REST 响应。图片返回一张 PNG，Veo 提交后首次轮询返回模拟视频地址，地址仅用于验证结果结构，不能下载。回放沿用真实 caller 的请求构造、参数校验和响应解析。
