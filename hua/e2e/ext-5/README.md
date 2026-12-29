# EXT-5 助手接入新模型

由 `model-plugin.electron.ts` 与 `tests/web.browser.ts` 在完整应用中截取，1440×900。对话按脚本回放，助手收到的指南、写入的文件、安装、密钥保存、连接测试和生成都走产品代码。River 是本机模拟厂商，图片用 `ext-4/river-mountain.png`，视频是两秒纯色样片。

| 步骤 | 亮色 | 暗色 |
|---|---|---|
| 1. 用户给出接口文档，助手写好插件，安装前请用户同意 | ![安装前请用户同意 亮色](install-light.png) | ![安装前请用户同意 暗色](install-dark.png) |
| 2. 安装完成，助手请用户到设置里填密钥 | ![安装完成 亮色](installed-light.png) | ![安装完成 暗色](installed-dark.png) |
| 3. 新增连接时可选 River | ![选择厂商 亮色](vendor-light.png) | ![选择厂商 暗色](vendor-dark.png) |
| 4. 填入密钥，保存后测试通过 | ![连接测试通过 亮色](tested-light.png) | ![连接测试通过 暗色](tested-dark.png) |
| 5. 助手试生成前请用户确认花费 | ![确认花费 亮色](spend-light.png) | ![确认花费 暗色](spend-dark.png) |
| 6. 图片出现在对话和画布 | ![图片完成 亮色](image-light.png) | ![图片完成 暗色](image-dark.png) |
| 7. 视频生成中重启，之后取回成片 | ![视频完成 亮色](video-light.png) | ![视频完成 暗色](video-dark.png) |
| 8. 停用、启用后卸载，内容保留，节点提示换模型 | ![卸载后 亮色](removed-light.png) | ![卸载后 暗色](removed-dark.png) |

浏览器版步骤相同。首次保存密钥前，先在 `/auth` 同意使用文件主密钥。

| 步骤 | 截图 |
|---|---|
| 连接测试通过 | ![浏览器版连接测试通过](web-tested-light.png) |
| 重启后取回成片 | ![浏览器版取回成片](web-video-light.png) |

接口版本不一致的插件不会加载，「插件」页写明原因。

![接口版本不兼容](incompatible.png)
