# 已有模型的中转渠道

[桌面用例](../model-plugin.electron.ts)在隔离的 Electron 应用中安装插件。对话由[脚本化助手](../helpers/model-plugin.ts)回放，网络只连接[本机模拟服务](../fixtures/river-vendor.ts)。这是对工具调用、安装和运行的验证，不评估在线模型独立生成代码的成功率。

## 交给助手的 River 接口说明

给已有的 `image/openai/gpt-image-1` 和 `video/volcengine/doubao-seedance-2-0-260128` 增加渠道。基地址是运行时分配的本机回环地址，带 `/v1`。每次请求带两把密钥，分别放在 `X-Client`、`Api-Key`。项目名放在 `X-Project`，区域放在 `X-Region`，可选 `east` 或 `west`。

| 请求 | 用途和返回 |
| --- | --- |
| GET `/models` | 免费验证配置，返回模型列表 |
| POST `/images/generations` | 传入模型名、提示词、尺寸和质量，取 `data[0].url` |
| POST `/videos/generations` | 上游模型名为 `doubao-seedance-2-0`，提示词放在 `content`。返回 `id` |
| GET `/videos/generations/{id}` | 按 `status` 判断进度。成功后取 `content.video_url` 和字符串形式的 `usage.billable_output_seconds` |

## 验证记录

1. 助手加载 `model-plugin`，沿用[蘑菇云夹具](../fixtures/mogu-relay/index.js)的协议，按说明补充认证与字段，写入包清单、补丁和调用器。用户批准安装后，助手用 `list_vendors` 核对渠道。
2. 图片从原厂商进入，视频直接选择中转站。在设置中输入模拟密钥，把项目设为 `studio`，区域改为西区。模拟服务拒绝缺少任一字段或携带默认 Bearer 头的请求。两次连接测试均通过，未提交生成请求。
3. 助手在画布上生成雪山图片。视频模型菜单只出现一次原 Seedance 模型。提交视频后停用插件，任务暂停。启用后沿用 `river-job-2` 查询并显示成片。图片和视频各提交一次，助手收到的消息中没有密钥。
4. [备案测试](../../packages/generation/media-review/tests/service.spec.ts)用同一个未改写的插件注册视频渠道和备案适配器。模拟素材接口收到一次上传，备案完成后生成侧取得 `asset://asset-1`。

| 新增连接 | 生成结果 |
| --- | --- |
| ![浅色表单](fields-light.png) | ![浅色画布](result-light.png) |
| ![深色表单](fields-dark.png) | ![深色画布](result-dark.png) |
