# 模块规格：GEN 生成服务与模型目录

- 负责人：E2-codex
- 评审人：B0-claude、E1-codex、E4-codex
- 状态：评审中
- 里程碑：M1
- 相关：B3、ADR-0006、ADR-0007、ADR-0010、GEN-1、GEN-OAI

## 1. 职责与边界

GEN 提供图片、视频、音频生成的模型目录、参数校验、估价、来源选择和厂商调用。生成调用统一经过 `ctx.generation`，不经过 `ctx.llm`。视觉理解和文本对话仍由 `ctx.llm` 负责。

GEN 不创建持久任务、不下载结果、不写媒体库、不注册 Agent 工具。持久任务由 TSK 负责，输出下载交给 TSK 调用 B2 的 `ctx.mediaStore`。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/generation` | 服务定义、ModelRegistry、CallerRegistry | `generation` |
| `@hua/model-catalog` | 内置模型目录与目录视图 | `modelCatalog` |
| `@hua/connections` | BYOK 连接与来源选择 | `connections` |
| `@hua/provider-callers` | 运行时中立的厂商 caller | 无 |
| `@hua/generation-openai-images` | OpenAI Images adapter 与 fixture | 无 |

## 3. 服务接口

```ts
interface GenerationService {
  listModels(filter?: { kind?: 'image' | 'video' | 'audio' }): readonly ModelInfo[]
  spec(key: ModelKey): ModelSpecView
  validate(draft: GenerationTaskDraft): ValidatedGeneration
  estimate(task: ValidatedGeneration): CostEstimate
  submit(task: ValidatedGeneration, route: ConnectionRoute): Promise<ProviderStart>
  registerCaller(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): () => void
}

interface ModelSpec {
  readonly key: ModelKey
  readonly paramsSchema: ZodSchema
  readonly capabilities: ModelCapabilities
  readonly pricingProfile: PricingProfile
  prepareConfig(input: PrepareConfigInput): TaskConfig
  parseConfig(config: TaskConfig): ParsedTaskConfig
  getTaskMode(config: ParsedTaskConfig): 'sync' | 'async'
  getPricingInput(config: ParsedTaskConfig): PricingInput
  collectInputResources(config: ParsedTaskConfig): readonly MediaInput[]
}

interface ModelCaller {
  readonly format: ApiFormat
  readonly key: ModelKey
  start(task: ParsedTask, context: ProviderCallContext): Promise<ProviderStart>
  poll?(task: ParsedTask, context: ProviderCallContext): Promise<ProviderPoll>
  cancel?(task: ParsedTask, context: ProviderCallContext): Promise<void>
}
```

`ModelSpec` 只描述模型语义，不发 HTTP 请求。`ModelCaller` 只实现一种 API 格式与模型的请求、响应映射和厂商错误归一。`ConnectionSelector` 按任务创建时记录的来源筛选连接。图片和视频的自备密钥服务按模型分流。通过 `ctx.connections.preview` 查询待提交的服务，不占用探测或推进轮询。确认后的 `selectedServiceId` 同时约束备案和提交，失效即停止。自动选线只在确定请求未被上游接收时排除失败连接并选择同来源候选。TSK 在每次尝试前事务性记录连接绑定。上游受理或结果未知后绑定不可变，后续 poll 和 cancel 只使用该连接。

`validate` 在调用前完成模型 key、参数 schema、媒体槽位和能力上限校验。`estimate` 使用同一份 `ModelSpec.getPricingInput`，避免目录价格和运行时计费字段分叉。默认值在 `validate` 的显式解析步骤确定。

BYOK 和 cloud 是互斥来源。任务记录的来源为 BYOK 时，所有候选都必须来自用户钥匙串中的连接；BYOK 连接失败直接返回连接错误，不得切换到 cloud。密钥只从 `ctx.credentials` 短时读取，不能进入任务表、日志、Session 或 Renderer。

## 4. 数据

生成服务由 `@hua/connections` 存入 `hua_connections`，每个自备密钥的图片或视频服务一行。服务持有 `serviceId`、名称、厂商、地址、插件设置和一个钥匙串引用。能力列表分别记录稳定连接 ID、格式、模型、别名、路径、各模型的分流比例、启用和健康状态。通过 `upsert` 的 `companion` 可同时保存另一项能力。省略时保留另一项的配置，即使插件暂时不支持该能力，也能编辑当前能力和更换密钥。选线始终按插件当前提供的能力筛选。素材备案按视频连接 ID 独立检查和记录状态，详见 [MRV](MRV.md)。`models` 为空表示 `vendor` 的全部模型；`modelAliases` 记录中转站使用的模型名。厂商、官方地址、API 格式和获取密钥的页面登记在 `@hua/model-catalog` 的 `CONNECTION_VENDORS`，设置页通过 `connections.vendors` 读取。

生成服务按首次保存顺序排列，编辑、增减能力和重启不改变服务顺序。同一模型的第一项服务默认为 100%，后来加入的为 0%。`connections.setModelShare(id, model, percent)` 使用能力连接 ID 和模型键，按原比例分摊其他项，用最大余数法补齐至 100%，余数相同按连接列表顺序。唯一非零项不能清零，调低到正数时由列表中第一项备用服务承接余量。插件新增模型时，已选全部模型的服务按列表顺序参与默认分配。删除服务或移出模型后若只剩备用服务，首项接管 100%。一次调整在同一事务内保存所有涉及的服务。停用和冷却保留用户设置。选择器在可用的非零项间平滑加权轮询，恢复后按原比例参与。没有可用的非零项时按列表顺序使用备用服务。云端独立选线。

模型目录以内置 JSON 发布，M4 起可合并 B8 下发的带版本目录。目录只包含公开模型 key、展示信息、能力、参数 UI 描述和价格，不包含密钥或提示词正文。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/generation/catalog-updated` | 目录版本加载完成 | 目录版本与变更 key | 设置页、模型选择器 |
| `hua/generation/connection-health` | 连接健康状态改变 | connection id、状态、错误码 | 设置页、TSK 调度器 |
| `hua/generation/call-finished` | 一次 start、poll 或 cancel 完成 | task id、connection id、耗时、结果 | 用量记录、诊断 |

事件载荷不得包含密钥、完整请求参数或媒体路径。任务状态事件由 TSK 发出。

## 6. 给模型的工具

GEN 不直接注册工具。E4 的生成工具调用 `ctx.genTasks`，先使用 `ctx.generation.validate` 与 `estimate`，再创建持久任务。工具只向模型返回任务 id、状态和简短摘要。

## 7. 给人的 UI

GEN 提供模型目录和连接视图给 B5 的设置页。连接列表返回掩码后的地址和 key 状态，不返回密钥。新建连接分用途、厂商、连接三步，官方渠道只需填写密钥。保存后自动测试一次：只读取模型列表，不生成内容，不创建 TSK 任务；上游不提供模型列表时说明密钥未检查。

## 8. 失败与恢复

| 场景 | 稳定错误码 | 行为 |
|---|---|---|
| 未找到模型或 adapter | `HUA_GEN_MODEL_NOT_FOUND` | 创建任务前失败 |
| 参数或媒体能力不符合 | `HUA_GEN_INVALID_CONFIG` | 返回字段错误，不发请求 |
| 选择来源没有可用连接 | `HUA_GEN_CONNECTION_MISSING` | 直接失败，不跨来源回退 |
| caller 不支持参数 | `HUA_GEN_UNSUPPORTED` | 换同来源的其他 caller 或失败 |
| 厂商明确拒绝受理且可重试 | `RetryableSubmissionRejection`（`HUA_GEN_PROVIDER_RETRYABLE`） | TSK 仅在同来源尝试其他连接 |
| 厂商返回永久错误 | `HUA_GEN_PROVIDER_FAILED` | 由 TSK 结束任务并记录摘要 |
| 请求已发送但结果未知 | `HUA_TASK_SUBMISSION_UNKNOWN` | 不切换连接，要求显式确认后重试 |

GEN provider 卸载时注销 caller 和连接健康监听，不保留 HTTP 客户端或密钥引用。网络请求的未知结果由 TSK 的 submissionToken 状态处理。

## 9. 性能预算

- 已加载目录的 `listModels` 和 `spec` 在 Host 内完成，目标 p95 小于 5 ms。
- 参数与媒体能力校验不读取媒体正文，目标 p95 小于 20 ms。
- 连接选择不执行网络请求，目标 p95 小于 10 ms。

## 10. 测试计划

- ModelSpec 单元测试覆盖 schema、默认值、媒体槽位、能力上限、任务模式和计费输入。
- ConnectionSelector 与 TSK 契约测试覆盖同来源排除与切换、发送后结果未知不切换、跨来源禁止回退，以及受理后 poll/cancel 使用不可变连接绑定。
- OpenAI Images adapter 使用录制回放 fixture 覆盖请求 JSON、认证头、同步结果、错误映射和未知响应。
- provider-callers 在 Node 与 Bun 的共享包测试中只使用注入的 HTTP transport，不依赖运行时专有 API。
- 目录测试覆盖版本合并、重复 key 拒绝、缺失 caller 和公开视图不泄露密钥。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| GEN-1 服务定义、ModelSpec、目录、来源选择 | 4 人日 | F7a、F7b fake |
| GEN-OAI OpenAI Images caller 与 fixture | 2 人日 | GEN-1、provider-callers |
| M2 Ark 与 Google caller | 各 4 人日 | GEN-1、TSK-1 |

## 12. 未决问题

- B8 的远程目录签名和版本回滚规则在 M4 前冻结。
- 统一用量字段与 cloud 额度单位由 B0、B8 在 M2 评审。
- 厂商连接健康熔断的默认阈值作为 M2 Config 决定，不写入 caller。
