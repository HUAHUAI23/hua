# 火山方舟素材备案

声明复用 `volcengine` 的[中转站插件](../../../docs/design/upstream-plugins.md#2-复用火山协议)沿用下列适配器和认证规则。服务地址决定使用官方或中转备案接口。

`@hua/media-review-volcengine` 通过 `mediaReview.register` 注册火山官方连接的 Seedance 2.x 适配器。请开通高级创作权益包，使用与视频 API Key 同项目的 Access Key。仅用于[虚拟人像库](https://docs.volcengine.com/docs/ark/private-virtual-avatar-library-guide-preview)，素材不得与自然人肖像雷同。真人需使用[本人认证的素材库](https://docs.volcengine.com/docs/ark/guide-preview?lang=zh)，此适配器不支持。

对使用官方格式的 HTTPS 中转站，`volcengine-relay` 沿用服务密钥，`volcengine-relay-own` 单独填写 `reviewSecret`。两者都按 Bearer 认证，`reviewPath` 追加在服务地址后，默认 `/`。检查和备案使用同一地址。素材空间按地址、路径、项目和组 ID 区分。上传需由 `mediaReview.registerRelay` 提供临时 HTTPS 原件地址，不会把中转站密钥用于 TOS 或官方 OpenAPI。

`groupId` 默认 `auto`，在当前项目查找或创建名为 `hua-assets` 的 AIGC 素材组。重名请指定组 ID。备案只处理图片。客户端按密钥和操作限速，使用[创建素材](https://docs.volcengine.com/docs/ark/create-asset-api?lang=zh)和[查询列表](https://docs.volcengine.com/docs/ark/list-assets-api?lang=zh)的 2024-01-01 接口。模糊匹配后按名称精确找回，无法确认唯一结果时停止提交。

专属中转声明「火山对象存储」及中转桶名称字段。选用已检查的共享存储时只配置方舟备案，不调用 TOS。签名请求、私有桶校验与临时对象操作由 `@hua/media-review` 的 `S3Client` 提供。默认使用同地域的 [TOS S3 端点](https://docs.volcengine.com/docs/torch-object-storage/compatibility-with-the-amazon-s-3-protocol?lang=zh)，其他 S3 服务可通过 `createS3Relay(endpoint)` 指定可信虚拟主机域名。配置时会列出本账号的桶。「中转桶名称」（`bucket`）可以指定已有的私有桶，填 `auto` 自动查找本账号在该地域的专用桶。「没有可用的桶时」（`bucketConsent`）默认为「不新建」。选择「新建私有桶」只授权本次检查，会产生存储和流量费用。请使用仅桶主有权访问、无额外桶策略且未启用版本控制的桶。

检查缺少自动命名的私有桶时，表单在费用提示旁提供「新建私有桶」。授权只用于本次检查，指定名称的桶必须已存在。中转需要列桶、读 ACL、策略、版本与生命周期、设置生命周期、上传、下载及删除权限。配置只追加当前账号中转前缀的[一天过期规则](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutBucketLifecycleConfiguration.html)，同名规则冲突会停止配置。每次上传前复核访问权限与过期规则，签名 GET 地址有效一小时。异步审核结束删除原件，中断或清理失败时由桶的生命周期清除。

## 真实账号验证

仅由产品负责人运行。将上传一张虚拟人像 PNG，查建素材组和私有桶，设置中转前缀的一天过期规则，提交一次 4 秒视频，产生存储、流量与视频生成费用。验证结束删除临时原件和测试素材，保留桶、规则、组和生成任务。中断或响应不明确时先到控制台核对任务，切勿直接重跑。

从环境提供 `VOLCENGINE_ACCESS_KEY_ID`、`VOLCENGINE_SECRET_ACCESS_KEY`、`ARK_API_KEY` 和本地文件路径 `HUA_MRV_PNG`，可用 `HUA_MRV_PROJECT` 指定项目、`HUA_MRV_BUCKET` 指定已有桶。北京地域，图片须符合上面的虚拟人像限制。确认费用并在仓库根目录执行以下命令。去掉确认参数只显示说明，不联网。

```sh
pnpm exec tsx --tsconfig tsconfig.base.json hua/packages/generation/media-review-volcengine/tests/real-account.ts --accept-storage-and-video-charges
```

结果逐项列出权限、签名下载、异步入库、首尾帧使用同一素材的生成结果、清理情况及实际观察到的错误码。删除后查询一次以观察不存在的素材返回的错误码。不会输出请求正文、凭据、原始错误或签名地址。
