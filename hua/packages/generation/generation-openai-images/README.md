# @hua/generation-openai-images

对应 GEN-1 目录的 `image/openai/gpt-image-1` 和 `openai-images`。M1 只支持同步文生图，每次一张 PNG。参数为必填的 `prompt`、`size`（默认 `1024x1024`）和 `quality`（默认 `medium`）。估价只含输出图片，不含提示词用量。

[OpenAI 模型页](https://developers.openai.com/api/docs/models/gpt-image-1)已标记该型号停用。开发时使用 mock，接入官方服务前需更新目录、规格与价格。
