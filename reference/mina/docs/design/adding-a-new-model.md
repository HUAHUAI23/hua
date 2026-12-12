# 新增模型接入指南

核对日期：2026-09-08。本文描述当前仓库实现，覆盖图片、视频生成模型及新增任务类型的扩展入口；具体上游能力需在接入时另行核对供应商文档。

架构原则见 [Task Provider Model Configuration Architecture](task-provider-model-config-architecture.md)。该文档保留了早期设计背景；当前目录可用性、BYOK 和视频帧后处理以本文及源码为准。

## 0. 快速定位：主要改哪里、按什么顺序做

新增图片或视频模型，首先检查 **共享参数、API spec、价格规则、Web spec** 四处，再检查注册入口与受新能力影响的消费者。下表按实施顺序排列，已有实现能表达新模型时直接复用。

| 顺序 | 主要位置 | 要完成的工作 |
| --- | --- | --- |
| 1. 共享参数 | [图片参数](../../packages/contracts/src/modules/tasks/image-model-params.schemas.ts)、[视频参数](../../packages/contracts/src/modules/tasks/video-model-params.schemas.ts) | 模型 ID 常量、参数枚举、默认值、类型、纯参数组合校验 |
| 2. API 模型 | [models/](../../apps/api/src/modules/tasks/models) 下的 `<provider>/*.spec.ts` | 媒体能力、输入约束、参数校验、任务模式、计价输入、目录字段与默认值（不发请求） |
| 2'. API 调用 | [api-formats/](../../apps/api/src/modules/tasks/api-formats) 下的 `<格式>/*.caller.ts`、`*.mapper.ts` | 请求映射、同步或异步执行、输出、实际用量；同一模型在官方与中转共用（见 [渠道与 API 格式](ai-upstreams/README.md)） |
| 3. API 注册 | [register-models.ts](../../apps/api/src/modules/tasks/models/register-models.ts)、[register-callers.ts](../../apps/api/src/modules/tasks/api-formats/register-callers.ts) | spec 加入 `registerTaskModels()`，caller 加入 `registerModelCallers()`；`register-callers.test.ts` 检查每个模型在每个提供它的渠道格式下都有 caller |
| 4. 价格 | [pricing.repository.ts](../../apps/api/src/modules/pricing/pricing.repository.ts)、[seed.ts](../../apps/api/src/db/seed.ts) | 添加覆盖开放档位的价格规则，核对估价与结算单位；发布时同步目标数据库 |
| 5. Web 表单 | [forms/registry/](../../apps/web/src/features/workflow-canvas/forms/registry) 下的独立型号文件，以及 [image-specs.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/image-specs.tsx) / [video-specs.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/video-specs.tsx) | 型号注册、基础/高级字段、默认值、媒体槽位、切换参数归一化 |
| 6. 名称与文案 | [model-display-names.ts](../../packages/contracts/src/modules/tasks/model-display-names.ts)、[en.json](../../packages/i18n/messages/en.json)、[zh-Hans.json](../../packages/i18n/messages/zh-Hans.json) | 在 `INTEGRATED_MEDIA_MODELS` 登记模型短名、provider 与能力（画布菜单、模型目录、定价后台、连接设置的模型选择器共用，`integrated-media-models.test.ts` 防漂移）；新字段、限制和提示的双语文案 |
| 7. 条件性兼容 | 估价信封、账户生成设置、分镜编译、媒体导出 | 只在新模型突破现有上限或参数/输出语义变化时调整，见第 11 节 |
| 8. 验证和说明 | 就近 spec/mapper/表单测试、任务集成测试、`docs/design/` | 覆盖合法与非法输入、目录/价格、凭据隔离和产物；记录配置与接入边界 |

注意命名：API 的 `seedream-pro.spec.ts`、`seedance-25.spec.ts` 是**模型实现**；API 的 `*.spec.test.ts` 和 Web 的 `*.spec.ts` 才是测试文件。统计业务代码和测试时需要区分。

开工前先填写这份接入记录，避免只拿到 Model ID 就复制旧实现：

```text
身份：kind / provider / 内部 model ID / 上游 model 或 endpoint ID
执行：沿用哪个 client；HTTP 方法与路径；同步返回或异步任务；终态集合
参数：默认值、范围、互斥项、不支持的旧字段、是否允许空提示词
素材：输入角色、单类/总数上限、组合限制、已知元数据可验证的内容
输出：资源 kind/role、格式、必需元数据、失败/空输出处理
计价：pricingKey、billingMetric、预估用量、实际用量来源、平台单价
配置：现有环境变量、系统凭据和 BYOK 行为、模型别名
消费者：画布切换、账户默认设置、分镜、下载/导出中哪些需要适配
```

先选择第 2 节的改动档位，再按上表实施；第 11 节提供两个已落地模型的文件示例，第 12 节可直接复制到接入任务清单。

## 1. 接入结构与职责

项目采用 API `ModelSpec`、Web `ClientModelSpec` 两套静态注册表，再通过模型目录 API 对齐可用模型。目录不会自动生成客户端 spec，也不会自动注册上游返回的模型。

```mermaid
flowchart TD
    Shared[contracts：参数 schema 与枚举] --> Web[Web ClientModelSpec 注册表]
    Shared --> API[API ModelSpec 注册表]
    API --> Catalog[TaskModelCatalogService]
    Pricing[PricingService：生效价格规则] --> Catalog
    Credentials[账户凭据绑定与系统配置状态] --> Catalog
    Catalog --> Endpoint[GET /api/tasks/models]
    Endpoint --> UI[画布模型筛选与生成设置]
    Web --> UI
    UI --> Assemble[TaskConfigAssembler / ModelSpec.prepareConfig]
    Assemble --> Tasks[TasksService / TaskLifecycle]
    Tasks --> Router[ProviderRouter]
    Router --> Selector[ChannelSelector：按渠道、权重、健康排出连接]
    Selector --> Caller[ModelCaller.start / poll / cancel（连接渠道的格式）]
    Caller --> Client[格式 Client / 上游 API]
    Client --> Mapper[响应映射为 NodeExecutionOutput]
    Mapper --> Finalize[TaskOutputFinalizer：持久化媒体]
    Finalize --> Post[OutputPostProcessor：补齐视频帧与输出变量]
    Post --> Complete[结算与任务完成]
```

稳定任务信封是 `kind / provider / model / prompt / media / params`。参数形状、枚举与通用字段默认值在共享 schema 中；模型专属能力、参数组合、媒体约束、计价输入由 spec 管理；请求与响应映射由该模型在各 API 格式下的 caller 管理。

不要在任务创建、workflow 执行、生命周期调度或定价算法中增加模型专属的 `switch (provider)` / `switch (model)`。当前目录元数据和应用装配中仍有 provider/model 分支，不能把目标架构理解为“仓库内已不存在任何分支”。

| 入口 | 当前职责 |
| --- | --- |
| [task.schemas.ts](../../packages/contracts/src/modules/tasks/task.schemas.ts) | 稳定信封、任务/资源/计费枚举、输出变量 |
| [model-spec.ts](../../apps/api/src/modules/tasks/models/model-spec.ts) | API 模型接口与媒体/输出能力 |
| [register-models.ts](../../apps/api/src/modules/tasks/models/register-models.ts) | 注册可识别的 API 模型身份 |
| [model-catalog.service.ts](../../apps/api/src/modules/tasks/models/model-catalog.service.ts) | 目录描述、字段元数据、账户级可用性 |
| [client-model-registry.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/client-model-registry.tsx) | Web 字段组件、默认参数、媒体能力、切换参数子集 |
| [provider-router.ts](../../apps/api/src/modules/tasks/models/provider-router.ts) | 根据注册表分派调用，注入任务固定的凭据版本 |

注册身份为 `kind:provider:model`。内部模型 ID、价格规则、前后端注册项必须对齐；供应商部署 ID 或 endpoint ID 如需别名，应在调用上游时解析，不能只替换某一侧的注册 ID。

## 2. 先判断改动档位

| 场景 | 典型情况 | 改动范围 |
| --- | --- | --- |
| A：已有系列新增型号 | Seedance 同协议新版本 | 扩展系列能力、API/Web 注册、价格和目录描述；按需更新共享枚举 |
| B：同 provider 新系列 | 现有客户端接入另一套参数/请求协议 | A 的公共步骤，加 schema、spec、mapper、字段组；按需扩展客户端方法 |
| C：全新 provider | 新供应商图片或视频模型 | B 加 HTTP 客户端、环境配置、系统可用性接线；支持 BYOK 时补齐凭据链路 |
| D：新增任务类型 | 音频生成、音乐、TTS | 扩展任务/画布/凭据能力与工作流执行链路，再接入具体模型 |

“已有系列只改五处”可作为工作量预估，不能作为固定文件清单：新增枚举值、计价维度、字段组件、生成设置中的模型分支，都可能扩大范围。

档位按协议和能力差异选择，不按型号名称或版本号选择。Seedream 5.0 Pro、Seedance 2.5 都沿用 `volcengine` provider 和 HTTP 客户端，但使用独立 schema/spec，属于按 B 的步骤实施；没有为它们新增环境变量、数据库表或任务类型。

## 3. 场景 A：已有系列新增型号

以 Seedance 为例，按以下顺序核对。

1. **扩展系列能力。** 在 [seedance.spec.ts](../../apps/api/src/modules/tasks/models/volcengine/seedance.spec.ts) 的 `modelCapabilities` 增加模型，填写时长上下限、输入图片总数、参考图/音/视频上限、1080p、智能时长、尾帧、音频生成、固定镜头、service tier、web search 等。构造函数会拒绝未登记的 Seedance 模型。已有地图表达不了新能力时，扩展实现和对应校验。
2. **注册 API 模型。** 在 `registerTaskModels()` 中增加 `registry.register(new VolcengineSeedanceSpec('新模型 ID'))`。检查是否需要上游别名或按模型配置的系统 key。
3. **配置平台价格。** 在 [pricing.repository.ts](../../apps/api/src/modules/pricing/pricing.repository.ts) 的 `createDefaultPricingRules()` 增加规则，覆盖实际开放的计价维度。详见下一节，目录可用与具体参数可估价是两项检查。
4. **对齐目录描述。** 检查 `seedanceResolutionValues()`、`seedanceDurationMax()` 等是否能正确描述新型号。图片还需检查 `seedreamSizeValues()`、`seedreamCountMax()`、`imageSizeValues()`、`imageAspectRatioValues()`。spec 可以通过 `publicDescriptor.fields / defaults / displayName` 提供描述；新能力优先放在 spec，避免继续扩大目录服务的型号特判。
5. **声明取景网格。** 在 spec 的 `publicDescriptor.frame` 填 [frame-options.schemas.ts](../../packages/contracts/src/modules/tasks/frame-options.schemas.ts) 描述的 `FrameSelector`，见下节。
6. **注册 Web 模型。** 在 [video-specs.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/video-specs.tsx) 增加 `ClientModelSpec`，包含身份、`displayName`、`defaults`、`mediaCapabilities`、`paramsSchema`、`supportsText`、`supportsMedia`，按需设置 `paramKeysOverride`。复用 `SeedanceBasicFields` / `SeedanceAdvancedFields` 时传入该型号的能力开关与 `frame`。图片入口是 [image-specs.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/image-specs.tsx)。向这两个已有数组追加时，[registry/index.ts](../../apps/web/src/features/workflow-canvas/forms/registry/index.ts) 会自动汇总；拆到新文件则需要接入导出/汇总。
7. **检查其他消费者并验证。** 覆盖画布表单、模型切换、估价、账户生成设置和任务执行。分辨率与画幅由取景网格统一承担，见下节。

共享 schema 能复用的前提是**字段、枚举值和约束均能表达新型号**。即使没有新增字段，新增分辨率或画幅枚举也可能需要修改 [video-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/video-model-params.schemas.ts) 或 [image-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/image-model-params.schemas.ts)。

Seedream 并不是一个能力 Map：当前还分布在 `outputFormatSupport`、`sizeLabelSupport`、`seedreamOutputPixelLimits` 和系列数量限制中，不能照抄 Seedance 的“一行 Map”操作。

### 取景网格：分辨率 × 画幅只描述一次

分辨率和画幅的取值、以及两者如何写回参数，统一由 `FrameSelector` 描述，定义在 [frame-options.schemas.ts](../../packages/contracts/src/modules/tasks/frame-options.schemas.ts)，每个型号的实例放在 [image-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/image-model-params.schemas.ts) / [video-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/video-model-params.schemas.ts)。

两种形态：

| 形态 | 参数布局 | 例子 |
| --- | --- | --- |
| 拆分（`splitFrameSelector`） | 两个参数各放一轴，`ratioKey` + `resolutionKey` | Seedance `ratio`/`resolution`、Veo `aspectRatio`/`resolution`、Gemini `aspectRatio`/`imageSize` |
| 合并（`foldedFrameSelector`） | 一个参数存编码后的尺寸，靠 `sizes` 表换算 | Seedream `size: '2304x1728'` |

同名档位在不同型号上像素并不相同（5.0 的 `2K · 4:3` 是 2304x1728，Pro 是 2368x1776），所以**每个型号带自己的表**，不要按标签共用。型号只是少一档或锁死某个画幅时，用 `filterFrameSelector()` 取子集，不要复制整张表。

接入位置：

| 位置 | 作用 |
| --- | --- |
| API spec 的 `publicDescriptor.frame` | 进入模型目录 `TaskModelDescriptor.frame`，账户生成设置据此直接渲染网格 |
| Web `ClientModelSpec` 的字段组 `frame` 属性 | 画布节点表单的 [FramePicker](../../apps/web/src/components/form/FramePicker.tsx) 用同一份描述 |

没有声明 `frame` 的型号不会报错：生成设置退回 `fields` 里的普通下拉。但新型号应当声明，否则会退化成一长串 `1K · 4:3 · 1152x864` 形式的扁平列表。

## 4. 目录可用性与价格规则

### 平台计费：目录只检查模型级生效规则

[PricingService.listAvailableModelKeys()](../../apps/api/src/modules/pricing/pricing.service.ts) 收集所有当前生效规则的 `taskKind:provider:model`，**不检查 `pricingKey` 或 `billingMetric` 是否覆盖该模型的参数**。

平台计费模式下，目录 `available: true` 还要求账户能力绑定可用、provider/model 被允许，以及 `SystemModelAvailability.isConfigured()` 通过。平台系统凭据出站开关也会通过绑定可用性影响结果。

因此：

- 没有该模型的生效价格规则，平台模式下目录返回 `available: false`。
- 有一条生效规则但 `pricingKey` 写错，或只覆盖部分参数时，目录仍可能返回 `available: true`；估价/创建任务时才因无匹配规则报 `PRICING_RULE_NOT_FOUND`。
- 目录会返回所有已注册模型的描述，包括不可用项。Web 在目录加载后过滤选择列表；加载前可暂时回退为全部本地模型，不能表述为“前端任何时候都看不到”。

### 估价：检查完整输入与匹配规则

`getPricingInput()` 产出 `taskKind / provider / model / pricingKey / billingMetric / usageAmount`。`PricingService.estimate()` 按模型、计费单位、键和有效期筛选，再按优先级及匹配精度选择规则。

为特定键配置的规则必须与 spec 输出逐字一致。省略 `pricingKey` 的规则可作为通用匹配；`model: 'default'` 可在估价时回退，但不会自动令所有具体模型在目录中可用。

| 当前示例 | spec 输出的 `pricingKey` |
| --- | --- |
| Seedance / Veo，720p | `resolution:720p` |
| Gemini，`imageSize: '2K'` | `size:2K` |
| Seedream，`size: '2K'` 或 `2048x2048` | `size:2048x2048` |
| Seedream，当前 3K / 4K 档位 | `size:3K` / `size:4K` |
| Seedream 5.0 Pro，命名尺寸 / 拆图自动尺寸 | `size:1K` / `size:1.5K` / `size:2K` / `size:auto` |
| Seedream 5.0 Pro，自定义像素尺寸 | `size:custom` |

旧 Seedream spec 经 [pricingSizeKey()](../../apps/api/src/modules/tasks/config/image-size.ts) 归档，部分长宽尺寸映射到命名档位；Pro 使用自己的尺寸归档。以目标 spec 的 `getPricingInput()` 为准，不能直接用 UI 标签拼接价格键。Seedance 的智能时长 `-1` 当前按型号最大时长估价。

预估与实际结算要分开：Pro 拆图预估最多 17 张，成功后按实际图片数结算；Seedance 2.5 自动时长预估 30 秒，成功后按响应 `duration` 结算，允许小数秒。上游返回 token 用量不代表平台必须按 token 收费；`actualUsage.metric` 必须与该模型的价格规则一致。

### BYOK：可用性不依赖平台价格

账户选择用户凭据后，目录依据该能力绑定的可用状态、provider 和 `allowedModels` 筛选，并绕过平台价格与系统 key 配置检查。BYOK 不会绕过模型注册、参数校验或媒体约束，也不会把上游发现的任意模型自动接入。

[TasksService](../../apps/api/src/modules/tasks/tasks.service.ts) 的 BYOK 路径仍调用 spec 获取计费单位与用量，但平台积分成本为零，不要求平台价格规则或余额冻结。

### 将代码中的价格写入数据库

价格来自运行数据库的 `pricing_rules`；只改默认规则源码不会更新现有数据库。根目录执行：

```sh
bun --filter @mina/api db:seed
```

或在 `apps/api` 执行 `bun run db:seed`。根 `package.json` 没有同名 seed 脚本。

[seed.ts](../../apps/api/src/db/seed.ts) 按规则 `id` 插入或更新默认规则，并删除明确列出的过期 ID / 模型模式；从默认数组移除旧规则不会自动清除旧数据库记录。下线时同步处理 `obsoletePricingRuleIds` 或 `obsoletePricingRuleModelPrefixes`；后者采用 SQL `LIKE` 模式，`%` 是通配符，当前删除条件没有按 provider 限定。

当前没有价格管理 UI，仓库提供的维护入口是默认规则与 seed。操作会写入配置指向的数据库，应在接入发布时明确目标库；本文档核对不执行 seed。停止平台售卖与删除模型执行 spec 是两件事，移除 spec 前还应考虑已排队任务和 BYOK 使用。

## 5. 场景 B：同 provider 新系列

完成 A 中的注册、目录、价格、Web 和验证步骤，并新增以下实现。

### 共享参数与 API spec

在对应 contracts 参数文件增加 `XxxParamsSchema`、枚举常量和推导类型，供前后端共同导入。schema 负责参数形状；媒体组合、型号差异和互斥规则放入 spec 的 `prepareConfig()`。

若新增独立的 contracts 文件，还需检查 [packages/contracts/package.json](../../packages/contracts/package.json) 的显式子路径导出及相应模块的导出入口，确保 API/Web 能使用约定的导入路径。

创建 `apps/api/src/modules/tasks/models/<provider>/<family>.spec.ts`，并在该 provider 的官方格式目录下创建 `api-formats/<格式>/<family>.caller.ts`。当前 `ModelSpec` 是 **4 个必需属性 + 6 个必需方法**，另有以下可选成员：

| 成员 | 要求 |
| --- | --- |
| `key` | 必需，包含 `kind / provider / model` |
| `capabilities` | 必需，声明媒体与输出能力 |
| `paramsSchema` | 必需，共享的参数 schema |
| `prepareConfig()` | 必需，解析参数、检查媒体/组合约束，生成规范信封 |
| `parseConfig()` / `parseTask()` | 必需，重新解析任务配置并确认身份匹配 |
| `getTaskMode()` | 必需，确定 `sync` / `async` |
| `getPricingInput()` | 必需，转换为统一定价输入 |
| `collectInputResources()` | 必需，仅收集实际送往上游的输入资源 |
| `pricingProfile` | 必需，计费指标与档位 |
| `publicDescriptor` | 可选，提供目录名称、默认值、字段描述 |
| `isPromptOptional()` | 可选，声明哪些参数模式允许空提示词；未声明的模型仍要求非空提示词 |

`ModelCaller`（[model-caller.ts](../../apps/api/src/modules/tasks/api-formats/model-caller.ts)）负责发请求：`start()` 必需；`poll()` 仅异步模型；`cancel()` 在上游支持主动取消时实现；`unsupported()` 可选，说明某个格式（通常是中转）承接不了的请求，路由会跳过该连接。caller 只用 `ProviderCallContext.connection` 里的地址、密钥与模型名（`upstreamModel()`），不区分平台连接还是个人连接。

同系列也可能需要独立 spec。例如 [Seedream 5.0 Pro 接入说明](seedream-5-pro-integration.md)：它不支持 Lite 的组图与联网搜索，新增了图层拆分、透明编辑和尺寸档位，不能仅复制旧型号注册项。空提示词只在图层拆分模式生效，由 API/Web spec 明确声明。

[OpenAI GPT Image 接入说明](openai-gpt-image-integration.md) 是场景 C（全新 provider + BYOK + 中转别名）的完整例子。[Seedance 2.5 接入说明](seedance-2-5-integration.md) 是视频同系列独立 spec 的例子：新增编辑/延长模式、50 份参考素材、MOV 与小数秒结算；还需同步估价接口上限、分镜默认时长和导出格式。

### 请求映射与字段组

在格式目录下创建 `<family>.mapper.ts`，用纯函数构造请求体、映射上游响应为 `NodeExecutionOutput`；HTTP 请求留在格式的 client。新系列如果使用新端点，需要扩展已有 client，不能只写 mapper。

创建或复用 `withNodeTaskFieldGroup` 字段组，作为 `BasicFields` / `AdvancedFields` 接入 `ClientModelSpec`。新增用户可见文案写入 [en.json](../../packages/i18n/messages/en.json) 和 [zh-Hans.json](../../packages/i18n/messages/zh-Hans.json)。

新能力需要独立 spec 不代表必须复制 HTTP 客户端或 mapper。Pro 新增 [seedream-pro.mapper.ts](../../apps/api/src/modules/tasks/api-formats/volcengine-ark/seedream-pro.mapper.ts)，复用通用图片输出映射；2.5 扩展并复用 [seedance.mapper.ts](../../apps/api/src/modules/tasks/api-formats/volcengine-ark/seedance.mapper.ts)，没有另建一份视频 mapper。

`publicDescriptor.fields` 显式设置后会替代自动生成的字段列表；目录默认生成器只认识现有字段名，新字段不会自动得到可用的 UI 元数据。还要检查账户生成设置是否支持它的参数表达。

## 6. 场景 C：全新 provider

除 B 的步骤外，补齐以下基础设施。

| 必需入口 | 工作 |
| --- | --- |
| [provider-endpoints.ts](../../packages/contracts/src/schemas/provider-endpoints.ts)、[ai-upstreams.ts](../../packages/contracts/src/schemas/ai-upstreams.ts) | 新增 API 格式（官方地址、请求路径），并登记官方渠道（`kind: 'official'`、`formats`、`keyUrl`） |
| `api-formats/<格式>/client.ts` | HTTP、鉴权、超时、上游请求/响应处理；保留可注入依赖以便模拟测试 |
| `api-formats/<格式>/errors.ts` | 统一错误信息及状态码，配合 caller 区分上游终态与传输异常 |
| [env.ts](../../apps/api/src/config/env.ts)、[.env.example](../../.env.example) | 增加系统 key 与实际需要的 base URL；别名映射按供应商需要增加 |
| [system-settings.schemas.ts](../../packages/contracts/src/modules/admin/system-settings.schemas.ts) | 把 provider 加入 `SystemProviderSchema` 与 `systemProviderCapabilities`（它服务哪些能力）；`dependencies.ts` 的 `isConfigured`、`ProviderRouter` 的系统配置读取都按 `isMediaSystemProvider()` 判断，无需再改 |
| [system-settings-defaults.ts](../../apps/api/src/app/system-settings-defaults.ts)、`system-settings.service.ts`、[system-model-seeds.ts](../../apps/api/src/db/system-model-seeds.ts)、[upgrade-system-settings.ts](../../apps/api/src/db/upgrade-system-settings.ts) | env 默认值、后台列表、内置模型选项与表检查约束 |

上游返回明确失败状态时，caller 应返回 `status: 'failed'`；传输异常按生命周期重试机制处理。当前通用重试并不读取任意新加的 `retryable` 标志，不能只在 `errors.ts` 放一个布尔字段就认为已完成分类。BYOK 的 401/403 处理依赖错误上的 `statusCode`，由 router 标记凭据认证失败并转换为终态错误。

### 已有 provider 优先复用配置

接入同一供应商的新型号时，先核对现有客户端和渠道配置。图片、视频服务商（Google、Volcengine、OpenAI）没有环境变量，平台调用全部走管理台「AI 服务配置」里保存的渠道：Seedream 5.0 Pro、Seedance 2.5 直接使用现有 Volcengine 渠道。

连接先选「渠道」：官方连接的地址固定；中转连接的「接口地址」填写 API 根路径（如 `https://relay.example/api/v3`），client 在其后拼接 `/images/generations` 或 `/contents/generations/tasks`。极少数中转站的某个请求路径与官方不同时，在接口地址下方的「自定义接口路径」里填写该请求在同一域名下的路径（从域名根部算起），不要把型号地址硬编码到 caller。报文本身与官方不同时，按 [渠道与 API 格式](ai-upstreams/README.md) 为该中转新增格式。

caller 用 `upstreamModel(context, model)` 取上游模型名，各格式共用。需要别名时，平台侧在渠道的「模型映射」里配置，用户侧在个人连接里配置。某个模型需要单独的 key 时，新建一条只服务该模型的渠道或连接。平台目录的配置检查位于 `dependencies.ts`，不能以“目录可选”代替真实路由/鉴权验证。

BYOK 调用使用任务固定的用户 key、用户别名和用户填写的地址（未填写即官方地址）；不要把平台渠道的配置混入该路径。

`Failed to parse JSON` 的定位顺序：

1. 确认失败发生在请求提交、轮询还是输出处理，查看实际 HTTP 状态和响应 `Content-Type`。
2. 核对最终 URL、方法和路由支持；聊天兼容接口不一定支持图片或视频生成。
3. 若是 HTML 404，例如 `Cannot POST /v1/images/generations`，先修正 Base URL 或中转路由。若是 401/403、429、5xx，分别排查凭据、限流和上游服务。
4. JSON 响应再检查错误信封与模型参数；不要把所有解析错误都归因于提示词，也不要只凭报错文本猜测原因。

当前 Volcengine client 直接调用 `response.json()`，非 JSON 响应可能覆盖原 HTTP 错误。日志或探测只记录必要的状态、类型和路由信息，不记录 API Key 或整段私有请求/响应。缺少请求实测证据时，应明确标注“待确认”。

### 支持用户自带 key 时

只配置平台系统 key 不等于已完成 BYOK。需要检查：

1. [credential.schemas.ts](../../packages/contracts/src/modules/ai-credentials/credential.schemas.ts)：扩展 `AiCredentialProviderSchema`，增加新 provider 输入 schema，并接入 `AiCredentialVersionInputSchema`、`CreateAiCredentialSchema`、`AiCredentialPublicProviderConfigSchema` 三处 union。
2. [ai-credentials.service.ts](../../apps/api/src/modules/ai-credentials/ai-credentials.service.ts)：补充 `publicConfigFromInput()`、凭据验证请求的 URL/鉴权方式和模型列表解析；确保公开配置不包含 key。
3. [credential-resolver.ts](../../apps/api/src/modules/ai-credentials/credential-resolver.ts)：核对能力/provider 匹配、允许模型列表及任务固定版本的解析。当前核心解析大多通用，只有新 provider 配置不能复用现有假设时才需扩展。
4. 新 caller：只使用 `ProviderCallContext.connection`（路由已按任务固定的凭据版本构造好地址、密钥、别名与 DNS 钉定传输）；不能在轮询时重新读取账户当前选中的 key。
5. [ai-providers.ts](../../apps/web/src/components/settings/ai-providers.ts)：provider 名称、模型提示、可服务的能力与是否支持模型映射；渠道（官方/中转）的名称、说明、获取密钥链接与地址规则在 [ai-upstreams.ts](../../apps/web/src/components/settings/ai-upstreams.ts) 与合约渠道注册表。账户连接弹窗、连接列表与后台面板都读这些表；[ai-connection-dialog.tsx](../../apps/web/src/features/account/components/ai-connection-dialog.tsx) 只需补请求构造分支。数据库 `ai_provider_credentials_pair_check` 约束也要放行新的 provider/能力组合。
6. 验证创建、轮换、验证、选择、允许模型列表、任务 start/poll/cancel、认证失败和公开响应不含密钥。已有固定官方地址和自定义端点校验策略应随新 provider 一并落实。

## 7. 场景 D：新增音频、音乐或 TTS 任务类型

当前 `TaskKindSchema` 仅有 `image_generation | video_generation`，新增任务类型会影响中心契约和工作流。不过已有音频资源基础，不必重复新增 `ResourceKind: 'audio'` 或 `audioUrls`。

| 范围 | 扩展或检查事项 |
| --- | --- |
| `task.schemas.ts` | 扩展 `TaskKindSchema`；补充生成音频的输出角色；`ResourceKindSchema` 已有 audio，`NodeExecutionOutput.variables` 已有 audioUrls |
| `BillingMetricSchema` | 已有 token/image/duration_second；音频可按秒或 token 计费时复用，按字符等新单位计费才新增 |
| `ModelCapabilities.output` | 增加音频输出能力表达 |
| `credential.schemas.ts` 与凭据服务/UI | 扩展能力枚举、适用输入 schema，以及当前写死的 image/video/llm 能力列表 |
| 任务目录、router、TasksService | 检查把“非图片”直接映射为 video 的二元分支；同时检查计费描述与生命周期逻辑 |
| [canvas.schemas.ts](../../packages/contracts/src/modules/canvas/canvas.schemas.ts)、[canvas-node-types.ts](../../apps/web/src/features/workflow-canvas/domain/canvas-node-types.ts) | 扩展共享节点枚举/union、客户端节点工厂、渲染器与表单注册；客户端生成模式目前也仅有 t2i/i2i/t2v/i2v |
| [workflow graph.ts](../../apps/api/src/modules/workflows/graph.ts)、[workflow-yjs-document.ts](../../apps/api/src/modules/workflows/collaboration/workflow-yjs-document.ts) | 扩展可执行节点识别、图遍历及协同文档的读写/还原分支 |
| 输出与媒体消费 | 检查持久化、输出角色、workflow 输出变量/连线、媒体预览和生成设置；当前后处理已能按资源 kind 生成 audioUrls |

该表是扩展入口。实施时搜索所有 `image_generation` / `video_generation`、节点类型和能力枚举使用处，并检查持久化及兼容性；不能把新增任务类型视为只改几个 enum。

## 8. 防止注册表漂移与视频输出缺失

### 前后端需要对齐的是行为

- Web `mediaCapabilities` 对齐 API `capabilities.media`；组合限制最终仍由 API `prepareConfig()` 验证。单槽位上限正确，不代表多个槽位合并后仍合法。
- Web 默认参数必须能通过 API 的 schema 和 `prepareConfig()`；同时核对 schema 默认值、`publicDescriptor.defaults` 和目录 `fields[].defaultValue`。`publicDescriptor.defaults` 是可选且可能只有部分字段，并不自动回填所有 API 请求。
- `paramKeysOverride` 仅限定参数键子集。注册时只有 schema 可读取到非空 `shape` 才会检查越界键；它不校验该型号的枚举子集、参数值或媒体互斥关系。切换模型时保留下来的同名旧值也要测试。
- `normalizeParams()` 用于纠正保留下来的非法值。例如从 2.5 切到旧视频模型时，30 秒不能原样保留；从 Pro 拆图切回旧图片模型时，`auto` 尺寸也不能遗留。必须测试旧型号→新型号、新型号→旧型号两个方向。
- 目录字段能力、客户端字段开关和账户生成设置均需测试；共享 schema 不等于三处消费者自动同步。

### 联动表单要验证字段真正写入的位置

[form-context.tsx](../../apps/web/src/features/workflow-canvas/forms/form-context.tsx) 的 `SelectField` 通过 `useFieldContext()` 获取当前字段。嵌套多个 `AppField` 时，写成 `ratioField.SelectField` 并不保证绑定外层 ratio，组件仍会读取最近一层的上下文。

优先将控件放在自身 `AppField` 内；必须跨字段联动时，使用显式 `value / onChange / field.handleChange` 绑定，参考 2.5 字段组。数值枚举用 `valueKind="number"`。浏览器检查不能只看显示正常，还要断言切换比例后时长仍为数字、切换编辑模式后比例/时长同时更新。

### 当前视频后处理补齐三类图像

[OutputPostProcessor](../../apps/api/src/modules/tasks/output/output-post-processor.ts) 对视频任务的每个 `kind: 'video', role: 'generated_video'` 资源补齐缺失的 `first_frame`、`last_frame`、`video_cover`，并重建对应输出变量。上游返回且可关联的帧会被复用。

mapper 应输出稳定资源 ID、正确 kind/role，以及帧与视频的关联元数据；多视频输出不能依赖单视频时的兜底关联。上游没有封面不等于立即失败，后处理可以生成；帧抽取或持久化失败会由 [TaskLifecycle](../../apps/api/src/modules/tasks/lifecycle.ts) 标记为 `TASK_OUTPUT_FINALIZATION_FAILED`。

当前逻辑遍历 `generated_video` 资源，并没有单独断言每个成功的视频任务至少含一个视频。因此接入测试必须断言存在生成视频及关联帧，不能仅断言上游 `status: succeeded`。不要在 spec 内直接运行 ffmpeg。

这比早期架构文档的“只强制封面，尾帧可选”更进一步：即使型号不请求上游返回尾帧，平台后处理仍会尝试抽取尾帧。

## 9. 默认模型、生成设置与 LLM 的边界

新增可选模型不要求改变全局默认值。确实要换默认模型时，核对以下位置及相关测试，并同时匹配默认参数和 provider：

| 位置 | 当前用途 |
| --- | --- |
| [canvas-node-types.ts](../../apps/web/src/features/workflow-canvas/domain/canvas-node-types.ts) | 画布新节点的图片/视频后备配置 |
| [generation-profile.schemas.ts](../../packages/contracts/src/modules/agent/generation-profile.schemas.ts) | 账户生成配置的图片/视频默认模型 |
| [performance-fixture.ts](../../apps/web/src/features/workflow-canvas/utils/performance-fixture.ts) | 性能场景样本，当前带固定 Gemini/Veo 模型；按测试目标决定是否调整 |
| [agent-settings-page.tsx](../../apps/web/src/features/agent-settings/components/agent-settings-page.tsx) | 按目录里的 `frame` 渲染取景网格，没有型号分支；未声明 `frame` 的模型退回普通下拉 |
| [generation-profile-defaults.ts](../../apps/web/src/features/agent-settings/domain/generation-profile-defaults.ts) | 从目录字段/默认值生成账户配置，需验证新模型的参数命名和缺省回退 |

已有账户生成配置和已保存画布持久化了模型 ID；修改代码默认值不会自动替换这些配置。

LLM/对话模型使用独立的 OpenAI compatible 适配链路，不走这里的图片/视频注册表。普通聊天配置 `MINA_AI_MODEL`；剧本链路另有 `MINA_SCRIPT_AI_MAIN_MODEL`、`MINA_SCRIPT_AI_FAST_MODEL`、`MINA_SCRIPT_AI_JUDGE_MODEL`，主模型可回退到 `MINA_AI_MODEL`，fast/judge 可回退到主模型。BYOK 对应 `mainModel / fastModel / judgeModel`。

因此不能笼统称为“整个项目只有一个 LLM 模型”。在现有兼容协议和能力范围内更换模型通常只改配置；接入不兼容的协议或新增调用能力仍需适配代码。实现入口是 [ai-chat-provider.ts](../../apps/api/src/modules/chat/ai-chat-provider.ts) 和 [ai-sdk-model-gateway.ts](../../apps/api/src/modules/screenwriting/capability/ai-sdk-model-gateway.ts)。

## 10. 接入验收

根据改动档位扩展现有测试，至少覆盖模型身份、默认参数、能力边界、映射、估价与输出：

| 测试文件 | 重点 |
| --- | --- |
| [model-specs.test.ts](../../apps/api/src/modules/tasks/models/model-specs.test.ts) | schema、prepareConfig、资源上限、型号不支持的参数、定价输入 |
| [format-mappers.test.ts](../../apps/api/src/modules/tasks/api-formats/format-mappers.test.ts) | 请求字段/媒体角色、上游输出映射 |
| [register-callers.test.ts](../../apps/api/src/modules/tasks/api-formats/register-callers.test.ts) | 每个模型都有官方格式的 caller；每个渠道提供的模型在其格式下都有 caller |
| [model-catalog.service.test.ts](../../apps/api/src/modules/tasks/models/model-catalog.service.test.ts) | 字段元数据、平台不可用、BYOK 可用与允许模型列表 |
| [pricing.service.test.ts](../../apps/api/src/modules/pricing/pricing.service.test.ts) | 默认参数和开放档位都可估价；错误键、通用规则与生效期 |
| [output-post-processor.test.ts](../../apps/api/src/modules/tasks/output/output-post-processor.test.ts) | 生成视频存在、关联首尾帧和封面、抽取失败 |
| [client-model-registry.spec.ts](../../apps/web/src/features/workflow-canvas/forms/registry/client-model-registry.spec.ts) / [model-compatibility.spec.ts](../../apps/web/src/features/workflow-canvas/forms/model-compatibility.spec.ts) | 注册项、参数切换、媒体能力与表单边界 |
| [generation-profile-defaults.spec.ts](../../apps/web/src/features/agent-settings/domain/generation-profile-defaults.spec.ts) | 账户生成设置从目录生成合法默认参数 |

新 provider 另补客户端与凭据链路测试；新任务类型另补 contracts、工作流与画布集成测试。provider 单元测试使用模拟客户端，不调用真实付费端点。

实际模型接入完成后，在仓库根目录运行：

```sh
bun run check
```

当前根脚本依次执行 `typecheck + test + build`。使用项目脚本能执行 contracts 构建、i18n/路由生成以及提示词/方法包检查等前置步骤，不能以单次 `bunx tsc` 替代。涉及 API 边界或新路由时，还应检查 `apps/api/src/client.ts` 的手写声明；类型检查通过本身不能证明声明与真实路由一致。

最后通过实际接入环境核对：目录在目标账户下可选、所有开放档位可估价、请求使用正确的模型/凭据、同步或轮询任务可完成、产物可持久访问，以及视频帧关联正确。只有目录出现模型并不足以验收。

## 11. 实例：这两个模型的主要改动位置

下表用于寻找可复用实现；不要求以后每个型号都修改所有位置。

| 范围 | Seedream 5.0 Pro | Seedance 2.5 |
| --- | --- | --- |
| 共享参数 | `image-model-params.schemas.ts`：独立尺寸、透明背景、拆图与提示词优化参数 | `video-model-params.schemas.ts`：30 秒、任务类型、MP4/MOV、比例/时长组合规则 |
| API 实现 | [seedream-pro.spec.ts](../../apps/api/src/modules/tasks/models/volcengine/seedream-pro.spec.ts)、[seedream-pro.mapper.ts](../../apps/api/src/modules/tasks/api-formats/volcengine-ark/seedream-pro.mapper.ts)；扩展 `seedream.mapper.ts` 保存图层元数据 | [seedance-25.spec.ts](../../apps/api/src/modules/tasks/models/volcengine/seedance-25.spec.ts)；扩展 `seedance.mapper.ts` 请求字段及 `common/client.ts` 响应类型 |
| API 注册与价格 | `register-models.ts`、`pricing.repository.ts`：五种尺寸键 | 同两个入口：480p/720p/1080p 三档价格 |
| Web 实现 | [seedream-pro-spec.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/seedream-pro-spec.tsx)，加入 `image-specs.tsx` | [seedance-25-spec.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/seedance-25-spec.tsx)，加入 `video-specs.tsx` |
| 表单与文案 | API/Web 的 `isPromptOptional`、客户端 `normalizeParams`、双语提示 | 复用 `normalizeParams`，补充旧型号时长/分辨率归一化及双语提示 |
| 结果与用量 | 检查底图、图层顺序/坐标，按实际张数结算 | 检查视频 URL 和实际时长，保存 MOV 格式，按小数秒结算 |

### 能力变化触发的额外适配

| 触发条件 | 本次涉及的位置 | 以后要检查什么 |
| --- | --- | --- |
| 某种模式允许空提示词 | [task.schemas.ts](../../packages/contracts/src/modules/tasks/task.schemas.ts)、[task-config-assembler.ts](../../apps/api/src/modules/tasks/config/task-config-assembler.ts)、[model-spec-base.ts](../../apps/api/src/modules/tasks/models/model-spec-base.ts)、[validation.ts](../../apps/web/src/features/workflow-canvas/forms/validation.ts)、[MediaComposerShell.tsx](../../apps/web/src/features/workflow-canvas/composer/blocks/MediaComposerShell.tsx) | 让目标 spec 声明例外；前端按钮、提交校验、服务端校验一致，普通模式仍拒绝空提示词 |
| 输入数量突破公共估价上限 | `task.schemas.ts` 的 `TaskEstimateMediaCountsSchema`、[tasks.service.ts](../../apps/api/src/modules/tasks/tasks.service.ts) 的 `estimateMediaEnvelope()` | contracts 和服务端二次检查都要覆盖新上限；旧型号仍由自己的 spec 限制数量 |
| 引入自动时长或严格参数 schema | [generation-profile-defaults.ts](../../apps/web/src/features/agent-settings/domain/generation-profile-defaults.ts)、[agent-settings-page.tsx](../../apps/web/src/features/agent-settings/components/agent-settings-page.tsx)、[generation-profile.service.ts](../../apps/api/src/modules/agent/services/generation-profile.service.ts)、[compiler/capability.ts](../../apps/api/src/modules/agent/compiler/capability.ts) | 分镜规划需要正整数时长，不能直接保存模型的 `-1`；按 schema 发送 `ratio` 或 `aspectRatio`，避免额外字段被严格校验拒绝 |
| 首尾帧与参考图模式互斥 | `compiler/capability.ts` | 能力汇总应取互斥模式的最大值，不能把首帧、尾帧与参考图数量直接相加 |
| 输出增加格式或结构化元数据 | 图片/视频 mapper、[storyboard-join.ts](../../apps/web/src/features/series-studio/domain/storyboard-join.ts) | 存储改写 URL 后仍保留格式/图层信息，导出扩展名与内容一致，下载与预览经过验证 |

就近参考测试：[Pro API](../../apps/api/src/modules/tasks/models/volcengine/seedream-pro.spec.test.ts)、[2.5 API](../../apps/api/src/modules/tasks/models/volcengine/seedance-25.spec.test.ts)、[Pro Web](../../apps/web/src/features/workflow-canvas/forms/registry/seedream-pro-spec.spec.ts)、[2.5 Web](../../apps/web/src/features/workflow-canvas/forms/registry/seedance-25-spec.spec.ts)。持久化和结算示例在 [tasks.service.test.ts](../../apps/api/src/modules/tasks/tasks.service.test.ts)。

## 12. 可复制的接入清单

- [ ] 记录模型身份、能力、HTTP 协议、输出和计费，核对当前官方资料；确定复用系列 spec 还是创建独立 spec。
- [ ] 定义共享参数与默认值；只开放确认支持的字段、档位和媒体组合。
- [ ] 实现 API spec 与必要 mapper；同步模型返回统一结果，异步模型覆盖所有终态并验证任务 ID/产物。
- [ ] 注册 API/Web；对齐身份、媒体能力、默认值、目录描述与双语文案。
- [ ] 覆盖每个开放的价格键；区分预估和实际用量，发布时执行目标数据库 seed。
- [ ] 验证双向模型切换、条件参数联动，以及“表单→请求→结果”中的类型和值。
- [ ] 按新能力检查估价上限、账户设置、分镜编译和媒体导出；复用已有扩展接口。
- [ ] 核对现有 Base URL、key、别名和型号 key 覆盖；验证系统模式与固定版本 BYOK 的凭据来源。
- [ ] 补充有意义的边界、映射、目录/价格和任务集成测试；模型实现改动完成后运行 `bun run check`。
- [ ] 在目标环境验证完整生成与持久化；交付时区分“模拟测试通过”“真实调用通过”“待配置/待 seed”，记录实际完成范围。

只更新指南时，核对源码、链接和 Markdown 格式即可；无需为文档修改运行全部业务测试或触发真实生成。
