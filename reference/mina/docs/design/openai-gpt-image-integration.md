# OpenAI GPT Image 接入说明

核对日期：2026-10-06（OpenAI Images API 参考与 Image generation 指南）。provider：`openai`；任务类型：`image_generation`；执行方式：同步。属于[新增模型接入指南](adding-a-new-model.md)的场景 C（全新 provider），并补齐了 BYOK 与中转站支持。

## 模型与能力

| 平台模型 ID | 名称 | 质量档位 | 透明背景 |
| --- | --- | --- | --- |
| `gpt-image-2.5-sunburst` | GPT Image 2.5 Sunburst | auto / low / medium / high / xhigh / max | 支持 |
| `gpt-image-2.5-flare` | GPT Image 2.5 Flare | 同上 | 支持 |
| `gpt-image-2` | GPT Image 2 | auto / low / medium / high | 不开放（官方指南只为 2.5 系列说明透明输出） |

能力表在 [gpt-image.spec.ts](../../apps/api/src/modules/tasks/providers/openai/image/gpt-image.spec.ts) 的 `modelCapabilities`，前端开关在 [openai-image-spec.tsx](../../apps/web/src/features/workflow-canvas/forms/registry/openai-image-spec.tsx)。新增同协议型号（如 `gpt-image-1.5`）只需：contracts 常量 → 能力表一行 → `registerTaskModels()` 一行 → 价格 → Web 列表一行 → `system-model-seeds.ts`。

不存在裸模型名 `gpt-image-2.5`；`/v1/embeddings` 与图片无关；Responses API 的 `image_generation` 工具面向对话式多轮编辑，画布节点是单次任务，因此只接 Images API。

## 请求路径

一个画布节点同时覆盖文生图与图生图，由是否连接参考图决定端点：

| 输入 | 端点 | 编码 |
| --- | --- | --- |
| 无参考图 | `POST {baseUrl}/images/generations` | JSON |
| 1–16 张参考图 | `POST {baseUrl}/images/edits` | multipart；1 张用 `image`，多张用 `image[]` |

所有选项显式发送：`model`（别名解析后的上游名）、`prompt`、`n`、`size`、`quality`、`background`、`output_format`、`moderation`，以及 JPEG/WebP 时的 `output_compression`。不发送 `response_format`（GPT Image 固定返回 base64，旧字段会被拒绝），不发送 `input_fidelity`（2.5 与 gpt-image-2 均忽略）。蒙版（mask）和流式中间图本次未接入：画布没有蒙版槽位，任务链路也不消费中间图。

### 参考图读取

edits 需要上传图片字节，因此由本服务读取参考图（[gpt-image.inputs.ts](../../apps/api/src/modules/tasks/providers/openai/image/gpt-image.inputs.ts)）：

| 来源 | 读取方式 |
| --- | --- |
| `data:` URL | 直接解码 |
| 平台媒体对象（带 `mediaObjectId`） | 读取本服务刚签发的地址 |
| 其他 `https://` 地址 | 走 DNS 钉定、拒绝内网地址的 `HttpsCredentialHttpTransport` |
| 其他（如 `http://`） | 拒绝，不读取 |

读取后按文件头识别 PNG/JPEG/WebP，单张上限 50 MB，整个请求上限 64 MB。读不到或格式不支持时，在调用 OpenAI 之前以 `PROVIDER_INPUT_IMAGE_UNAVAILABLE` / `PROVIDER_INPUT_IMAGE_UNSUPPORTED` 失败，有双语提示，不会被记为“提交未确认”。

## 参数与尺寸

共享真源：[image-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/image-model-params.schemas.ts) 的 `OpenAiImageParamsSchema` 与 `OPENAI_*` 常量（`.strict()`，未知字段直接拒绝）。

- `size`：`auto` 或 `宽x高`；宽高均为 16 的倍数、单边 ≤ 3840、宽高比 1:3–3:1、总像素 655,360–8,294,400。
- 取景网格 `OPENAI_IMAGE_FRAME`：1K / 2K / 4K × 1:1、3:2、2:3、16:9、9:16、4:3、3:4、21:9，每格都满足上述约束（1K 行含官方推荐的 1024x1024、1536x1024、1024x1536；4K 行属官方所称实验性分辨率）。`auto` 只由 API 接受，不放进网格——网格只会写入像素尺寸，避免切换分辨率时写入非法的 `2K` 标签。
- `count`（即 `n`）：1–4。官方上限是 10，平台收窄是为了约束单次响应体积（4K PNG 的 base64 约 20 MB/张）。
- `background: transparent` 需 PNG/WebP；`output_compression` 仅用于 JPEG/WebP。

模型切换时 `normalizeParams` 保留仍有效的值（如 Seedream 的 `2048x2048`），修正不再合法的值（`count: 15 → 4`、`3K → 1024x1024`、切到 GPT Image 2 时 `max → medium`、`transparent → auto`）。

## 计价

平台按张收积分，按 `quality` 分档（`pricingKey: quality:<档位>`），规则在 [pricing.repository.ts](../../apps/api/src/modules/pricing/pricing.repository.ts) 的 `openAiImageCredits`：

| 模型 | auto | low | medium | high | xhigh | max |
| --- | --- | --- | --- | --- | --- | --- |
| 2.5 Sunburst | 6 | 1 | 3 | 6 | 9 | 12 |
| 2.5 Flare | 4 | 1 | 2 | 4 | 6 | 8 |
| GPT Image 2 | 4 | 1 | 2 | 4 | — | — |

这是平台积分单价，不是 OpenAI 美元报价；`auto` 按 high 计。尺寸未进入价格键：质量对上游成本的影响远大于尺寸，但 4K 仍会让上游成本上升，需要时可改为“质量 × 分辨率”复合键。预估按 `count`，成功后按实际返回张数结算。上游 `usage`（token）只写入任务 metadata 供排障。

## 配置

### 平台凭据（系统）

没有环境变量。在后台「AI 服务配置 → OpenAI」添加渠道：密钥、接口地址（留空为官方 `https://api.openai.com/v1`）、模型映射（平台模型 → 中转站模型名），极少数中转站的路径与官方不同时，在接口地址下方的「自定义接口路径」里分别填写生成、编辑的路径（同一域名下）。OpenAI 只提供图片能力。某个模型需要单独的密钥时，新建一条只服务该模型的渠道。

### 用户自带密钥（BYOK）

账户「AI 服务 → 连接服务商」：图片生成 → OpenAI。「可用模型」和「模型映射」左列都从模型列表里按短名选择（与画布显示一致，下方附完整模型 ID），映射右列填写中转站的模型名。可选填中转地址（必须 HTTPS:443、公网地址，请求走 DNS 钉定传输）与模型映射。凭据验证请求 `GET {baseUrl}/models`，中转站在该路径失败时回退到同 origin 的 `/v1/models`。OpenAI 凭据只能绑定 `image` 能力，契约与数据库检查约束都会拒绝 `video`。

### 中转站与模型别名

中转站只要在同一 base URL 下提供 `/images/generations` 和 `/images/edits` 并返回标准 `data[].b64_json`（或 `data[].url`）即可。模型名不同时只配映射，不新增 provider：平台模型 ID（左）→ 中转站模型名（右），在 BYOK 连接与后台配置各自独立生效。非 JSON 错误体（纯文本 401、HTML 404）会保留原 HTTP 状态并截断为 300 字符。

## 错误分类

| 上游 | 平台处理 |
| --- | --- |
| `moderation_blocked` + `moderation_stage` input/output | `PROVIDER_INPUT_REJECTED` / `PROVIDER_OUTPUT_REJECTED`（客户端折算） |
| `insufficient_quota`、`billing_hard_limit_reached` | `PROVIDER_QUOTA_EXCEEDED` |
| `model_not_found` / 404 | `PROVIDER_MODEL_UNAVAILABLE` |
| 401 | BYOK 时标记凭据失效 |
| 超时 / 网络错误 | 提交未确认，不自动重发（避免重复计费） |

响应头 `x-request-id` 记入任务 metadata `providerRequestId`；日志与 metadata 不写入 base64 和密钥。

## 发布步骤

1. `bun --filter @mina/api db:upgrade:system-settings`（容器内：`bun apps/api/scripts/db/upgrade-system-settings.ts`），可重复执行：
   - 放宽 `ai_provider_credentials_pair_check`，允许 `image + openai`。**不能只靠 `db:push`**：约束名未变、只改了条件时，`drizzle-kit push` 会显示 “Changes applied” 但不更新已有库里的约束（2026-10-07 在临时库实测；全新空库则正常）。
   - 放宽 `system_model_options` 的 provider 约束并写入三个内置模型选项。
2. 写入 OpenAI 价格规则。生产环境不要用 `db:seed`：它按规则 ID 覆盖全部默认价格，会冲掉在「模型价格」后台改过的单价；改为只插入 `price_openai_*` 规则（`ON CONFLICT (id) DO NOTHING`），或在后台手动新建。未写入前，平台计费模式下目录显示不可用。
3. 在后台「AI 服务配置 → OpenAI」添加渠道，无需重启。

## 验证范围

- 模拟测试：[gpt-image.spec.test.ts](../../apps/api/src/modules/tasks/providers/openai/image/gpt-image.spec.test.ts)、[client.test.ts](../../apps/api/src/modules/tasks/providers/openai/common/client.test.ts)、凭据服务测试、[Web 注册表测试](../../apps/web/src/features/workflow-canvas/forms/registry/openai-image-spec.spec.ts)、[Playwright UI](../../tests/openai-provider-ui.spec.ts)。
- 真实调用：未执行（需付费 key）。上线前应按 OpenAI 兼容性验收清单，对官方与目标中转各跑一次生成与编辑。
