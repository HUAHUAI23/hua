# Seedream 5.0 Pro 接入说明

模型：`doubao-seedream-5-0-pro-260628`；provider：`volcengine`；任务类型：`image_generation`；执行方式：同步。

## 接入范围

| 模式 | 输入与提示词 | 输出与限制 |
| --- | --- | --- |
| 普通生成 / 编辑 | 非空提示词；0–10 张参考图 | 单张图片；不支持组图、流式输出、联网搜索 |
| 图层拆分 | 恰好 1 张图片；提示词可空，空时不传上游 `prompt` | 1 张底图和最多 16 个图层 |
| 透明背景编辑 | 恰好 1 张带透明通道的图片；非空提示词 | PNG；明确配置 JPEG 会被拒绝 |

支持 PNG/JPEG、水印、standard/fast 提示词优化。图层拆分与透明背景编辑复用现有图片节点和任务执行链路。

`<point>` / `<bbox>` 坐标标签作为普通提示词原样发送，参考图片保留输入顺序。手动写坐标或上传已标记图片即可编辑；本次没有新增画布点选/框选控件，也没有新增图层重组编辑器。

如后续实现交互控件，坐标应按图片实际展示区域换算：`clamp(round(relativePosition / displayedSize * 1000), 0, 999)`；先消除画布缩放、平移与图片位置的影响。框选需规范化为左上角、右下角，提示词图号必须匹配实际提交顺序。

## 参数与尺寸

共享真源为 [image-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/image-model-params.schemas.ts) 中的 `VolcengineSeedreamProParamsSchema` 和 `VOLCENGINE_SEEDREAM_5_PRO_*` 常量。Pro 使用独立 spec，防止继承 Lite 不支持的参数。

| 模式 | size |
| --- | --- |
| 普通生成 | 默认 `2K`；支持 `1K`、`1.5K`、`2K` 和自定义 `宽x高` |
| 图层拆分 | 未提供时默认 `auto`；支持 `auto`、`1K`、`1.5K`、`2K`；不支持自定义像素 |

普通生成自定义尺寸需同时满足总像素 `[921600, 4624220]` 和宽高比 `[1/16, 16]`。表单用共用的取景网格（`VOLCENGINE_SEEDREAM_5_PRO_FRAME`）选“分辨率 × 画幅”，Pro 的像素表与 Lite 不同：`2K · 4:3` 在 Pro 是 2368x1776，在 5.0 是 2304x1728。拆图模式换成 `VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME`，只剩分辨率一行并带 `auto`，因为该模式不接受像素尺寸。

请求字段映射：`layerDecomposition → layer_decomposition`、`outputFormat → output_format`、`optimizePromptMode → optimize_prompt_options.mode`。透明模式未指定输出格式时发送 PNG。

API 校验媒体数量与已知的不兼容格式；仅有远程 URL 时不能证明图片含有透明通道，实际内容约束由上游进一步校验。

## 图层输出

mapper 要求拆图响应包含 `z_index=0` 的底图、唯一的层序以及非底图的坐标信息，按层序排列后转成 `generated_image` 资源。保留以下资源元数据，经现有产物存储链路持久化：

| 上游字段 | 资源 metadata |
| --- | --- |
| `z_index` | `zIndex` |
| `bounding_box` | `boundingBox`（保留 absolute / normalized） |
| `name` / `description` | 同名字段 |
| `size` / `output_format` | `size` / `outputFormat` |

这使下载后的底图与透明图层仍可用于后续还原。现有输出展示按图片资源展示；坐标与层序保留不代表已实现可视化重组。

## 价格与 seed

[pricing.repository.ts](../../apps/api/src/modules/pricing/pricing.repository.ts) 的 `createDefaultPricingRules()` 新增五条 Pro 规则，覆盖 `size:1K`、`size:1.5K`、`size:2K`、`size:auto`、`size:custom`。自定义像素统一映射为 `size:custom`。

沿用项目现有 Seedream 默认积分价：每张 `1 credit`，各尺寸同价。这是 Mina 平台 seed 默认值，不是火山官方报价。普通生成预估 1 张；拆图按最多 17 张预估并冻结积分，完成后按实际返回的图片数结算（底图也计入）。若调整售价，应同时核对不同尺寸与拆图成本。

[seed.ts](../../apps/api/src/db/seed.ts) 已统一读取默认规则并按 ID 更新，无需另写一套 Pro 插入逻辑。部署时在目标环境执行：

```sh
bun --filter @mina/api db:seed
```

只修改源码不会改变现有数据库；本次实现验证不连接或更新部署数据库。

## 配置与验证

复用现有 Volcengine 系统 key 和 image model aliases；BYOK 使用用户 key、用户别名与官方 Ark 地址，显式清空平台 model API keys，避免平台型号专用 key 覆盖用户凭据。

专项测试覆盖尺寸与互斥约束、坐标提示词和图像顺序、空提示词拆图、透明输出、无效响应、BYOK、目录与 seed 计价，以及任务完成后的图层持久化和实际扣费。项目全量验证入口为 `bun run check`；自动化使用模拟上游响应，不发起付费生成请求。

2026-09-08 验证结果：`bun run check` 通过（类型检查、1459 项测试通过、构建成功；53 项需要 PostgreSQL 测试配置的检查跳过）。另用真实浏览器验证了字段组渲染、拆图开关与尺寸联动、透明背景与 PNG 联动、输出格式恢复默认。

## 接口资料

能力依据为接入时提供的火山官方文档正文；后续上游更新时需要重新对齐：

- [Seedream 5.0 Pro 教程](https://ark.volcengine.com/region:cn-beijing/docs/82379/2582774?lang=zh)
- [Seedream 5.0 Pro 交互编辑指南](https://ark.volcengine.com/region:cn-beijing/docs/82379/2582775?lang=zh)
- [图片生成 API](https://ark.volcengine.com/region:cn-beijing/docs/82379/1541523?lang=zh)
