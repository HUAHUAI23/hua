# EXT-2 · 生成厂商插件接口

[任务 #1083](https://github.com/HUAHUAI23/hua/issues/1083) · [B0 确认范围](https://github.com/HUAHUAI23/hua/issues/1083#issuecomment-8160523320)。插件为用户自备密钥的连接提供厂商和模型。云端网关、对话模型和 Session 格式保持原样。

## 插件注册什么

Host 插件声明 `inject = ['connections', 'generation']`，在 `apply` 里用 `ctx.effect(() => ctx.connections.registerGenerationVendor({ apiVersion: 1, id, name, icon, keyUrl, offers, models, probe }))` 注册。方法同步返回清理函数。一页说明和可安装模板在 [model-plugin](../../packages/agent/skills/model-plugin/SKILL.md)，助手按它接入新模型。

| 字段 | 约定 |
| --- | --- |
| `apiVersion` | 当前为 `1`。注册时先核对，缺少或不一致时整批拒绝，错误写明插件与 Hua 各自的版本，「插件」页显示原因。只有已有插件无法继续工作的改动才递增，新增可选字段不递增。 |
| `id`、`name`、`icon`、`keyUrl` | 稳定的厂商 ID、显示名、可选的内嵌 PNG 图标、HTTPS 取密钥链接。Host 检查非空、图标类型与大小、地址合法性。 |
| `offers` | 在 `image` 和 `video` 中至少声明一项。`audio` 预留，注册时拒绝。沿用 [VendorOffer](../../packages/model-catalog/model-catalog/src/vendors.ts) 的 `format`、`families`、`baseUrl` 和可选 `relayFormat`。默认地址用 HTTPS。本机回环地址 `127.0.0.1`、`localhost`、`[::1]` 也可用 HTTP，仍需填写密钥。 |
| `models` | 每个用途至少提供一组 `{ spec, callers }`。沿用 [ModelSpec](../../packages/generation/generation/src/index.ts)，允许省略 `pricingProfile`。`capabilities` 中的 `inlineRequestMiB`、`maxInlineBytesExclusive` 和 `acceptsWebp` 控制内联素材，`referenceVideoRequiresHttps`、`exclusiveFrameMode`、`adaptiveFirstFrame`、`audioNeedsVisualReference`、`personGenerationByMedia` 和 `referenceDurationSeconds` 供画布和流程校验。模型键为 `用途/厂商ID/模型ID`。`callers` 为 [ModelCaller](../../packages/provider-callers/provider-callers/src/index.ts) 数组，逐项匹配模型键与 `apiFormats`，禁止通配符。 |
| `offers` 中的 `endpoints?` | `defaults` 声明允许的操作与默认路径。图片支持 `imageGeneration` 和 `imageEdit`，视频同时声明 `videoCreate` 和 `videoQuery`。`root` 补空路径，`suffix` 补缺少的版本，`imageByPrefix` 按上游模型名前缀选择默认生图路径。查询路径默认在提交路径后加 `/{id}`，有 `queryBefore` 时先截去该段及后文。`cancelSuffix` 追加到自定义查询路径。 |
| `probe?` | `({ kind, format, baseUrl, transport, signal }) => Promise<{ outcome, status? }>`。也可声明免费模型列表的 `field`（`data` 或 `models`）、`path` 以及可选的 `query`、`root`、`fallback`。`keyHeader` 可将密钥放入指定的 X 请求头。只发免费请求。Host 校验 `ConnectionTestOutcome` 和 HTTP 状态码，记录耗时，界面按结果类别显示本地化提示。 |

## Host 如何处理

1. **注册与卸载**　每个 Host 独立维护厂商目录，内置和用户厂商共用注册入口。对话厂商的 ID、名称和取密钥页面全部相同时，可合并生成用途。厂商 ID、厂商名或完整模型键与已注册项或批内项重复时，报出冲突字段和值。名称去首尾空白、忽略大小写。允许模型同名，模型显示名默认附厂商名。设 `qualifyModelNames: false` 保留原名。整批校验通过后调用 `generation.models.register` 和 `generation.registerCaller`，失败则撤回本批注册。停用或卸载仅释放本次注册，取消相关测试。注册和清理后立即更新 Host 目录，已打开的设置页和画布同步刷新厂商与模型。
2. **连接与测试**　`connections.vendors()` 返回图标和各用途的测试能力。保存时校验厂商、用途、格式、模型与地址，停用期间拒绝新增对应连接。图片和视频连接按厂商 ID 识别插件，空列表和显式列表均须匹配已注册的模型。插件测试须匹配显式厂商、用途和格式，沿用 [连接测试](../../packages/connections/connections/src/probe.ts) 的模拟模式、超时与编辑取消。Host [传输层](../../packages/generation/generation-route/src/index.ts) 限定连接地址、注入认证并拒绝重定向。回调收不到密钥，界面收不到上游原文。省略测试时返回 `unsupported`，显示“此厂商不支持测试”，允许保存。
3. **生成与恢复**　画布和助手共用模型参数、能力及参考图、首尾帧槽位。沿用 [GEN](GEN.md) 和 [TSK](TSK.md) 的提交、进度、重试、入库和用量记录。卸载后保留连接、节点和任务，缺插件时暂停相关调用，保留任务截止时间和本地取消。未发送的任务重新排队并复核审批。重启或重新启用后按原连接和上游任务号继续查询。提交结果未知时禁止自动重发。
4. **停用后的显示**　暂停的任务通过 `GenTask.modelDisplay` 标明模型不可用，任务列表、对话卡片、画布节点和 `check_task` 使用同一状态，恢复后清除。节点提示“模型不可用”并可换模型。设置页保留连接和密钥，只提供删除。连接删除后不能恢复原密钥。

省略价格时用 `UNPRICED` 表示“价格未知”，按“询问／直接生成”设置执行，记录用量，金额留空。
