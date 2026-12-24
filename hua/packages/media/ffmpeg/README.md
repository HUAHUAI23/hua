# @hua/ffmpeg

Host 通过 `ctx.ffmpeg.resolve()` 读取校验后的绝对路径和版本。按 [S4](../../../docs/spikes/S4-ffmpeg.md) 配置平台资源目录，其中 `bin/` 放置 ffmpeg、ffprobe（Windows 加 .exe）和 Windows DLL，`lib/` 放置 Unix 动态库。安装包的资源见[随包资源](#随包资源)。

| Config | hua-base 读取的环境变量 | 内容 |
| --- | --- | --- |
| resourceRoot | HUA_FFMPEG_ROOT | 平台资源目录的绝对路径 |
| version | HUA_FFMPEG_VERSION | 两个程序 `-version` 第一行的版本号，精确匹配 |
| ffmpegSha256 | HUA_FFMPEG_SHA256 | 构建清单中 ffmpeg 文件的 SHA-256 |
| ffprobeSha256 | HUA_FFPROBE_SHA256 | 构建清单中 ffprobe 文件的 SHA-256 |

启动时先检查文件和摘要，再执行版本检查。校验失败会记录 `HUA_FFMPEG_UNAVAILABLE`，所有服务方法均报此错。服务不会搜索系统 PATH，其他 Host 功能仍可启动。

`run(args, { signal, timeoutMs, niceness })` 接受可信 Host 构造的参数数组，返回完整 UTF-8 标准输出。文件使用绝对路径，二进制输出写到调用方管理的临时文件。线程参数由服务管理。默认编解码与滤镜线程数 `threads` 为 2，优先级降低值 `niceness` 为 5（0–19）。`probe(path, signal)` 仅允许 file 协议，返回由媒体库校验的 JSON。默认探测包含像素格式 `pix_fmt`、采样率 `sample_rate` 和声道数 `channels`，供规范化片段发布和缓存校验使用。

`probe(path, signal, 'V:0')` 仅查询容器起点和首个非封面视频流的起点、时长及 DURATION 标签，供尾帧解码定位。

默认 `timeoutMs` 为 30000，`graceMs` 为 1000。取消和超时交给 `ctx.subprocess` 终止进程，调用方收到 AbortSignal 的原因。非零退出且标准错误末尾 4096 字节内有明确的磁盘写满诊断时，服务报告 `HUA_FFMPEG_NO_SPACE`，错误中不包含原始诊断。其他非零退出或标准输出超过 `maxOutputBytes`（默认 1 MiB）时报 `HUA_FFMPEG_FAILED`。

Host 用 `withFfmpegLease(path, work)` 将一次执行中的编码和探测绑定到独占文件，包括导入时经 MED 发起的探测。调用方在执行前创建文件，回收时删除。POSIX 上，受管监护进程在启动命令前监听文件，文件变化或 Host 管道断开时终止自己的直接子进程，等待退出后结束。Windows 由受管 Job 处理断连。

## 随包资源

安装包在 `resources/ffmpeg/<平台>-<架构>/` 随附 `bin/`、`lib/`（macOS）、`fonts/`、`licenses/` 和 `manifest.json`。桌面主进程从 `process.resourcesPath` 得到该目录，从清单读取版本和两个摘要，写入上表的环境变量，并覆盖继承的 `HUA_FF*`。清单缺失或损坏时，本服务报 `HUA_FFMPEG_UNAVAILABLE`。开发态和 E2E 仍由调用方设置环境变量。

| 目标 | 来源 | 许可 |
| --- | --- | --- |
| mac-arm64、mac-x64 | FFmpeg 8.1.4 源码，在同架构的 Mac 上构建。openh264、dav1d、freetype、fribidi、harfbuzz、libass 静态链接进 FFmpeg 动态库 | LGPL 2.1+ |
| win-x64 | BtbN `n8.1.3-27-g8dca1586f4` 的 win64 LGPL shared 构建，只取 ffmpeg、ffprobe 和 DLL | LGPL 3 |
| 字幕字体 | notofonts/noto-cjk `Sans2.004` 的 `NotoSansCJK-Regular.ttc` | OFL 1.1 |

地址与 SHA-256 固定在 [ffmpeg-lock.json](../../../../apps/desktop/scripts/ffmpeg-lock.json)，macOS 的构建步骤见 [build-ffmpeg.sh](../../../../apps/desktop/scripts/build-ffmpeg.sh)。构建工具（meson、ninja、pkgconf，Intel Mac 另需 nasm）由 [install-ffmpeg-build-tools.sh](../../../../apps/desktop/scripts/install-ffmpeg-build-tools.sh) 按固定版本和 SHA-256 安装预编译文件，不使用 Homebrew；本机构建前运行 `install-ffmpeg-build-tools.sh <新目录>`，再把 `<新目录>/bin` 加入 PATH。打包流程只在缓存未命中时安装。结果按架构、版本和构建输入缓存在下载目录的 `ffmpeg/` 下。在 Apple Silicon 上打 mac-x64 包时，须先放入 Intel Mac 构建的同名缓存。

签名会改变程序的字节，所以清单在签名之后写入：macOS 先签资源、再写清单，electron-builder 不再重签该目录；Windows 在 `afterSign` 中重写清单。打包在组装安装包后核对摘要、版本、`--enable-shared`、唯一字体和许可文本，并拒绝带 `--enable-gpl` 或 `--enable-nonfree` 的构建。

产品代码只能使用 LGPL 构建包含的滤镜。系统自带的 FFmpeg 常启用 GPL，本机测试通过不代表随包版本支持。

三平台打包流程安装最终安装包，清除 `HUA_FF*` 后导入视频，经界面使用的媒体地址取封面和尾帧，合成带中文字幕的短片并在窗口中播放，两段视频都须能拖到中间。任何一步失败，打包即失败。

## 成片预检

Host 在入队前调用 `checkComposeCapabilities(ctx.ffmpeg, { dissolve, captions }, signal)`。预检用受控程序生成临时 MP4，再用 `probe` 的 `codec_name` 核对 H.264、AAC。编码参数为 `-c:v h264 -c:a aac`，由发行包选择 H.264 实现。需要叠化时才运行 `xfade` 和 `acrossfade`。缺少程序、编码器、滤镜或输出流时抛出 `HUA_COMPOSE_UNSUPPORTED`，保留调用方取消与子进程超时原因。

仅在有字幕时校验 `fonts/NotoSansCJK-Regular.ttc` 和执行 `subtitles`。该目录只放这份字体。预检使用独立的空 Fontconfig 配置，比较“中”“文”和空白三帧的 SHA-256，缺帧、空白字幕或相同替代字形均报 `HUA_COMPOSE_UNSUPPORTED`。临时文件写入返回 ENOSPC 时报告 `HUA_COMPOSE_NO_SPACE`。

### 发行包能力矩阵

安装包各平台的能力以打包流程的验收结果为准，见[随包资源](#随包资源)。下面是早期候选包在 Linux 上的记录。

2026-12-17 在 Linux x64 校验了 [S4](../../../docs/spikes/S4-ffmpeg.md) 的固定 LGPL shared 快照 `autobuild-2026-12-12-12-49`。下表记录候选资源的结果。

| 平台与资源 | H.264 | AAC | 视频 xfade / 音频 acrossfade | subtitles | 中文字形 |
| --- | --- | --- | --- | --- | --- |
| linux-x64 原包 | libopenh264 | 通过 | fade / tri 通过 | 含 libass，缺随包字体时预检停止 | 缺字体，拒绝带字幕清单 |
| linux-x64 原包加候选字体 | libopenh264 | 通过 | fade / tri 通过 | SRT 烧录通过 | “中”“文”均可辨认 |

另用 1920×1080、30 fps 黑白片段和 48 kHz 双声道静音实测。两段各 300 ms，重叠 200 ms，ffprobe 回读 H.264 和 AAC 均为 400 ms。字幕样片为 320×180、10 fps，逐帧目检为“中”“文”和空白。此样片只验证两个代表字。

候选字体取自 Ubuntu `fonts-noto-cjk` 的 `1:20230817+repack1-3`，字体名为 `Noto Sans CJK SC`，TTC 的 SHA-256 为 `b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`。仓库不含字体文件，打包时按固定地址和摘要下载。

### 复测

按 S4 校验并解包，将 `HUA_FFMPEG_ROOT` 指向含 `bin/` 的绝对目录。使用上表 Linux 快照时，设置下列值。其他构建须使用对应清单。

```sh
export HUA_FFMPEG_VERSION=N-129927-g09108af8f4-20261212
export HUA_FFMPEG_SHA256=31a5871453853d60ef3e53139b35943c243d70fc4f1b5136bbf47405f9205847
export HUA_FFPROBE_SHA256=b41ebee98ef2ecdb5740e9d100d1bce8e859b661f2cd9c4e9ce242b429de0ec8
```

按仓库约定加载工程师环境后，在仓库根目录运行 `HUA_FFMPEG_TEST_BUNDLE=1 pnpm exec vitest run hua/packages/media/ffmpeg/tests/release.spec.ts --maxWorkers=1`。测试先验证无字幕叠化，再验证带字幕叠化。验证缺字体的原包时，另设 `HUA_FFMPEG_TEST_NO_FONT=1`，第二项必须因缺少字体而失败。默认不启用发行包测试。
