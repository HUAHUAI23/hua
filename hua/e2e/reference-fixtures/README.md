# REF-0 参考片采样时间轴与视觉回复夹具

对应任务：[Issue #355](https://github.com/HUAHUAI23/hua/issues/355)（`REF-0`），依据 `hua/docs/modules/REF.md` §3.1、§9、§10，并对照 `reference/mina/apps/api/src/modules/reference-video/segments.test.ts` 与 `decompose.test.ts` 准备离线验证夹具。

## 1. 受管工具与抽帧链路

- 样本生成与帧级 PTS 探测均通过挂载隔离目录的 `@hua/ffmpeg` Host 服务（`createManagedFfmpeg`）执行，经 `LocalSubprocessRuntime` 校验 `ffmpeg` / `ffprobe` 的 SHA-256 与版本，不直接调用系统 `PATH`。
- 抽帧与缓存复用校验直接调用 `@hua/media-derive` 的 `videoRecipe` 与 `VideoFiles`（MED-3b `frames` 能力），确认实际提取帧的 RGB 主色与镜头边界一致且命中缓存。

## 2. 三类参考片素材与实际显示时间（`REFERENCE_SAMPLE_SPECS`）

由 `generateReferenceSamples` 离线可重复生成（全部为 H.264 `yuv420p`、`320×180`、timescale `1000`）：

| 键名 | 文件名 | 时长 | 帧数与帧率 | 实际显示时间（PTS，ms） | 镜头区间（半开） | 采样范围与预期采样点（ms） |
|---|---|---:|---|---|---|---|
| `singleFrame` | `ref-single-frame.mp4` | `40 ms` | `1` 帧（25 fps） | `[0]` | 红 `[0, 40)` | 全段 `[0, 40)`（`maxFrames=8`）→ `[0]`，标记 `single-frame-no-camera-motion` |
| `vfrTimeline` | `ref-vfr-timeline.mp4` | `3700 ms` | `11` 帧（变帧率 `avg=110/39`, `r=10/1`） | `[0, 500, 1000, 1500, 1700, 1900, 2100, 2300, 2500, 2900, 3300]`（步长 `500/200/400 ms`） | 红 `[0, 1500)`、蓝 `[1500, 2500)`、绿 `[2500, 3700)` | 全段 `[0, 3700)`（`maxFrames=16`）去重 → 全部 11 帧；子区间 `[1000, 2800)`（`maxFrames=8`）裁剪去重 → `[1000, 1500, 1700, 1900, 2100, 2500]` |
| `fastCutThreeShot` | `ref-fast-cut-three-shot.mp4` | `6000 ms` | `150` 帧（25 fps，`40 ms/帧`） | `0, 40, 80, …, 5960` | 红 `[0, 2400)`、蓝快切 `[2400, 2720)`（320 ms）、绿 `[2720, 6000)` | 粗采 `[0, 6000)`（`maxFrames=16`）跳切至 `2360 → 2760` 并触发 `fast-cut-missed-risk`；密采 `[0, 6000)`（`maxFrames=26`）命中 `2600 ms` 并拆分为 4 批（每批 ≤ 8 帧，邻批共享 1 帧）；子区间 `[1200, 4200)`（`maxFrames=12`）→ 12 帧末端对齐 `4160 ms` |

## 3. 离线视觉回复夹具与预期半开区间（`VISUAL_REPLY_FIXTURES`）

默认批上限遵循 `REF.md` §9（`maxRangeMs=120000`、`maxFrames=48`、`maxBatchFrames=8`、`minBatchCapacity=2`），邻批共享 1 帧上下文，切点仅归后一个半开区间 `[startMs, endMs)`：

| 场景键名 | 分批与输入特征 | 预期半开区间 | 关键离线校验 |
|---|---|---|---|
| `crossBatchDuplicateCut` | 15 帧分 2 批（共享重叠帧 `2400 ms`），两批均报告切点 `2400 ms`，第 2 批另报 `2720 ms` | `[0, 2400)`、`[2400, 2720)`、`[2720, 6000)` | `2400 ms` 去重并仅归 `[2400, 2720)`，`2720 ms` 仅归 `[2720, 6000)`；快切镜标注 `fast-cut-or-low-confidence`；`canAdoptWholeRun = true` |
| `fabricatedTimestamps` | 回复混入越界切点（`-40, 0, 6000, 9999`）与非本批采样点（`1234, 2555` 以及属第 2 批的 `3200` 混入第 1 批） | `[0, 2400)`、`[2400, 2720)`、`[2720, 6000)` | 全部 7 个虚构/越界切点被拒绝并记录在 `rejectedCuts`，不污染预期半开区间 |
| `badBatchMalformedJson` | 20 帧分 3 批（重叠帧 `2200`、`4200 ms`），第 2 批返回截断 JSON | 可预览 `[0, 2200)`、`[4200, 6000)`；缺口 `[2200, 4200)` | 保留首尾健康批分镜，标出 `malformed-json` 缺口，`canAdoptWholeRun = false` |
| `badBatchSchemaInvalid` | 20 帧分 3 批，第 2 批返回空 `videoPrompt` 违反契约 | 可预览 `[0, 2200)`、`[4200, 6000)`；缺口 `[2200, 4200)` | 标出 `schema-invalid` 缺口，`canAdoptWholeRun = false` |
| `singleFrameClip` | 单帧素材 `[0, 40)`，采样点 `[0]` | `[0, 40)` | 单帧单批通过，标注 `single-frame-no-camera-motion`，`canAdoptWholeRun = true` |

## 4. 聚焦验证与验收记录

运行命令（在工程师隔离环境内）：

```sh
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm --filter @hua/e2e run test:reference-fixtures
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm exec tsc -p hua/e2e/reference-fixtures/tsconfig.json --noEmit
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm exec tsc -p hua/e2e/tsconfig.json --noEmit
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm exec oxlint hua/e2e/reference-fixtures
```

验收结论：
- 单帧、变帧率、快切三镜 3 类素材可离线重复生成，实际显示 PTS、变帧率步长及 `@hua/media-derive` 抽帧颜色与缓存命中全部通过。
- 全段与子区间采样严格落于 `[startMs, endMs)`，正确去重排序并标记单帧运镜局限与快切漏检风险；非法区间与小于 2 的批容量按预期拒绝。
- 跨批重复切点、虚构时间点、截断 JSON 与契约违规坏批、单帧短片 5 组离线视觉回复夹具全部按预期半开区间与缺口规则通过校验。

## 5. 移植与对照说明

- 对照 `reference/mina/apps/api/src/modules/reference-video/decompose.test.ts` 的离线 `lavfi` 红/蓝/绿三色切点素材构造思路与 `reference/mina/apps/api/src/modules/reference-video/segments.test.ts` 的切点排序去重与分批预算验证思路；未复制 mina 的 `bun:test`、服务端仓储、HTTP 路由或直接 `ffmpeg` 调用，全部改写为 hua 的受管 `@hua/ffmpeg`、`@hua/media-derive` 与 `REF.md` §3.1/§9 整数毫秒半开区间契约。
