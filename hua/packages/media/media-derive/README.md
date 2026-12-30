# @hua/media-derive

视频派生以原件 SHA-256、kind、规范化时间序列的 SHA-256 和 VIDEO_REV 为键。修改解码或选帧规则时递增 VIDEO_REV。

`frames` 接受整数毫秒数组 timesMs，保留顺序，也可用正整数 intervalMs 在 [startMs, endMs) 内采样，默认从 0 到视频时长。不能同时指定两种模式。超过 maxFrames 或 maxFrameDurationMs 的请求在解码前拒绝。

尾帧只分析所选视频流最后一秒的 128×128 灰度帧，跳过黑白画面和连续渐变。生成时按视频流起点和时长计算结束时间，缺少时长时读取 WebM 的 DURATION 标签，两者都缺失时才使用容器时长。最后一秒全黑或全白时保留末帧并置 tailEndsFlat。分析最多接受每秒 240 帧，超限报错。

`poster` 在视频前 60 秒内取首个非黑像素超过 1% 的帧。整段都很暗时，每 0.5 秒取一帧比较，用平均亮度最高的一帧作封面。`tail_frame` 按选中帧在最后一秒内的解码序号重新取帧。两者均返回原分辨率 PNG 字节、尺寸和 SHA-256。`frames` 返回按请求排序的 frames，每项含 timeMs、bytes、sha256，整组摘要按顺序对各 PNG 的十六进制摘要再计算 SHA-256。

Host 通过 @hua/ffmpeg 执行解码。调用方提供已核对的媒体目录，同一键同时只允许一个写入者。FFmpeg 在媒体摘要目录下的短名临时目录写入尾帧灰度样本和 PNG，避免把参数摘要拼入 Windows 临时路径。临时目录中的 PNG 须可解码、尺寸与原视频一致，整组字节数不超过 maxFrameBytes，全部通过后重命名目录发布。缓存命中前重新校验摘要。

成片片段使用 `normalizeRecipe` 和 `NormalizedVideoFiles` 生成规范化派生。配方键覆盖源 SHA-256、时间裁剪、原声选项、目标尺寸和 `NORMALIZE_REV`。视频按方向等比缩放并补黑边，统一为 30 fps、`yuv420p`、48 kHz 双声道；没有原声或选择静音时补等长静音。输入、输出和缓存目录必须是本机绝对路径。Windows 要求带盘符，拒绝 UNC 共享和 URL。FFmpeg 使用 `file` 协议白名单，输出先写入私有临时目录，探测校验通过后在重命名前检查取消，再原子替换目标文件。发布前取消或替换失败会保留旧文件并清理临时目录。

调用方将 `generate` 返回的 `sha256` 记为 `media_derivations.output_sha256`。读取时向 `cached(ffmpeg, outputSha256, signal)` 传入已发布的摘要。只有文件摘要和探测元数据均匹配才命中，否则由调用方重新生成。

图片裁切派生由 `computeAspectCropRect`、`validateCropRect`、`executeImageEdit` 与 `runImageEdit` 提供。先按 EXIF `autoOrient` 旋转到可视方向，再在原图范围内提取整数像素区域，不放大。不透明 JPEG 以 95 质量、`4:4:4` 色度采样输出 JPEG，PNG、WebP、GIF 及含透明通道的图片统一输出无损 PNG，保留透明背景。桌面端同样经 `ImageRuntime` 隔离子进程执行，不向 Electron 主进程加载 `libvips`。

这段规范化逻辑移植自 `reference/mina/apps/api/src/modules/media-compose/compose-engine.ts` 的 `normalizeArguments` 与对应测试，已按 hua 的 Host `@hua/ffmpeg` 服务、受控参数数组和本地派生缓存改写。

标注按原尺寸合成透明图层，使用定向后的相对坐标，文字通过 Pango 和随包中文字体渲染。输出统一为 PNG。

拼图由 `planCollage` 按照片方向和原始像素计算横排、竖排或网格，`runCollage` 在图片工作进程合成透明或纯色底的无损 PNG。

音频预览通过托管 FFmpeg 按时长分段计算峰值，静音段保留零值，每条音频最多返回 96 个归一化采样值。
