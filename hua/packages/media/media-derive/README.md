# @hua/media-derive

视频派生以原件 SHA-256、kind、规范化时间序列的 SHA-256 和 VIDEO_REV 为键。修改解码或选帧规则时递增 VIDEO_REV。

`frames` 接受整数毫秒数组 timesMs，保留顺序，也可用正整数 intervalMs 在 [startMs, endMs) 内采样，默认从 0 到视频时长。不能同时指定两种模式。超过 maxFrames 或 maxFrameDurationMs 的请求在解码前拒绝。

尾帧只分析所选视频流最后一秒的 128×128 灰度帧，跳过黑白画面和连续渐变。生成时按视频流起点和时长计算结束时间，缺少时长时读取 WebM 的 DURATION 标签，两者都缺失时才使用容器时长。最后一秒全黑或全白时保留末帧并置 tailEndsFlat。分析最多接受每秒 240 帧，超限报错。

`poster` 从头逐帧排除黑画面，找不到非黑帧时失败。`tail_frame` 按选中帧在最后一秒内的解码序号重新取帧。两者均返回原分辨率 PNG 字节、尺寸和 SHA-256。`frames` 返回按请求排序的 frames，每项含 timeMs、bytes、sha256，整组摘要按顺序对各 PNG 的十六进制摘要再计算 SHA-256。

Host 通过 @hua/ffmpeg 执行解码。调用方提供已核对的媒体目录，同一键同时只允许一个写入者。临时目录中的 PNG 须可解码、尺寸与原视频一致，整组字节数不超过 maxFrameBytes，全部通过后重命名目录发布。缓存命中前重新校验摘要。
