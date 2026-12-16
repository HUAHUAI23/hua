# @hua/media-derive

视频派生以原件 SHA-256、kind、规范化时间序列的 SHA-256 和 VIDEO_REV 为键。修改解码或选帧规则时递增 VIDEO_REV。

`frames` 接受整数毫秒数组 timesMs，保留顺序，也可用正整数 intervalMs 在 [startMs, endMs) 内采样，默认从 0 到视频时长。不能同时指定两种模式。超过 maxFrames 或 maxFrameDurationMs 的请求在解码前拒绝。

尾帧只分析最后一秒的 128×128 灰度帧，跳过黑白画面和连续渐变。最后一秒全黑或全白时保留末帧并置 tailEndsFlat。分析最多接受每秒 240 帧，超限报错。
