# @hua/reference-video-local

Host 插件在同一个 hua.db 上登记迁移 `reference_video`、备份实体 `reference_videos` 和 MED 的可备份 owner `reference_video`。数据库模块名只允许小写字母、数字与下划线。

绑定保存原片 ID、SHA-256 和时长，原件由 MED 管理。已采纳分镜随 DOC 版本备份。运行、请求键与候选仅在本机的 `reference_runs` 中保存。

`createReferenceStorage(ctx, access)` 供 Host 组合服务使用。每次调用从 `access.current()` 取得可信作用域，`canReadMedia` 判定媒体授权，与原件是否已下载分开。原件暂缺时绑定标记 `previewAvailable: false`。新绑定只接受 MED 已探测出视频画面和正时长的可读文件。

同文档同源重试不重复引用。换源前先解除，排队、运行中或正在取消时拒绝解除。解除仅写绑定和媒体引用的墓碑并清空本机候选，保留请求记录及 DOC 历史。只有提交成功且绑定发生变化时才发出 `hua/reference/changed`。

`read` 读取 DOC 当前版本和最近运行摘要。当前支持空正文与 REF-1 的镜头 JSON 数组，无法无损解析的正文报 `HUA_REF_INVALID_SHOT`，不改写原文。指定 `runId` 时只读该绑定下对应的候选，`candidate_json` 格式为 `{ version: 1, shots: Shot[], limitations: string[] }`。尚未分配 job ID 的运行暂不返回摘要，指定读取时报 `HUA_REF_BUSY`。

按镜号读取只返回一镜。翻页游标分别绑定 DOC 版本或运行 ID 和进度序号，跨绑定、跨来源或过期游标报 `HUA_REF_INVALID_RANGE`，从首页重读。

## 区间采样与本地预览

`createReferenceStorage(ctx, access, options)` 的第三个参数可选。Host 在创建时校验 `maxDurationMs`（默认 120000）和 `maxFrames`（默认 48）。`sample(id, { startMs, endMs })` 只接受原片内的整数毫秒半开区间。越界报 `HUA_REF_INVALID_RANGE`，超过时长预算报 `HUA_REF_INPUT_LIMIT`。

MED 探测原件后，Host 用本地 FFmpeg 读取选段的显示时间。等距目标包含起点和末端最后一毫秒，按当时正在显示的帧去重，起点前已经开始的帧由段内首帧替代。按实际时间逐帧调用 MED 的 `frames` 派生，重叠选段共用缓存。无法解码的帧计入漏采提示，全段无可用帧时报 `HUA_REF_SAMPLE_FAILED`。

Host 每个绑定仅保留最近一次成功采样的时间、摘要与凭据。相同区间和帧摘要复用采样 ID。换区间或换帧后旧预览失效，后续审批应绑定新采样。`preview(id, frame.preview)` 重新鉴权并核验摘要，返回的 PNG 仅用于 Host 本地预览。采样结果不含路径或字节，采样与预览均无模型调用和网络传输。

## 视觉报价

Host 通过 `currentSample(id, sampleId)` 鉴权并读取当前绑定和采样的独立副本。`VisionRoute` 由 Host 按模型键提供，包含已解析的连接和模型能力、单批图片数、输出上限、单图与消息开销的 token 上界、币种和每百万输入与输出 token 的单价。文字按 UTF-8 字节数保守计入，消息开销应覆盖提供方附加格式。未知能力、未声明上下文或价格不可用时停止。

相邻批共享一帧，报价按实际发送次数计图文和每批最大输出，逐批向上取到币种小数点后六位。指纹绑定原件、选段、采样、逐批时间与摘要、模型路由、价格、输出上限和完整提示词。侧重按集合处理。
