# @hua/model-catalog

模型目录保存可公开展示的模型 key、能力上限、参数 UI 描述和价格元信息。目录输入通过严格的 zod schema 校验，重复 key 会被拒绝，公共视图不包含可执行函数或密钥。

内置目录与规格包含：

- OpenAI：`image/openai/gpt-image-1`（目录条目）
- Gemini 生图接受最多 14 张参考图，画布的 `reference` 角色在生成配置中转换为厂商的 `input`。
- 火山 Ark Seedream 图片 `ModelSpec` 与目录条目：`doubao-seedream-5-0-pro-260628`、`doubao-seedream-5-5-261028`
- 火山 Ark Seedance 视频 `ModelSpec` 与目录条目：`doubao-seedance-2-0-260128`、`doubao-seedance-2-0-fast-260128`、`doubao-seedance-1-5-pro-251215`、`doubao-seedance-2-0-mini-260615`、`doubao-seedance-2-5-260628`、`doubao-seedance-2-5-flash-261115`

当 Host 同时加载 `@hua/generation` 时，本插件会通过可选依赖将内置火山 Ark `ModelSpec` 注册到 `ctx.generation.models`，并在插件卸载时自动释放。

`CONNECTION_VENDORS` 登记用户可以用自己的密钥连接的厂商：各用途的 API 格式、官方地址、模型系列说明和获取密钥的页面。图片和视频厂商的 `id` 与模型 key 的第二段相同；对话厂商的地址和模型来自内置的对话模型目录（`chatCatalog`）。新增厂商只改这张表。

视频模型通过 `durationLimits` 描述随配置变化的选项。Veo 3.1 和 Fast 在 1080p、4k 或使用参考图时只接受 8 秒。Seedance 2.5 和 Flash 的编辑模式只接受自动时长。

## 边界

目录与 `ModelSpec` 不发起网络请求，不读取钥匙串，不保存连接或任务状态。具体 HTTP 调用由各厂商 caller 插件负责。
