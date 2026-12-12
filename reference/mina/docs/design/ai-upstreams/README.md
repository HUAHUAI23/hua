# 渠道（Upstream）与 API 格式：官方与中转同模型分流

> 日期：2026-10-10
> 状态：已实现
> 范围：图片/视频任务的调用分层（模型 / 格式 / 路由）、渠道注册表、平台连接与个人连接的渠道字段、后台与账户设置界面
> 前置：[AI 号池与分流](../ai-channel-pool/README.md)

## 解决的问题

此前一条连接只能是「某服务商」的连接，中转站只能当作“填了地址的官方连接”，前提是它与官方接口完全一致。一旦中转站在路径、报文或模型名上与官方不同，就只能新建一个 provider，再复制一批模型，结果是：同一个 Seedance 2.0 变成两个模型，定价、默认模型、画布选择都要复制，官方和中转也无法一起分流。

现在模型身份与“请求发往哪里、怎么发”分开：

- **模型不变**：`volcengine / doubao-seedance-2-0-260128` 无论走官方还是蘑菇云，都是同一个模型，计费、目录、画布不受影响。
- **渠道（upstream）**：密钥从哪里来 —— 官方、蘑菇云、其他兼容中转。每条连接属于一个渠道，创建后不可更改。
- **API 格式（format）**：渠道对某个模型家族说哪种“话”。蘑菇云对火山模型说自己的 `mogu-volcengine`（Seedream 同官方，Seedance 走它自己的视频任务接口），对 GPT Image 说自己的 `mogu-openai`。
- 同一模型的官方连接与中转连接**进入同一个分流池**，按比例分流、出错互相切换。

## 名词（代码与界面统一）

| 界面 | 代码 | 含义 |
| --- | --- | --- |
| 服务商 | `provider` | 模型家族：火山引擎、Google、OpenAI。决定有哪些模型 |
| 模型 | `ModelSpec` | 模型是什么：参数、媒体槽位、校验、计费 |
| 渠道 | `upstream`（`AiUpstream`） | 密钥从哪里来：官方 / 蘑菇云 / 其他中转 |
| 一键接入（蘑菇云） | `bundle`、`bundle_id` | 一个中转密钥按用途一次开通多条连接，作为一个整体管理 |
| — | `MediaApiFormat` | 一套报文协议：`volcengine-ark`、`google-genai`、`openai-images` |
| 连接 | 平台：`platform_ai_channels` 行；个人：`ai_provider_credentials` | 一把密钥 + 地址 + 权重，属于一个渠道 |
| 分流 | `orderChannels`、`platform_ai_model_routes` | 同一模型在多个连接之间的比例 |

> 历史原因，平台连接的表名与代码类型仍叫 `channel`（`PlatformChannel`），界面统一称「连接」；界面上的「渠道」专指 upstream。

## 分层

```
TaskLifecycle
   ↓ TaskProvider
MediaResolvingTaskProvider                 媒体身份、来源、槽位、顺序
   ↓
ProviderRouter                             统一入口：校验 → 选连接 → 调用 → 失败切换
 ├─ ModelRegistry   → ModelSpec            模型语义：参数、校验、计费、parseTask（不发请求）
 ├─ ChannelSelector → [连接1, 连接2, …]    这次按什么顺序试哪些连接（每个连接带渠道）
 └─ CallerRegistry  → ModelCaller          (连接渠道的格式, 模型) → 怎么发请求
                          ↓
                     格式 Client            HTTP、鉴权、错误归一
                          ↓
                 上游：火山官方 / 蘑菇云 / 其他中转
```

依赖方向由 `scripts/check-api-boundaries.ts` 守住：

- `tasks/models/**` 不得引用 `api-formats/` 或 `routing/`：模型语义不知道任何报文格式。
- `tasks/api-formats/<format>/**` 不得引用 `routing/`。官方格式（`volcengine-ark`、`google-genai`、`openai-images`、`dev`）之间互不引用；中转格式（如 `mogu-openai`）可以复用它所仿照的官方格式，但不能引用其他中转的格式。

## 目录

```
packages/contracts/src/schemas/
├─ ai-upstreams.ts          渠道注册表：AI_UPSTREAM_DEFINITIONS、upstreamsFor、apiFormatOf、
│                            upstreamServes、upstreamAddressRule、effectiveUpstream …（前后端共用）
└─ provider-endpoints.ts     MediaApiFormat、各格式官方地址与请求路径、自定义路径校验

apps/api/src/modules/tasks/
├─ models/                   模型：是什么、怎么校验、怎么计费
│  ├─ model-spec.ts           ModelSpec（不再有 start/poll/cancel）
│  ├─ volcengine/  seedream / seedream-pro / seedance / seedance-25 .spec.ts
│  ├─ google/      gemini / veo .spec.ts
│  ├─ openai/      gpt-image.spec.ts
│  └─ dev/         image / video .spec.ts
├─ api-formats/              格式：怎么发请求
│  ├─ model-caller.ts         ModelCaller、ProviderCallContext、UpstreamConnection、clientSource
│  ├─ caller-registry.ts      (格式, 模型) → caller；vendorFormat
│  ├─ register-callers.ts     所有格式的 caller 注册
│  ├─ connection.ts           平台连接 / 个人连接 → UpstreamConnection；个人自填地址走 DNS 钉定传输
│  ├─ volcengine-ark/         client、errors、*.caller.ts、*.mapper.ts
│  ├─ google-genai/
│  ├─ openai-images/
│  └─ dev/
├─ routing/
│  ├─ provider-router.ts      ProviderRouter
│  └─ channel-selector.ts     ChannelSelector（原 MediaRouteResolver）
└─ providers/                 TaskProvider 接口、媒体解析
```

## 渠道注册表

```ts
// packages/contracts/src/schemas/ai-upstreams.ts
volcengine: { kind: 'official', formats: { volcengine: 'volcengine-ark' }, keyUrl: … }
google:     { kind: 'official', formats: { google: 'google-genai' }, keyUrl: … }
openai:     { kind: 'official', formats: { openai: 'openai-images' }, keyUrl: … }
mogu:       { kind: 'relay',    formats: { volcengine: 'mogu-volcengine', openai: 'mogu-openai' }, sites, modelAliases, models, keyUrl, llmBaseUrl,
              bundle: { members: [image→volcengine/image, image→openai/image, video→volcengine/video, llm→llm] } }
custom:     { kind: 'custom',   formats: { google: …, volcengine: …, openai: … } }
```

| 地址规则（`upstreamAddressRule`） | 地址 | 自定义路径 | 界面 |
| --- | --- | --- | --- |
| `fixed`（官方） | 固定为格式官方地址，连接不得填写 | 不允许 | 只填密钥；显示「请求发往官方地址 …」 |
| `sites`（中转按模型分站点，如蘑菇云） | 每个站点有已知地址；连接只保存被改动过的站点地址（`siteUrls`） | 不允许 | 每个站点一行，已填好、可改、可一键恢复 |
| `preset`（中转只有一个已知地址） | 预填、可改 | 允许 | 「接口地址」+「自定义接口路径」 |
| `required`（其他中转） | 必填 | 允许 | 同上 |

**站点（site）**：一个中转把同一家族的模型放在不同地址上时，用站点描述「哪些模型 → 哪个地址」。请求地址按模型解析（`upstreamBaseUrl(upstream, provider, baseUrl, model, siteUrls)`）：连接改过该站点就用连接的，否则用站点默认地址。与默认相同的地址不保存，中转换地址时改注册表一处即可。个人连接里被改动的站点地址同样经过公网地址校验，请求走 DNS 钉定传输；站点默认地址视为可信，走普通 fetch。

**预设**：渠道可以带 `modelAliases`（中转的模型名）和 `models`（只提供部分模型）。前端选中该渠道时把它们填进新连接的「模型映射」与「可用模型/服务的模型」，用户可改；保存的就是看到的，后端不会再隐式补别名。

- 官方渠道 id 与 provider id 相同（`volcengine`、`google`、`openai`），新连接默认是官方。
- `models` 可限定中转只提供部分模型；未声明即全部。
- 渠道创建后不可更改（平台连接的更新接口没有 `upstream`；个人连接的新版本不得换渠道）。已提交任务按固定的连接查询，因此格式也随之固定。
- 渠道出现前保存的连接通过 `effectiveUpstream` 读取：没有地址视为官方，有地址视为「其他中转」。

## 蘑菇云

| 家族 | 格式 | 站点 → 默认地址 | 模型（中转名） |
| --- | --- | --- | --- |
| 火山 · 生图 | `mogu-volcengine` | `image` → `https://751855.wengaocloud.com/volcengine/v3` | Seedream 5.0（`doubao-seedream-5-0-lite-260128`）、Seedream 5.0 Pro（官方名） |
| 火山 · 视频 | `mogu-volcengine` | `video` → `https://751855.wengaocloud.com/v1` | `doubao-seedance-2-0`、`doubao-seedance-2-0-fast`、`doubao-seedance-2-5`（蘑菇云不提供 1.5 Pro） |
| GPT Image 2 | `mogu-openai` | `images-v3` → `https://751855.wengaocloud.com/v3` | `gpt-image-2-001` |
| GPT Image 2.5 | `mogu-openai` | `images-v1` → `https://751855.wengaocloud.com/v1` | `gpt-image-2.5-flare-economy`、`gpt-image-2.5-sunburst-economy` |

- 获取密钥：初始链接为 `https://751855.wengaocloud.com/`。管理员在「AI 服务配置 → 蘑菇云 → 蘑菇云访问与邀请」设置访问链接与默认邀请码，在用户详情设置该用户的蘑菇云邀请码。前端通过 `GET /api/ai-upstreams/mogu/portal` 获取当前用户的链接：优先使用直接邀请人的蘑菇云码，否则使用默认码；两者均为空则不附加 `invite_code`。不追溯更上层邀请人，也不使用访问者自己的码。此规则与邀请奖励是否开启或结算无关，管理操作仅管理员可用并记录审计。
- 语言模型默认地址 `https://751855.wengaocloud.com/v1`，不选模型时用 `deepseek-v4.1-flash`（`llmDefaultModel`）；访问链接配置不改变 API 地址。
- 真人素材备案：用连接自己的密钥调用同一主机的 `/v1/assets`，见 [真人素材备案](../media-review/README.md)。
- 蘑菇云不出现在各服务商的渠道选择里（`pickableUpstreams` 只给官方与其他中转），只通过下面的「一键接入」添加。
- `mogu-openai`（`api-formats/mogu-openai/gpt-image.caller.ts`）复用 OpenAI 的 client、mapper 与输入图读取，只处理差异：
  - 返回图片 URL（输出映射本就支持）；
  - 尺寸只接受中转列表：同尺寸直接发，否则发同宽高比、像素最接近的尺寸（元数据记录 `requestedSize/sentSize`），没有同宽高比时该请求不交给蘑菇云；GPT Image 2.5 的 `auto` 不发尺寸，用中转默认值；
  - GPT Image 2.5 每次只出一张：任务要几张就发几次，第一次失败按渠道失败处理（可切换到其他连接），之后失败保留已生成的图片；只发送文档列出的字段（`quality`、`response_format=url`），透明背景、非 PNG 输出、`xhigh/max` 质量交给其他连接；
  - 多张参考图用重复的 `image` 字段（OpenAI 是 `image[]`）。
- `mogu-volcengine`：蘑菇云的 Seedream / Seedance 能力与请求体与官方一致，只是地址和模型名不同。平台模型 ID 始终是官方的，计费、目录、画布都按官方，只在发往蘑菇云时换名字。
  - Seedream 5.0 / 5.0 Pro 直接复用 Ark 的 caller（`registry.register(caller, 'mogu-volcengine')`）；
  - Seedance 由 `api-formats/mogu-volcengine/seedance.caller.ts` 包装官方 caller：请求体、参数、计费完全同官方，只把提交/查询换成 `POST /v1/videos/generations`、`GET /v1/videos/generations/{id}`，模型名换成 `MOGU_SEEDANCE_MODELS`（连接里若手动映射则以连接为准），并把蘑菇云以文本返回的 `duration`（或 `usage.billable_output_seconds`）读成秒数；
  - 错误为 `{ error: { type, message } }`，`type` 作为上游错误码（`insufficient_balance`/`quota_exceeded` 归为额度不足，`model_not_allowed` 等归为模型不可用）。蘑菇云不支持的能力由它自己报错。
- 待确认：Seedream 5.0 Pro 在蘑菇云上的模型名按官方名处理。
- 语言模型的名字：连接里存官方名，发往蘑菇云时按[语言模型目录](../language-models/README.md)换成蘑菇云的名字；默认模型也由目录指定。
- 报错（任务失败时用户看到的话）：
  - 失败会带上发生在哪个渠道（`upstream`，由 `ProviderRouter` 标在错误或失败结果上）和谁付费（平台 / 自带密钥）。自带密钥走中转时，提示里的服务商名用渠道名（如「蘑菇云账号余额不足……请到蘑菇云充值」）；只有火山官方连接才提示「火山方舟：开通管理 → 安心体验模式」。
  - 平台连接的密钥、余额、模型开通问题不是用户能处理的，统一提示「平台的 X 服务暂时不可用，请稍后重试；如果一直失败，请联系管理员」，具体原因留在任务诊断和后台连接状态里。
  - 余额不足的识别：HTTP 402、`insufficient_balance`、`quota_exceeded`、网关的「account is in arrears」/欠费都算额度用尽，平台连接据此切换到其他连接，而不是当作密钥错误。
  - Seedream 对每张图单独审核、被拦截时仍返回 200：所有图片都被拒时，任务用图片自己的错误码（如 `OutputImageSensitiveContentDetected`）失败，显示为「生成结果未通过安全审核」，而不是「处理请求失败」。

## 一键接入（bundle）

带 `bundle` 的渠道（目前只有蘑菇云）是一级入口：用户只填一个密钥，就按用途开通全部连接。

- **成员**：注册表 `bundle.members` 列出每个用途开通哪些 (家族, 能力)。图片 = 火山生图 + GPT Image 两条连接，视频 = 火山视频，语言模型 = 一条 OpenAI 兼容连接。每条都是普通连接（个人：`ai_provider_credentials`；平台：`platform_ai_channels`），带同一个 `bundle_id`，路由、分流、熔断、任务固定与普通连接完全一样。
- **计划**（`apps/api/src/modules/ai-credentials/bundle-plan.ts`）：`bundlePlan(upstream, uses, siteUrls, llmBaseUrl)` 给出每个成员的模型、模型名映射与被改动的站点地址。个人连接与平台连接用同一份计划创建，保持一致。
- **密钥**：一个蘑菇云只有一个密钥，所有用途共用。要用另一个密钥，就从一级入口再添加一个蘑菇云：每个都是独立的一组连接，按正常的分流配置分担流量。（早先允许按用途填不同密钥，容易让人分不清哪个密钥对应哪些模型，已取消。）
- **地址**：默认全部用注册表地址，收在「高级设置」里；只保存改动过的站点地址与语言模型地址。
- **语言模型**：个人连接不选即用渠道默认模型（蘑菇云为 `deepseek-v4.1-flash`），也可从中转的 `/models` 列表里选主模型（快速/评审在高级设置）；平台把平台自己的各档语言模型（AI 助理/主/快速/评审）映射到中转的模型名，不选即按原名调用。列表接口：`POST /account/ai-credentials/bundles/models`、`POST /admin/system-settings/bundles/models`。
- **管理**：`PATCH …/bundles/:bundleId` 改名称、密钥、用途、地址、语言模型；去掉的用途——个人连接归档（若它是该用途唯一的连接，该用途回到平台 AI），平台连接删除。平台另有 `DELETE …/bundles/:bundleId` 与 `enabled`（整体暂停）。
- **安全**：编辑时留空密钥沿用已保存的密钥，但只有地址仍是中转默认地址时才沿用；改成用户自己填写的地址必须重新输入密钥（`AI_CREDENTIAL_KEY_REQUIRED`），已保存的密钥不会被发往用户填写的地址。读取模型列表同理。
- 成员连接属于哪个用途由 (家族, 能力) 决定（`bundleMemberOf`）；平台连接没有能力字段，按它服务的模型判断（`bundleMemberServing`）。

## 分流规则

`ChannelSelector.forSubmit`：

1. 资金池在创建任务时已定：平台连接池或个人连接池，二者不混用。
2. 候选 = 池中服务该 `(provider, model)` 的连接：启用、有密钥、模型在其列表内（空列表即全部），且 **渠道提供该模型**（`upstreamServes`）。
3. 连接渠道的格式中必须有该模型的 caller（`CallerRegistry.find`），否则剔除。
4. `caller.unsupported?.(task)` 返回原因的连接本次剔除（例如某中转不支持参考音频）。全部被剔除时返回「请求未发出」`PROVIDER_REQUEST_UNSUPPORTED`，不会把请求发给做不了的上游。
5. 权重：模型有单独分流用它，否则用连接默认权重；按 SWRR 选出第一个，其余按权重、备用（0）、冷却中依次排后。

**轮转键**：第 4 步按单剔除时，可选集合每单可能不同。SWRR 在成员变化时会重置，交替到来的不同请求会让同一个周期不停重置、总选第一个。因此剔除了成员时，轮转键附加可选集合（`narrowedRotationKey`），每种集合各自维持比例。

失败切换、熔断、遥测、查询/取消固定到受理连接，规则与号池一致，见 [AI 号池与分流](../ai-channel-pool/README.md)。

## 新增一个中转渠道

0. **要做成一键接入**：在注册表条目加 `bundle.members`，界面会自动出现一级入口与后台标签页，无需改前端组件。
1. **与官方格式一致**（蘑菇云当前的情况）：在 `AI_UPSTREAM_DEFINITIONS` 加一条，`formats` 指向官方格式；在 `apps/web/src/components/settings/ai-upstreams.ts` 的 `upstreamTitle` / `upstreamHint` 补名称与说明，i18n 增加对应文案。无需写后端代码。
2. **某个家族的报文与官方不同**：
   - 在 `provider-endpoints.ts` 增加格式 id（如 `mogu-volcengine`）、官方地址与路径表；
   - 新建 `api-formats/<格式>/`：client、errors（错误必须带 `statusCode`，`ProviderRequestNotSentError` 只用于确实未发出的请求，否则失败切换判断会错）、需要不同的 caller；与官方相同的模型直接把官方 caller 注册到新格式下：`registry.register(new ArkSeedreamCaller(model), 'mogu-volcengine')`；
   - 在注册表里把该渠道的 `formats[provider]` 指向新格式；
   - `register-callers.test.ts` 会检查该渠道提供的每个模型都有 caller。
3. 连接测试（`connection-probe.ts`）按格式选择鉴权头与模型列表路径；新格式若鉴权方式不同需要在那里补充。

## 界面

- **后台 · AI 服务配置**：第一个标签页是「蘑菇云」：密钥列表（开通的用途、状态、整体暂停、测试、编辑、删除）与「添加蘑菇云密钥」。表单：密钥 → 开通的用途 → 平台模型对应 → 名称；「高级设置」收起各地址与「真人素材备案」开关（默认开启）。
- **后台 · 各服务商 · 添加连接**：先选「渠道」（官方 / 其他中转），官方只需密钥；中转出现「接口地址」「自定义接口路径」，模型映射直接展开。编辑时渠道只读。蘑菇云开通的连接在这里也会出现（参与该服务商的分流），带「蘑菇云 · 图片生成」标签，菜单只有「在蘑菇云中管理」。
- **模型分流**：每个模型除了按连接的比例条，还有一行「按渠道：官方 60% · 蘑菇云 40%」。
- **账户 · AI 服务 · 连接服务商**：第一步顶部是推荐的「蘑菇云」卡片（一个密钥开通图片、视频和大语言模型），下面「或按用途连接其他服务商」。蘑菇云表单：密钥 → 开通的用途 → 主模型（默认 deepseek-v4.1-flash，可从中转列表选）→ 名称；高级设置同后台。列表中一个蘑菇云密钥显示为一张卡片（用途标签、测试全部、管理、归档/删除全部）；用途分流里它算一份，调整比例时其各成员一起变。

## 数据

开发阶段数据可丢弃，用 `db:push` 同步：

- `platform_ai_channels.upstream text`：媒体连接的渠道；语言模型连接为空。
- `platform_ai_channels.site_urls jsonb`：被改动过的站点地址（站点 id → 地址）。
- 个人连接的渠道与站点地址保存在版本的 `providerConfig.upstream` / `providerConfig.siteUrls`（不可变的版本，固定即随版本固定）。
- `platform_ai_channels.bundle_id text`、`ai_provider_credentials.bundle_id text`：一键接入开通的连接共享的 id；普通连接为空。蘑菇云开通的语言模型连接也带 `upstream`。
- 已有数据库（canary）的定向升级脚本放在 `temp/ai-upstreams-upgrade/`（不入库）：只加列、补渠道，带备份与恢复；全新部署只需 `bun db:push`。

## 验证

- 合约：`packages/contracts/tests/ai-upstreams.test.ts`
- 分层与注册一致性：`api-formats/register-callers.test.ts`、`scripts/check-api-boundaries.ts`
- 路由：`routing/media-routing.test.ts`（官方 + 蘑菇云同池按 3:1 分流且各用自己的地址与模型名；按单剔除）
- 连接：`api-formats/connection.test.ts`
- 一键接入：`ai-credentials.service.test.ts`（蘑菇云 bundles）、`system-settings.routes.test.ts`（一个密钥按用途与家族开通平台连接）
- 界面：`tests/ai-upstreams-ui.spec.ts`（截图在 `temp/ai-upstreams/`）
