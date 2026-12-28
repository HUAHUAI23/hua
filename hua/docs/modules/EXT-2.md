# EXT-2 · 生成厂商插件接口方案

[任务 #1083](https://github.com/HUAHUAI23/hua/issues/1083) · 待 B0 确认。插件为用户自备密钥的连接提供厂商和模型。云端网关、对话模型和 Session 格式保持原样。

## 插件注册什么

Host 插件声明 `inject = ['connections', 'generation']`，在 `apply` 里用 `ctx.effect(() => ctx.connections.registerGenerationVendor({ id, name, icon, keyUrl, offers, models, probe }))` 注册。方法同步返回清理函数。插件作者指南和可安装示例放在 [hua-plugin](../../packages/agent/skills/hua-plugin/SKILL.md) 旁。

| 字段 | 约定 |
| --- | --- |
| `id`、`name`、`icon`、`keyUrl` | 稳定的厂商 ID、显示名、内嵌 PNG 图标、HTTPS 取密钥链接。Host 检查非空、图标类型与大小、地址合法性。 |
| `offers` | 按 `image`、`video`、`audio` 至少声明一项。沿用 [VendorOffer](../../packages/model-catalog/model-catalog/src/vendors.ts) 的 `format`、`families`、`baseUrl` 和可选 `relayFormat`。默认地址用 HTTPS。 |
| `models` | 每个用途至少提供一组 `{ spec, callers }`。沿用 [ModelSpec](../../packages/generation/generation/src/index.ts)，允许省略 `pricingProfile`。模型键为 `用途/厂商ID/模型ID`。`callers` 为 [ModelCaller](../../packages/provider-callers/provider-callers/src/index.ts) 数组，逐项匹配模型键与 `apiFormats`，禁止通配符。 |
| `probe?` | `({ kind, format, baseUrl, transport, signal }) => Promise<{ outcome, status? }>`。只发免费请求。Host 校验 `ConnectionTestOutcome` 和 HTTP 状态码，记录耗时，界面按结果类别显示本地化提示。 |

## Host 如何处理

1. **注册与卸载**　每个 Host 独立维护厂商目录，预留内置厂商和模型。厂商 ID、厂商名、完整模型键或模型显示名与内置项、已注册项或批内项重复时，报出冲突字段和值。名称去首尾空白、忽略大小写。整批校验通过后调用 `generation.models.register` 和 `generation.registerCaller`，失败则撤回本批注册。停用或卸载仅释放本次注册，取消相关测试。注册和清理后通知设置页和模型选择器刷新。
2. **连接与测试**　`connections.vendors()` 返回图标和各用途的测试能力。保存校验、官方地址判断、空模型列表匹配与路由共用动态目录。旧连接缺厂商 ID 时只沿用内置推断。插件测试须匹配显式厂商、用途和格式，沿用 [连接测试](../../packages/connections/connections/src/probe.ts) 的模拟模式、超时与编辑取消。Host [传输层](../../packages/generation/generation-route/src/index.ts) 限定连接地址、注入认证并拒绝重定向。回调收不到密钥，界面收不到上游原文。省略测试时返回 `unsupported`，显示“此厂商不支持测试”，允许保存。内置测试照旧。
3. **生成与恢复**　画布和助手共用模型参数、能力及参考图、首尾帧槽位。沿用 [GEN](GEN.md) 和 [TSK](TSK.md) 的提交、进度、重试、入库和用量记录。卸载后保留连接、节点和任务，缺插件时暂停相关调用。重启或重新启用后按原连接和上游任务号继续查询。提交结果未知时禁止自动重发。

## 请 B0 确认

- **音频范围。** 建议开放音频厂商的添加、测试、保存和 `list_models` 查询。现有画布与助手生成工具只支持图像和视频。若本期还需音频生成节点和工具，需扩展画布与工具规格。
- **无报价与改动目录。** 建议沿用 `UNPRICED`，询问模式显示“价格未知”并确认，直接模式按设置执行，记录实际用量，未知金额不计为零元。请允许同步修改 `ui-canvas` 的金额预览和 `ui-cards` 的审批与结果文案。这两个包在任务列出的目录之外。
