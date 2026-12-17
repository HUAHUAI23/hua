# @hua/ffmpeg

Host 通过 `ctx.ffmpeg.resolve()` 读取校验后的绝对路径和版本。按 [S4](../../../docs/spikes/S4-ffmpeg.md) 配置平台资源目录，其中 `bin/` 放置 ffmpeg、ffprobe（Windows 加 .exe）和 Windows DLL，`lib/` 放置 Unix 动态库。打包与 LGPL 许可材料由桌面分发流程负责。

| Config | hua-base 读取的环境变量 | 内容 |
| --- | --- | --- |
| resourceRoot | HUA_FFMPEG_ROOT | 平台资源目录的绝对路径 |
| version | HUA_FFMPEG_VERSION | 两个程序 `-version` 第一行的版本号，精确匹配 |
| ffmpegSha256 | HUA_FFMPEG_SHA256 | 构建清单中 ffmpeg 文件的 SHA-256 |
| ffprobeSha256 | HUA_FFPROBE_SHA256 | 构建清单中 ffprobe 文件的 SHA-256 |

启动时先检查文件和摘要，再执行版本检查。校验失败会记录 `HUA_FFMPEG_UNAVAILABLE`，所有服务方法均报此错。服务不会搜索系统 PATH，其他 Host 功能仍可启动。

`run(args, { signal, timeoutMs, niceness })` 接受可信 Host 构造的参数数组，返回完整 UTF-8 标准输出。文件使用绝对路径，二进制输出写到调用方管理的临时文件。线程参数由服务管理。默认编解码与滤镜线程数 `threads` 为 2，优先级降低值 `niceness` 为 5（0–19）。`probe(path, signal)` 仅允许 file 协议，返回由媒体库校验的 JSON。

`probe(path, signal, 'V:0')` 仅查询容器起点和首个非封面视频流的起点、时长及 DURATION 标签，供尾帧解码定位。

默认 `timeoutMs` 为 30000，`graceMs` 为 1000。取消和超时交给 `ctx.subprocess` 终止进程，调用方收到 AbortSignal 的原因。非零退出或标准输出超过 `maxOutputBytes`（默认 1 MiB）时报 `HUA_FFMPEG_FAILED`。

## 成片预检

Host 在入队前调用 `checkComposeCapabilities(ctx.ffmpeg, { dissolve, captions }, signal)`。预检用受控程序生成临时 MP4，再用 `probe` 的 `codec_name` 核对 H.264、AAC。编码参数为 `-c:v h264 -c:a aac`，由发行包选择 H.264 实现。需要叠化时才运行 `xfade` 和 `acrossfade`。缺少程序、编码器、滤镜或输出流时抛出 `HUA_COMPOSE_UNSUPPORTED`，保留调用方取消与子进程超时原因。

仅在有字幕时校验 `fonts/NotoSansCJK-Regular.ttc` 和执行 `subtitles`。该目录只放这份字体。预检使用独立的空 Fontconfig 配置，比较“中”“文”和空白三帧的 SHA-256，缺帧、空白字幕或相同替代字形均报 `HUA_COMPOSE_UNSUPPORTED`。临时文件写入返回 ENOSPC 时报告 `HUA_COMPOSE_NO_SPACE`。
