# Seedance 2.5 视频模型接入

模型 ID：`doubao-seedance-2-5-260628`；provider：`volcengine`；任务类型：`video_generation`。界面使用官方名称 **Seedance 2.5**，不额外构造不存在于所提供文档的 `pro` 型号 ID。

## 参数与素材

共享契约：[video-model-params.schemas.ts](../../packages/contracts/src/modules/tasks/video-model-params.schemas.ts)。API 使用独立 `VolcengineSeedance25Spec`，Web 使用独立 `seedance25ClientModelSpec`，复用已有异步 HTTP 客户端、媒体槽与视频产物流程。

| 参数 | 默认值 | 取值与行为 |
| --- | --- | --- |
| durationSeconds | -1 | 自动时长，或 4–30 整数秒 |
| ratio | adaptive | 自动或 16:9、4:3、1:1、3:4、9:16、21:9 |
| resolution | 720p | 480p、720p、1080p |
| omniReferenceTaskType | auto | auto、reference、edit、extend |
| outputFormat | mp4 | mp4、mov |
| generateAudio | true | 允许显式关闭 |
| returnLastFrame / watermark / webSearch | false | 返回尾帧、水印和联网搜索 |

不支持 4k、固定镜头、离线推理或样片参数。新增字段按 `duration`、`omni_reference_task_type`、`output_format`、`generate_audio` 等上游命名映射；联网搜索沿用 `tools: [{ type: 'web_search' }]`。

| 模式 | 输入 | 参数约束 |
| --- | --- | --- |
| 文生视频 | 文本 | 常规比例与时长 |
| 首帧 / 首尾帧 | 一张首帧，可带一张尾帧 | 仅 adaptive；尾帧必须有首帧；不能混入参考媒体 |
| 参考生成 | 最多 30 图 + 10 视频 + 10 音频 | 支持纯音频参考；明确 reference 时至少一份参考素材 |
| 视频编辑 | 至少一份参考视频 | adaptive、durationSeconds=-1 |
| 视频延长 | 至少一份参考视频 | adaptive；时长 -1 或 4–30 |

`auto` 的编辑/延长意图由上游根据提示词判断，本地不使用关键词猜测任务类型。若自动识别可能涉及编辑，建议保留默认 adaptive/-1，或明确选择编辑/延长。文本和首尾帧任务不向上游发送 `omni_reference_task_type`。

媒体有 `metadata.durationSeconds` 时，验证视频/音频单段 2–30 秒及各自累计不超过 30 秒；只有一个编辑视频时验证其至少 4 秒。多视频编辑目标由上游选择。没有时长元数据的外链、估价占位素材以及实际文件格式、分辨率、帧率、大小、肖像条件由上游进一步校验。

请求保留同类素材顺序与 `reference_image/reference_video/reference_audio/first_frame/last_frame` 角色。纯音频参考复用现有音频槽，不引入新的任务类型。

## 价格与 seed

[createDefaultPricingRules()](../../apps/api/src/modules/pricing/pricing.repository.ts) 增加三条规则，由现有 [db/seed.ts](../../apps/api/src/db/seed.ts) 插入或更新：

| pricingKey | 计费单位 | 默认平台积分单价 |
| --- | --- | --- |
| resolution:480p | duration_second | 5 / 秒 |
| resolution:720p | duration_second | 5 / 秒 |
| resolution:1080p | duration_second | 8 / 秒 |

这些积分值暂沿用项目现有 Seedance 2.0 配置，并非火山官方报价。未提供平台 2.5 独立定价时，三档均有可用的估价规则。

智能时长按上限 30 秒预估和冻结积分；成功后按上游返回的实际 `duration` 结算，支持编辑结果的小数秒。例如 720p 预估 150 积分，实际 15.6 秒结算 78 积分。上游 token 用量保存在 provider metadata 中，不作为秒计费量。缺失有效视频 URL 或实际时长的成功响应按无效输出处理，防止错误结算。

API 契约与服务层的估价参考图上限均提升至 30；每种模型仍由其 spec 限制实际媒体数量。系统密钥/模型别名沿用现有 Volcengine 配置；BYOK 创建和轮询使用固定凭据版本及用户别名，不继承平台按模型配置的 key。

目标环境更新价格使用仓库根命令：

```sh
bun --filter @mina/api db:seed
```

本次修改的是 seed 源码，未执行目标数据库更新，也未提交真实付费生成任务。

## 输出与其他入口

轮询覆盖 queued/running/succeeded/failed/expired/cancelled。生成视频和返回尾帧进入既有转存流程，保留 `outputFormat`、`durationSeconds` 及上游返回的比例/分辨率元数据，后处理补齐首帧、尾帧和封面。原始 MOV 使用 `video/quicktime`；分镜 ZIP 导出保留 `.mov` 后缀。

MOV 部分浏览器无法预览，表单提供下载后使用兼容播放器的提示。1080p 的上游 10bit/H.265 编码也可能受浏览器解码能力限制。系统没有新增自动转码服务。

画布支持自动时长；账户的分镜默认设置仍使用具体秒数（4–30），因为编译器需要规划每个镜头的时长。切换到 2.5 时保留合法的既有秒数，不把 `-1` 写入该设置。账户保存和分镜编译仅注入模型 schema 声明的比例字段，避免把 `aspectRatio` 注入只支持 `ratio` 的模型。

切回 Seedance 2.0/1.5 时清除 2.5 专有参数，重置超范围时长，切到 Fast 时将不支持的 1080p 调整为 720p。

## 验证与依据

2026-09-08：`bun run check` 全部通过（类型检查、1474 项测试成功 / 53 项 PostgreSQL 条件测试跳过 / 0 失败、前后端构建）。浏览器参数交互检查通过，临时验证页面已移除。构建仍有既有的大分块提示，不影响构建完成。

针对测试覆盖：注册/目录、三档价格、50 份参考素材估价、纯音频、编辑/延长与首尾帧边界、请求映射、轮询终态、BYOK 别名、实际小数秒扣费、MOV 转存/导出、账户设置保存及分镜编译。真实浏览器检查了参数字段、模式切换后比例和时长保持独立，以及音频/水印/尾帧/联网搜索开关。

接口约束依据用户提供的 [2.5 教程](https://ark.volcengine.com/region:cn-beijing/docs/82379/2607688?lang=zh)、[视频生成基础教程](https://ark.volcengine.com/region:cn-beijing/docs/82379/2298881?lang=zh) 和 [创建任务 API](https://ark.volcengine.com/region:cn-beijing/docs/82379/1520757?lang=zh)。已通过 Context7 查询官方 Ark CLI 文档，其索引未覆盖 2.5 的新增参数；在线文档页面无法完整获取，因此新增参数以用户提供的官方正文为准。
