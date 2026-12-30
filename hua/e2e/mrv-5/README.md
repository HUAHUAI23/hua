# 虚构中转站 River 的素材备案验证

[桌面用例](../model-plugin.electron.ts)把下面的接口说明发给[脚本化助手](../helpers/model-plugin.ts)。助手通过实际的技能、文件写入和插件安装工具接入 [River 模拟服务](../fixtures/river-vendor.ts)。回放验证插件能否按协议运行，未使用在线模型，也不评估模型独立编写代码的成功率。

## 接口说明

River 为已有的 Seedance 视频模型提供中转。沿用[生成连接](../upa-2/README.md)的双密钥、项目和区域。素材空间属于该连接。真人模式下，先将参考图备案，再用素材引用提交视频。测试用的[中转](../fixtures/river-relay.mjs)读取本机文件流并返回模拟 HTTPS 地址，图片不会传到公网。

| 素材接口 | 行为 |
| --- | --- |
| GET `/assets?page=1&page_size=1` | 免费检查连接能否访问素材空间 |
| POST `/assets` | 提交 `asset_type=image`、`source_url`、`name`，返回 `id` |
| GET `/assets?name=…` | 模糊查询 `items`，按完整名称确认唯一编号 |
| GET `/assets/{id}` | `processing` 等待，`failed` 或 `disabled` 拒绝，`active` 后用 `asset://编号` 生成视频 |

River 无删除接口。卸载插件后，本机记录可以单独移除，厂商副本仍在。

## 验证结果

1. 助手读取 `model-plugin`，按 River 的认证要求改写[蘑菇云插件样例](../fixtures/mogu-relay/index.js)，写入三个插件文件。用户批准安装后，在设置里填写双密钥，展开视频连接的「素材备案」并检查保存。免费检查只发一次，没有上传和生成请求。
2. 用户开启真人模式，连接雪山参考图和视频首帧。模拟服务返回审核中。停用插件后，查询次数不再增加，厂商收到的生成请求只有之前的一次生图。
3. 重新启用后，视频请求使用 `asset://river-asset`。生成期间再次停用和启用，继续查询 `river-job-2`。全程只有一次素材提交、一次视频提交。两把密钥均未进入助手消息。
4. 卸载后，备案管理显示清理已暂停。确认框说明厂商副本仍在，确认仅清理本机记录后列表为空。

[服务测试](../../packages/generation/media-review/tests/service.spec.ts)还覆盖独立文件上传模板丢失回执后按名称找回、蘑菇云同名和未查完的结果，以及停用同时移除视频渠道的情况。

| 备案期间停用 | 卸载后仅清理本机记录 |
| --- | --- |
| ![暂停中的视频任务](paused.png) | ![保留原件和厂商副本的确认提示](local.png) |
