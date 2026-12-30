# 火山方舟素材备案

`@hua/media-review-volcengine` 通过 `mediaReview.register` 注册火山官方连接的 Seedance 2.x 适配器。请开通高级创作权益包，使用与视频 API Key 同项目的 Access Key。仅用于[虚拟人像库](https://docs.volcengine.com/docs/ark/private-virtual-avatar-library-guide-preview)，素材不得与自然人肖像雷同。真人需使用[本人认证的素材库](https://docs.volcengine.com/docs/ark/guide-preview?lang=zh)，此适配器不支持。

`groupId` 默认 `auto`，在当前项目查找或创建名为 `hua-assets` 的 AIGC 素材组。重名请指定组 ID。备案只处理图片。客户端按密钥和操作限速，使用[创建素材](https://docs.volcengine.com/docs/ark/create-asset-api?lang=zh)和[查询列表](https://docs.volcengine.com/docs/ark/list-assets-api?lang=zh)的 2024-01-01 接口。模糊匹配后按名称精确找回，无法确认唯一结果时停止提交。
