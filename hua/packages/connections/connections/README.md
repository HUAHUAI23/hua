# @hua/connections

连接选择器管理 BYOK 与 cloud 连接的公开记录，并按来源、能力、模型、健康状态和权重选择候选。提交重试可通过 `excludedConnectionIds` 跳过本任务已确认未受理的连接。记录只保存钥匙串引用，不保存密钥。连接基地址只允许 HTTP 或 HTTPS。

BYOK 与 cloud 是互斥来源。一次选择只返回请求来源的候选，失败时不会静默切换到另一来源。TSK 只对确认未受理的提交尝试排除失败连接并选择同来源候选。上游已收到请求但结果未知时不得切换。TSK 在每次尝试前原子保存连接 ID，受理或结果未知后绑定不可变，后续轮询和取消复用该连接。

## 自备密钥的生成服务

本人填写「其他中转站」时，设置页可调用 `connections.probeRelay({ baseUrl, secret, reviewPath?, reviewSecret? })`。检查只读取内置厂商的模型目录与方舟素材组列表，不保存草稿。返回 `compatible` 时，`matches` 按格式列出本地模型键。图片、视频、备案各自的 `first_generation` 表示「首次生成时确认」，不能显示为可用。`mismatch` 可转到助手接入，`auth` 提醒本人核对密钥。仅对火山格式的 HTTPS 中转地址检查备案。备案路径追加到服务地址，默认 `/`，不填备案密钥则沿用服务密钥。

不同格式并行检查目录，共用相同的请求。某种格式拒绝密钥不影响其他格式的检查。没有匹配时，若所有有响应的格式均拒绝密钥，或备案查询明确拒绝密钥，则返回 `auth`。单次请求超时保留其他请求已确认的能力，所有请求均无响应才返回 `unreachable`。停用服务会取消整次检查。

`connections.upsert` 保存图片或视频时可通过 `companion` 同时配置另一项能力，包含 `kind`、`format`、`models` 和可选的路径、别名、权重与启用状态。编辑时省略它保留另一项能力。相同名称或地址不会合并。生成服务按首次保存顺序排列，后加的能力沿用服务的位置，重启后顺序不变。列表按能力返回连接，`id` 用于选线、测试、编辑和删除，`serviceId` 标识共享配置。备案沿用视频连接 ID，状态通过 `mediaReview.settings` 查询。

同一服务只有一条 `hua_connections` 记录。名称、厂商、地址、插件设置和凭据引用由服务持有。更新任一连接的共用字段会同时更新两项能力，换密钥后重新计算健康状态。独立编辑能力不重置另一项的熔断和在途请求。省略 `companion` 时保留插件暂不支持的能力，显式提交时按插件当前的声明校验。删除最后一项能力时才清理密钥。助手模型、音频和云端连接不参与分组。

## 选择与回报

`ctx.connections.preview(request)` 返回将要使用的服务 ID、能力连接 ID、名称与来源。不推进轮询，不占用熔断探测。将结果的 `serviceId` 作为 `selectedServiceId` 交给 `select` 或 `ctx.genTasks.create`，可限制提交只用此服务。确认默认服务后提交才计入轮询，另选时不消耗其他服务的权重。没有独立服务记录的连接以连接 ID 标识服务。

选择器按来源、能力和模型分别维护轮询进度。自备密钥的图片和视频服务使用 `modelShares`，以模型键为索引。首项 100%，后续默认 0%。`connections.setModelShare(id, model, percent)` 接受能力连接 ID 和 0 到 100 的整数，按最大余数法调整其余非零项。唯一非零项不能清零，调低到正数时由第一项备用服务承接余量。插件新增模型或删除、编辑服务后没有非零项时，由列表中首个提供该模型的服务承担 100%。停用、熔断和插件下线保留已设比例。可用非零项按保存的比例分流，全部不可用时才按列表顺序使用备用项。用户明确指定服务时仍以该服务为准。

其他连接除到期探测外，优先选择 `healthy` 连接，其次是 `degraded` 连接。在同一健康状态下，只对 `healthScore` 最高的连接按 `weight` 平滑加权轮询。

每次调用 `ctx.connections.select(request)` 后，调用方都要保留返回的原始快照 `selection`，并在请求结束时向同一个选择器回报一次。成功时调用 `ctx.connections.selector.reportSuccess(selection)`，请求失败时调用 `ctx.connections.selector.reportFailure(selection, errorCode)`。确认没有发送请求时调用 `ctx.connections.selector.release(selection)`，释放选择而不更改失败计数。释放半开探测会让连接立即重新可探测。

选择器按对象身份识别快照。副本、`list()` 或 `candidates()` 的结果都不能用于回报。选择器会忽略重复回报，以及连接熔断或替换前发出的请求的迟到回报。

## 熔断与探测

插件和独立的 `ConnectionSelector` 使用同一份 `Config` 校验配置。各字段均为可选的正整数。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `failureThreshold` | `3` | 触发熔断的连续失败次数 |
| `cooldownMs` | `30000` | 熔断后的冷却毫秒数，最大为 `2147483647` |
| `testTimeoutMs` | `10000` | 手动测试的总超时毫秒数。中转站识别按单次请求计时，含响应体读取。最大为 `2147483647` |

同一连接支持的所有模型共享健康状态和连续失败次数。

- 失败次数未达阈值时，连接降为 `degraded`。成功会清零计数并恢复 `healthy`。
- 连续失败达到阈值时，连接进入 `open`，冷却期间跳过该连接。
- 冷却到期后，下一次匹配的 `select()` 优先选出该连接，进入 `half_open`。只有这一次请求可探测该连接。`candidates()` 仅预览候选，不占用探测机会。
- 探测成功后恢复 `healthy` 并清零计数，失败则立即回到 `open` 并重新冷却。未发送请求而释放探测时回到可立即重试的 `open`。若调用方漏报探测结果，连接会停留在 `half_open`，后续请求无法选中它。

仅当健康状态改变时，插件才发出 `hua/generation/connection-health` 事件。载荷只含连接 ID `connectionId`、新状态 `state` 和失败时的错误码 `errorCode`。当四类能力的 BYOK/cloud 来源保存成功且值实际改变时，插件发出 `hua/connections/source-changed` 事件（重复设置同一来源无副作用、不发事件）。

设置页和画布共用 Remote 流 `followSources`，先收到四类能力的当前来源，之后按顺序收到来源变更。收到 `kind: 'vendors'` 时刷新生成厂商和模型目录。收到 `kind: 'review'` 时重新查询视频连接的备案状态。保存或删除视频连接后，Host 也会发出 `hua/connections/review-changed`，让暂停中的任务重新检查连接。

生成厂商注册时，按插件模块名把名称、图标、用途和模型系列写入 `hua_vendor_plugins`。插件停用后声明仍在，`vendorPlugins` 返回它们和指向各厂商的连接 ID、生视频协议与默认地址，`active` 表示该模块当前持有注册。

## 厂商与模型范围

`registerGenerationVendor` 也接受 [GenerationRelay 声明](../../../docs/design/upstream-plugins.md#2-复用火山协议)。`protocol` 指向已启用且声明 `shareProtocol` 的内置厂商。中转站复用其模型和调用器，单独保存服务地址和密钥。Host 配置的 `reservedVendors` 按模块名保留内置编号与名称。

连接的 `vendor` 指向在当前 Host 通过 `ctx.connections.registerGenerationVendor` 注册的图片、视频厂商。插件在 `ctx.effect` 中返回该方法给出的清理函数。`apiVersion` 与当前 Host 不一致时拒绝注册并写明两边的版本。厂商 ID、名称或模型键重复时整批回滚。卸载保留已保存的连接，重新启用后可继续使用。详见 [EXT-2](../../../docs/modules/EXT-2.md)。

仅提供已有模型时传入 `models: []`，在 `channels` 中逐项声明原模型键和新格式的调用器。原模型必须已注册，连接显式指定中转厂商 ID。渠道复用模型参数和画布条目，停用只释放自己的格式与调用器。

图片和视频连接只允许 HTTPS 或本机回环 HTTP。Host 与 Remote 新建和编辑自备密钥连接时，省略 `vendor` 必须列出模型键，由键中的厂商 ID 确定并保存绑定。空列表须指定厂商。所有模型必须属于该厂商和用途，格式必须匹配已启用的厂商声明。Remote 在写入密钥前完成校验。测试和选路使用同一绑定，厂商停用后不改绑到同格式的其他厂商。

Remote `vendors()` 返回每个厂商各用途的官方地址、API 格式、获取密钥的页面和模型，设置页据此新建连接，不另存一份。生成服务的分组由 Host 根据配置条目确定，只有 `hua-generation-vendor-` 前缀的内置条目进入官方组。插件可在 `service` 中声明双语名称 `label` 和图标底色 `tone`（`info` 或 `success`），省略时使用插件名和默认底色。

- `models` 为空表示该厂商的全部模型，目录新增的模型自动可用。对话连接设置 `includeCatalog` 时，`models` 与实时目录取并集，`chatModelNames` 只改变自定义模型的显示名称。登记表不知道模型的厂商（`compatible`）必须至少列出一个模型。
- `modelAliases` 按模型 key 记录中转站使用的模型名，只用于图片、视频和音频。提交时由 caller 换成该名称，任务和计价仍用模型 key。
- 早先保存、没有 `vendor` 的连接按官方域名识别，其次按 API 格式识别。视图中的 `channel` 说明地址是官方还是中转站。
- 更新时省略 `baseUrl` 会沿用已保存的地址。换到另一个来源地址必须同时提交新密钥。
- 图片、视频中转的设置视图返回可编辑的地址。助手继续隐藏域名。厂商的 `offers` 声明各用途可设置的操作、默认路径和查询路径推断规则，设置页和 Host 共用。路径从域名根开始，支持 `{model}`，仅查询路径必须包含 `{id}`，占位符不能嵌套。写入凭据前统一检查最终生效的地址前缀和自定义路径。原文或百分号解码一次后的内容含有当前或新密钥时，拒绝保存并提示从地址和路径中移除密钥。省略 endpoints 保留原配置，传空对象恢复默认路径。

## 只读云端连接

云端连接的可选模型变化时，`followHealth` 在原有状态旁返回 `cloudModels`。空数组表示该能力暂停接受新任务，不修改用户保存的来源。

Host 调用 `provideCloudConnections(ctx, { catalog, gatewayBaseUrl })`，为 `llm`、`image`、`video` 各注册一条无 `secretRef` 的 `hua-cloud` 连接。`catalog` 传 `@hua/entitlement` 的 `CatalogCache`，`gatewayBaseUrl` 传 `ctx.huaAccount.gatewayBaseUrl`。`audio` 暂无云端连接。

- **模型列表**：取自已验签 `models` 制品，按每个模型的 `kind` 归入对应连接。`kind` 缺失或不认识的模型不提供。`CloudCatalogModelsSchema` 是字段定义，内容不符时保留上一份列表并记录警告。
- **固定 ID**：连接 ID 由网关地址和能力推导，重启和更新目录后不变，在途任务可按保存的 ID 找回连接。
- **模型下架**：下架的模型不能新建调用，连接本身保留，已有任务继续轮询和取消。
- **只读**：`upsert`、`remove` 和 Remote 设置接口拒绝新建、改写或删除云端连接。连接只在内存中，SQLite 不保存也不还原云端地址。

其他包需要目录中的更多字段时用 `followCloudModels(ctx, catalog, apply)`，校验和沿用上一份列表的规则与上面相同。

测试可用 `FakeConnectionsService` 在内存中验证来源切换与严格同源路由。

## 边界

选择器在内存中记录冷却截止时间，在选择时检查是否到期。推理请求由调用方执行。连接服务在本地数据库保存配置。

## LLM 连接

Host 提供 `piAiProviders` 和 `credentials` 且 LLM 来源选定为 BYOK 时，选择器将启用的 BYOK LLM 连接按 `hua-<连接 ID>` 注册到 `ctx.llm`。同一上游的多个账号各自保留独立路由。模型列表填写上游模型 ID，留空时使用该厂商目录中的全部模型。密钥只传 `secretRef`，由 pi-ai 在每次请求时通过凭据服务解析。支持 HTTPS 和本机回环 HTTP，地址不能包含凭据、查询串或片段。

| 协议 | `format` | 基地址示例 |
| --- | --- | --- |
| OpenAI 兼容 | `openai-completions`、`openai-compatible`、`openai`、`openai-responses` | `https://gateway.example/v1` |
| Anthropic | `anthropic-messages`、`anthropic` | `https://api.anthropic.com` |
| Google | `google-generative-ai`、`google-genai`、`google` | `https://generativelanguage.googleapis.com/v1beta` |

通过 `ctx.connections.selector.register(input)` 新增并保留返回的注销函数，调用 `replace(input)` 热更新。禁用连接、修改其能力或来源、注销及卸载都会撤销路由。LLM 来源切到 cloud 时，已保存的 BYOK 路由会撤销；编辑连接或重新挂载插件也不会发布这些路由。此时 `ctx.llm.stream` 只放行 `hua-cloud`，旧会话使用其他路由（含底座自带的对话路由）发起新请求会得到 `HUA_GEN_CONNECTION_MISSING`，不会读取 BYOK 密钥或发出上游请求，需要重新选择模型。切回 BYOK 会按最新保存的连接配置恢复路由。

## 手动测试

指定中转路径时，对配置的路径发送 HEAD，不创建任务。查询用临时标识，遇到查询 404 或不支持 HEAD 时仅报告可访问、未验证密钥。失败诊断包含请求路径和可用的 HTTP 状态码。自定义路径和默认地址前缀中的密钥原文会被遮盖，解码后仍含密钥时隐藏整条路径。

`connections.probeChat` 可在保存前读取对话模型列表，省略密钥时只允许复用同源已保存连接的密钥。指定模型名代表用户主动测试，一次请求可能收费，无自动重试。只返回模型名或诊断码，不写入连接状态。

`await ctx.connections.test(id)` 返回 `{ ok, outcome, latencyMs, message, status?, path? }`，其中 `status` 为收到的 HTTP 状态码。插件连接只调用对应厂商的免费 `probe`，缺省返回 `unsupported`，仍可保存。未自定义路径时，内置测试只用 GET 请求读取模型列表，不生成内容，也不产生生成费用。默认的图片和视频连接先读取 `<地址>/models`，没有时再读取域名根部的 `/v1/models`。测试不创建任务，不影响轮询或熔断状态，也不验证单个模型是否有推理权限。界面按 `outcome` 选择文案：

| `outcome` | 含义 |
| --- | --- |
| `ok` | 返回了模型列表，地址和密钥可用 |
| `unverified` | 图片或视频地址可以访问，但没有模型列表，密钥未检查 |
| `skipped`、`unsupported` | 未发送请求：当前是模拟模式；这种连接没有免费的检查方式 |
| `auth`、`keychain` | 密钥被拒绝或缺失；无法读取系统钥匙串 |
| `quota`、`rate_limited` | 余额或额度不足；请求过于频繁 |
| `unreachable`、`endpoint` | 地址没有响应；响应不是模型服务 |
| `unavailable`、`cancelled` | 上游服务出错；连接已更改或已删除 |

只有 `HUA_MODEL_MODE=real` 才会读取钥匙串并发出 GET 请求。请求禁止重定向，模型列表最多读取 4 MiB。测试时限包括钥匙串读取和响应体读取。重复测试同一连接、修改或删除连接以及卸载插件都会取消之前的测试。诊断不回传密钥、地址、响应体或底层异常。

## 设置 Remote API

设置 Remote 随 `credentials` 服务挂载和释放。设置页通过 `connections.removeConnection(id)` 删除连接及保存的密钥，`remove` 为客户端命名空间服务保留的方法名。

`connections` Typert namespace 暴露模型目录查询、掩码连接列表、增删改、连通性测试和各能力的 BYOK/cloud 来源选择。BYOK 密钥只由 Host controller 接收并写入 `ctx.credentials`。响应使用 provider 生成的掩码预览，不返回密钥值或 `secretRef`。连接配置与来源选择保存在本地 SQLite，密钥值单独保存在钥匙串。

连接地址禁止携带凭据、查询串或片段，Remote 只显示协议和掩码。编辑 BYOK 连接时，同源地址可沿用已保存的密钥。协议、主机或端口变更导致来源改变时，须重新提供密钥。更换密钥时先校验配置，再写入独立的钥匙串项，保存失败时撤销新项。卸载插件只释放运行中的路由和探测，显式删除才移除保存的记录。画布与 Agent 创建任务前通过 `resolveSource` 检查所选来源，缺少可用连接时报 `HUA_GEN_CONNECTION_MISSING`，已有任务沿用保存的来源。

## 对话模型计价与上限解析

`resolveChatModelRoute`（异步，直接调用 `ctx.llm.resolveModelInfo`）与 `resolveChatModelRouteSync`（同步，使用由 `llm/adapters-updated` 与 `llm/models-updated` 预热的模型能力快照）为链服务和参考视频服务统一解析当前对话模型的价格、视觉模态与上下文/输出 token 上限。

- **价格优先级**：用户在本机 `hua_llm_model_prices` 表保存的价格优先于内置模型目录价格；内置目录中的零价格（如 `NO_COST`）视为未知，只有用户显式保存 `0` 才按免费计价。两处均无价格时抛出携带 `provider`、`model` 与 `modelKey` 的 `LlmModelPricingError('HUA_LLM_PRICE_UNAVAILABLE')`。
- **上限解析**：输入上下文上限取 `LlmResolvedModelInfo.context.contextWindow`，输出上限取 `defaultMaxTokens` 或目录 `maxTokens`，再与调用方经校验的 `Config` 预算上限取较小值；缺少有效上限或上下文窗口不大于单次输出上限时抛出 `LlmModelPricingError('HUA_LLM_LIMITS_UNAVAILABLE')`。
- **设置 Remote**：`connections` 命名空间同时提供 `listChatModelPrices`（各已注册提供方的全部对话模型及其价格来源，供设置页列表使用；价格未知的排在最前，其次是自己填写的，最后是内置价格）、`listModelPrices`、`getModelPrice(provider, model)`、`saveModelPrice(input)` 与 `removeModelPrice(provider, model)`，支持 `CNY` 与 `USD` 币种读写及恢复内置价格。
- **同步估价的模型上限**：剧本工作台先用 `resolveChatModelRuntime` 读取模型元数据，随后用 `resolveChatModelRuntimeSync` 从缓存复核能力和 token 上限，两者均不要求价格。仅调用 `resolveChatModelRouteSync` 估价时要求价格。不在内置目录、也不属于 BYOK 连接的模型，若没有任何价格，报缺价（`HUA_LLM_PRICE_UNAVAILABLE`）；自己填过价的模型在保存价格、适配器注册或模型列表更新时于后台解析上限，只调用 `resolveModelInfo`，不调用 `listModels`。

`SelectionRequest.allowedConnectionIds` 将候选预览和实际选线限制在指定连接中，供素材备案锁定账号空间。空列表表示无可用连接。已经尝试过的连接继续由 excludedConnectionIds 排除。

插件可用 `keyHeader` 指定单密钥请求头，或用 `settings` 声明表单，以 `authHeaders` 映射请求头到字段名或提供 `sign` 生成签名。普通值放在连接的 `settings`，同组密钥只在设置页通过 `secrets` 整组写入凭据库，编辑时省略整组沿用。更换来源或厂商须重填密钥。
