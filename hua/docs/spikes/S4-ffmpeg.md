# S4 · ffmpeg 分发方式

2026-12-12，E4-codex，M0。分发方案已由 B0 在 [PR #26](https://github.com/HUAHUAI23/hua/pull/26) 批准，正式三平台构建与签名验证由 E1 在 F6 完成，关联 [S4 Issue](https://github.com/HUAHUAI23/hua/issues/14)。

## 问题与建议

桌面端随安装包分发固定版本的 LGPL shared ffmpeg、ffprobe 及所需动态库，放在 `extraResources` 的独立目录，由 B1 的 `ctx.ffmpeg` 通过显式配置的绝对资源根目录定位。Host 媒体服务调用该服务，工具调用 `ctx.mediaDerive`。离线首次使用可用，版本随应用发布与回滚。首次使用下载会增加网络失败、镜像可用性和完整性校验路径。macOS、Windows 的资源、签名、公证和离线启动验证由 E1 在 F6 的手动 runner 执行。

## 固定构建与体积

实测候选来自 `FFmpeg-Builds/FFmpeg-Builds` 的 `autobuild-2026-12-12-12-49`，对应上游 FFmpeg 源码提交 `09108af8f40dcf63a8ce8a0cba87c1a65a7c0931`。Linux 包 SHA-256 为 `a7047dfbfdf01c961b16a510c5d1e2547b5ac53b18cf6b968f60ed02ea399041`，下载后校验通过。Windows x64 包 SHA-256 为 `f3e75caac6b91590ff4345e840414d0d3b3bbd19644954df9e241ed2f642dcaf`，此处仅从 Release 元数据读取，未下载验证。[固定 Release](https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/autobuild-2026-12-12-12-49)

| 产物 | 字节数 | 证据 |
|---|---|---|
| Linux x64 `lgpl-shared.tar.xz` | 50,461,616 | 下载文件与 Release 元数据 |
| Linux 完整展开目录 | 224,052,330 | `du -sb`，包含目录、文档、头文件、ffplay |
| Linux ffmpeg + ffprobe | 774,504 | 两个文件长度之和 |
| Linux lib 目录普通文件 | 174,034,895 | 排除符号链接的文件长度之和，包含开发文件 |
| Windows x64 `lgpl-shared.zip` | 83,239,722 | Release 元数据，待下载验证 |

Linux 的 `ffplay` 单文件为 27,346,168 字节。正式资源可只选 ffmpeg、ffprobe、所需动态库和许可材料，裁剪后须重新测安装体积与运行依赖。Linux 候选的 RPATH 为 `$ORIGIN/../lib`，`ldd` 显示还依赖系统 glibc 等运行库。Windows 展开体积、macOS 来源、各平台最低系统版本及安装包增量仍待验证。候选来自开发快照，正式发布需另选固定稳定版本并重跑验证。

## 许可证与签名

FFmpeg 默认 LGPL 2.1+，具体许可证取决于构建选项。启用 `--enable-gpl` 并链接 GPL 组件会使该 FFmpeg 构建适用 GPL，启用 `--enable-nonfree` 的构建不可再分发。本候选启用 `--enable-version3`，附带 LGPLv3 文本，未启用 `--enable-gpl`、`--enable-nonfree`，禁用了 libx264、libx265。发布材料需保存实际源码、依赖许可、构建配置、对应版本和修改记录，并满足相应许可证的源码提供及替换要求。名称中的 `lgpl` 需要结合完整构建与依赖清单审核。专利适用范围也需要在发布地区确认。[FFmpeg 官方许可说明](https://ffmpeg.org/legal.html)

打包入口为 [electron-builder-config.mjs](../../../apps/desktop/scripts/electron-builder-config.mjs)，已有 `extraResources`、macOS hardened runtime、公证和 Windows 签名流程。E1 接入时需将新增 Mach-O、动态库与 Windows PE 纳入对应签名流程，检查签名顺序、库路径和完整资源树。macOS 需验证 `codesign --verify --deep --strict`、Gatekeeper 与公证，Windows 需验证签名与安装后启动。当前只完成入口审阅，三平台发布签名结果待实测。

建议安装包的 `resources/ffmpeg/<平台>/licenses/` 随二进制保存 FFmpeg 与依赖许可文本，包含实际构建所用源码归档、configure 参数、依赖版本和修改记录的源码材料作为同版本 Release 附件提供。应用关于页显示 FFmpeg 版本、适用 LGPL 版本与版权声明，并链接对应源码材料。E1 负责打包资源与关于页入口，B0 在发布时核对材料。

## Linux 性能实测

Ubuntu x86_64，Linux 6.8，glibc 2.39。输入为 10 秒、1920×1080、30 fps、yuv420p 的 H.264 MP4，无音轨，19,380,574 字节，由系统 ffmpeg 6.1.1 的 libx264 ultrafast、2 线程生成。每项顺序运行 5 次，使用 Python `time.perf_counter()` 统计子进程启动至退出时间，未清理页缓存，未并发。输出 PNG，含解码与写盘耗时。

| 操作 | 固定 LGPL 候选的 5 次耗时，ms | 中位数，ms | 系统 6.1.1 中位数，ms |
|---|---|---|---|
| ffprobe 元数据 | 42.3 / 45.8 / 44.7 / 42.1 / 42.3 | 42.3 | 151.5 |
| 第 5 秒抽 1 帧 | 751.8 / 759.4 / 801.9 / 732.4 / 739.8 | 751.8 | 937.7 |
| 距结尾 0.1 秒取 1 帧 | 348.3 / 342.5 / 363.2 / 362.5 / 362.6 | 362.5 | 461.0 |

系统 6.1.1 是启用 GPL/libx264 的 Ubuntu 构建，用于生成输入和对照。尾部取帧验证了 seek 与 PNG 输出，B2 要求的最后 1 秒跳过黑白帧选取算法仍需用渐黑、闪白素材验证。当前数据覆盖单个合成样本，4K、长 GOP、可变帧率、旋转视频、损坏输入、取消与超时由 MED 实现阶段补充。

复现时先下载上述固定构建并校验哈希，将解压根目录写入 `S4_BUNDLE`。以下命令中的临时目录由系统生成，Python 计时可围绕每个子进程调用运行 5 次。

```bash
source hua/scripts/engineer-env.sh E4 >/dev/null && {
  s4_work=$(mktemp -d /tmp/hua-e4-s4.XXXXXX)
  trap 'rm -rf "$s4_work"' EXIT
  /usr/bin/ffmpeg -hide_banner -loglevel error -f lavfi \
    -i testsrc2=size=1920x1080:rate=30:duration=10 -c:v libx264 \
    -threads 2 -preset ultrafast -pix_fmt yuv420p "$s4_work/input.mp4"
  "$S4_BUNDLE/bin/ffprobe" -v error -show_entries \
    format=duration:stream=codec_name,width,height -of json "$s4_work/input.mp4"
  "$S4_BUNDLE/bin/ffmpeg" -hide_banner -loglevel error -threads 1 \
    -ss 5 -i "$s4_work/input.mp4" -frames:v 1 -y "$s4_work/frame.png"
  "$S4_BUNDLE/bin/ffmpeg" -hide_banner -loglevel error -threads 1 \
    -sseof -0.1 -i "$s4_work/input.mp4" -frames:v 1 -y "$s4_work/tail.png"
}
```

## 后续交付

B0 评审分发方案与许可版本，E1 在 `ctx.ffmpeg` 实现和三平台打包中验证资源路径、执行权限、动态库、签名、公证、离线冷启动与卸载，B2 在 `mediaDerive` 中验证超时取消、并发限制、缓存与黑白尾帧选取。正式发布记录需包含各架构固定版本、哈希、源码与许可证材料及安装体积。

## 三个平台的获取、打包与定位

FFmpeg 官方发布源码，不发布可直接用于 Hua 桌面包的三平台二进制组合。建议 E1 从固定源码提交分别在 Linux、macOS、Windows runner 构建 LGPL shared 变体，记录源码归档 SHA-256、configure 参数、编译器和依赖版本。Linux/Windows 的 BtbN LGPL 构建可作候选输入，但当前验证的 BtbN 版本没有 macOS 产物，且是每日构建；发布不能依赖 `latest` 或未锁定的构建。首次使用时下载仍需维护同一套平台构建清单、哈希与签名，因此不会省去平台构建和更新验证。

| 目标 | 获取方式 | 包内路径建议 | Host 定位 |
|---|---|---|---|
| Linux x64 | 固定源码在 Linux runner 构建；当前 BtbN x64 LGPL shared 构建作为性能候选 | `resources/ffmpeg/linux-x64/bin/ffmpeg`、`ffprobe`，动态库置于 `resources/ffmpeg/linux-x64/lib/` | 主进程提供的资源根目录下 `ffmpeg/linux-x64/bin/` |
| macOS arm64 / x64 | 固定源码分别在 macOS runner 原生构建；暂未找到同来源的 macOS 预编译候选 | `resources/ffmpeg/darwin-arm64/bin/`、`darwin-x64/bin/` | 主进程提供资源根目录，Host 按 `process.arch` 选择目录 |
| Windows x64 | 固定源码在 Windows runner 构建；当前 BtbN x64 LGPL shared 构建作为候选 | `resources/ffmpeg/win32-x64/bin/ffmpeg.exe`、`ffprobe.exe`，DLL 置于同目录 | 主进程提供的资源根目录下 `ffmpeg/win32-x64/bin/` |

`electron-builder` 的 `extraResources` 会把资源置于安装包的 `resources/`，而不是 `app.asar`。桌面 Host 由 `DesktopHostProcess` 以 Electron Node 模式启动。主进程把 `process.resourcesPath` 派生的绝对资源根目录显式传给 Host，并配置到 B1 的 `ctx.ffmpeg` 服务。Host 使用已配置的目录与目标平台查找可执行文件，子进程以绝对路径启动，并设置受控的动态库搜索路径。运行时版本与构建清单不符时按 `HUA_FFMPEG_UNAVAILABLE` 报错，不探测系统 `PATH`。这些接口与打包验证在 B1 的 F6 实现，目前没有 Hua `ctx.ffmpeg` 服务可用于实测。

Linux 需随包提供所需 `.so` 并确认目标发行版 glibc 下限；macOS 需提供 `.dylib`、正确的 `@rpath`、arm64/x64 签名与公证；Windows 需提供依赖 DLL 并签名 EXE/DLL。macOS 与 Windows 的托管 runner 验证由 E1 在 F6 中实现，仅手动触发，记录资源路径、签名、公证与离线启动结果。B0 已在 Issue #14 确认这些项目可标为「待 F6 验证」，不阻塞 S4 合并。

使用 shared build，便于满足 LGPL 对使用者重新链接或替换 LGPL 库的要求。若改用 static build，分发方须额外提供可重链接目标文件和对应源码材料。仅复制两个主程序而遗漏动态库、许可证或对应源码材料不能作为完整分发方案。正式构建若没有必需组件要求 LGPLv3，应优先采用 LGPL 2.1+。若启用 version3，应在发布材料中记录所需组件与采用 LGPLv3 的原因。

## 运行时资源定位

`ctx.ffmpeg` 的配置必须提供 FFmpeg 资源根目录，不在服务内部猜测或扫描安装位置。打包态由桌面主进程从 Electron 的 `process.resourcesPath` 派生 `ffmpeg/<platform>-<arch>` 绝对目录并传入 Host；目录中包含 `bin/ffmpeg`、`bin/ffprobe` 与平台所需动态库。`extraResources` 将资源放在 `resources/ffmpeg/<platform>-<arch>/`，不放进 `app.asar`。

开发态由 `prepare` 脚本下载已固定版本的构建到 `apps/desktop/.desktop-build/targets/<target>/ffmpeg/`，校验配置中记录的 SHA-256 后再解压。构建清单固定版本、下载地址、预期哈希与许可版本，不能使用可变的 `latest` 资源。正式发布仍由 E1 在 F6 从固定源码提交构建三平台资源。

启动检查验证配置目录、两个可执行文件、版本与哈希。任一项缺少或不匹配时，`ctx.ffmpeg` 尽早报告 `HUA_FFMPEG_UNAVAILABLE`，错误包含资源路径与预期版本，依赖该服务的媒体能力标记为不可用。任何情况下都不回退到系统 `PATH` 中的 ffmpeg，避免开发者机器与用户安装包运行不同二进制。

## 当前随包方案

#721 确定的来源、资源布局、签名顺序与验收方式见 [`@hua/ffmpeg` 的随包资源](../../packages/media/ffmpeg/README.md#随包资源)。macOS 在同架构 runner 上从固定源码构建，Windows 使用固定的 BtbN LGPL shared 构建。正式发布前仍需完成：Windows 改为从固定源码构建，补齐其静态依赖的许可文本，同版本 Release 附上源码材料，关于页显示 FFmpeg 版本与许可，验证签名、公证和 Gatekeeper，确认发布地区的 H.264 专利要求。
