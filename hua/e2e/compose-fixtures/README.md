# CMP-0 离线合成异构媒体与探测夹具

对应任务：[Issue #352](https://github.com/HUAHUAI23/hua/issues/352)（`CMP-0`），依据 `hua/docs/modules/CMP.md` §3、§9、§10 与 `reference/mina/apps/api/src/modules/media-compose/compose-engine.test.ts` 的离线合成夹具思路实现。

## 1. 受管工具约束

- 所有样本生成、探测、抽帧与 PCM 解码均通过挂载隔离目录的 `@hua/ffmpeg` Host 服务（`createManagedFfmpeg`）执行，经由 `LocalSubprocessRuntime` 校验 `ffmpeg` / `ffprobe` 的 SHA-256 与版本，不直接调用系统 `PATH`。
- 中文与特殊字符字幕烧录统一使用固定 SHA-256（`b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a`）的 `NotoSansCJK-Regular.ttc` 与私有 `fontConfigFile`，并通过 `checkComposeCapabilities(..., { dissolve: true, captions: true })` 预检。
- 二进制抽帧（`rgb24`）与音频窗口（`s16le`）输出写入独立临时文件并在读取后清理，遵循 `ctx.ffmpeg.run` 的 UTF-8 标准输出契约。

## 2. 异构源媒体样本（`HETEROGENEOUS_SAMPLE_SPECS`）

由 `generateHeterogeneousSamples` 可重复生成，并经 `ctx.ffmpeg.probe` 与 `@hua/media-store` 的 `probe()` 双重探测验证：

| 键名 | 文件名 | MIME | 分辨率 | 帧率 | 时长 | 音轨 | 编码 | 用途 |
|---|---|---|---|---|---:|---|---|---|
| `landscape24fpsAudio` | `clip-a-landscape-24fps-audio.mp4` | `video/mp4` | `640×360` | `24 fps` | `5000 ms` | 有（440 Hz 立体声） | H.264 / AAC | 横屏 24fps 带原声镜头（纯红底） |
| `portrait25fpsSilent` | `clip-b-portrait-25fps-silent.mp4` | `video/mp4` | `360×640` | `25 fps` | `4000 ms` | 无（静音） | H.264 | 竖屏 25fps 无音轨镜头（纯蓝底） |
| `landscape30fpsCjk` | `clip-c-landscape-30fps-cjk.mp4` | `video/mp4` | `640×360` | `30 fps` | `2000 ms` | 有（660 Hz 立体声） | H.264 / AAC | 横屏 30fps 中文与特殊字符烧录样片 |
| `bgmAudio` | `track-bgm-48k-stereo.m4a` | `audio/mp4` | — | — | `3000 ms` | 有（880 Hz 立体声） | AAC | 48 kHz 立体声附加配乐轨 |

## 3. 5 秒 + 4 秒叠化 1 秒（8 秒）固定检查点（`DISSOLVE_8S_CHECKPOINTS`）

标准清单由 `buildCanonicalDissolve8sEdl` 构造并通过 `@hua/compose` 的 `EditListSchema` 校验：
- 片段 1：`landscape24fpsAudio`（`0–5000 ms`，`audio: 'keep'`，`dissolveMs: 1000`）
- 片段 2：`portrait25fpsSilent`（`0–4000 ms`，`audio: 'mute'`，`dissolveMs: 0`）
- 附加音轨：`bgmAudio`（`inMs: 0`，`outMs: 2000`，`atMs: 6000`，`gain: 0.8`）
- 字幕：`[1000, 3000)` `镜头一：雨夜老港口\n第二行字幕`；`[5200, 7200)` `镜头二：{特殊}&转义 100%`（经 `escapeAssText` 转义 `{}` 与换行）
- 输出：`1920×1080`，`30 fps`，`mp4`（H.264 + AAC 48 kHz 立体声），目标时长 `8000 ms`（允许偏差 `≤ 34 ms`，即不超过 1 帧）

### 画面与字幕检查点

| 检查点 | 时间点 | 预期特征 |
|---|---:|---|
| `preDissolveNoCaption` | `500 ms` | 片段 1 横屏铺满 16:9，中心与左右边缘均为红色，无字幕 |
| `caption1Visible` | `2000 ms` | 片段 1 红底，底部字幕带哈希与 `500 ms` / `3500 ms` 不同 |
| `preDissolvePostCaption1` | `3500 ms` | 片段 1 红底，字幕 1 已消失 |
| `dissolveMidpoint` | `4500 ms` | 叠化中点：中心红蓝混合，左右边缘由红向黑边过渡 |
| `postDissolveNoCaption` | `5100 ms` | 片段 2 竖屏居中蓝色，左右边缘为纯黑柱状补边（pillarbox），无字幕 |
| `caption2Visible` | `6200 ms` | 片段 2 蓝底，底部字幕带哈希与 `5100 ms` / `7600 ms` 不同（验证中文与 `{特殊}` 转义烧录） |
| `postDissolvePostCaption2` | `7600 ms` | 片段 2 蓝底，字幕 2 已消失 |

### 音轨 RMS 检查点

| 检查点 | 区间 | 预期特征 |
|---|---|---|
| `clipAOriginal` | `1800–2200 ms` | 片段 1 原声有效（`RMS ≥ 0.15`） |
| `dissolveCrossfade` | `4300–4700 ms` | 叠化交叉淡化衰减（`0.04 ≤ RMS < clipAOriginal`） |
| `clipBSilent` | `5300–5700 ms` | 静音片段补等长静音（`RMS ≤ 0.005`） |
| `bgmMixed` | `6800–7200 ms` | 附加配乐轨从 `6000 ms` 起混入（`RMS ≥ 0.12`） |

## 4. 聚焦验证与验收记录

运行命令（在工程师隔离环境内）：

```sh
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm --filter @hua/e2e run test:compose-fixtures
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm exec tsc -p hua/e2e/compose-fixtures/tsconfig.json --noEmit
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm exec tsc -p hua/e2e/tsconfig.json --noEmit
```

验收结论：
- `@hua/ffmpeg` 受管能力探测（含 `xfade` / `acrossfade` 与固定摘要中文字体 `NotoSansCJK-Regular.ttc`）通过。
- 4 类异构源媒体可重复生成，两次独立生成的元数据与抽帧哈希完全一致，且均通过 `ctx.ffmpeg.probe` 与 `@hua/media-store` `probe()` 探测。
- 5 秒 + 4 秒叠化 1 秒（8 秒）成片样片通过全部容器/流、7 个画面/叠化/补黑边/字幕检查点及 4 个音轨 RMS 检查点，且对不匹配的源片段拒绝通过。

## 5. 移植与对照说明

- 参考 `reference/mina/apps/api/src/modules/media-compose/compose-engine.test.ts` 的离线 `lavfi` 异构片段构造（横竖屏、静音片、叠化时长与探测核对）思路；未复制 mina 的直接 `spawnSync('ffmpeg')`、服务端存储或画布 store，全部改写为 hua 的受管 `@hua/ffmpeg` Host 服务、`@hua/compose` EDL v1 与 `@hua/media-store` 探测链路。
