# #433 一句话成片双入口验收

2026-12-21，E2，Linux x86_64，Intel Xeon E5-2696 v2 2.50 GHz，系统 FFmpeg 6.1.1。以下为本次运行数据。M3a 的八秒账本是另一组脚本预期。

## 数据如何交接

[七链主流程](chains/journey.spec.mts)从「母亲在厨房等儿子回家」开始。工具在 Agent 会话中调用 CHN，工作台通过同一个 Host 的 Remote 查找运行并应用候选。工具重复应用获得相同回执，每次只有一份写入。文档、风格和资产用测试服务，模型和审批用固定回复。Yjs 画布、FLW、TSK、MED、CMP 使用本地实现。

- 首次拒批没有创建运行、请求模型或派发视频。确认后剧本 v1 生成暖色风格 v1，逐项采纳母亲角色。三次编译请求都带有该风格和角色引用。
- 分镜 v1 的三个镜号依次是 sh_aaaa、sh_bbbb、sh_cccc。人工改剧本至 v2 后，两个入口都拒绝旧计划。用 v2 和原分镜本地重编，两端的镜号、输入指纹、报告和图一致。插入后任务为零，显式运行后共三项。
- 工具与面板逐链比较运行 ID、币种、金额和用量。剧本、风格、资产、分镜各一次，编译、看片、审阅各三次，共 13 次 mock 请求，输入 780、输出 260 tokens。三项视频任务另计。每镜 4 秒，先合成再看片，核对三个独立帧摘要和逐镜审阅依据。
- [桌面用例](desktop/movie.electron.ts)把同一份 MED 原件拖入隔离的 Electron mock 画布。播放时长 12 秒，分辨率 1920 × 1080，跳到 1、5、9 秒后播放时间均推进，实际解码像素依次以红、绿、蓝为主。桌面与七链 Host 通过文件交接，未在同一 Electron 会话里操作全部链。色块用于验证镜序，不衡量模型识别质量。

[工作台](playbooks/route.spec.mts)用 Chromium 采纳首集，Agent 续写。第二集改纲后重做，恢复备份后以第二集剧本 v4 交给分镜估价，八次编剧调用，交接不追加调用。[参考片](reference/README.md)分开验证面板与 Host，人工修改第二镜后按新版编译，插入前无画布改动，确认插入后无自动生成，三组运行重编保留手改与结果。两条交接路线各有独立数据。

[双入口合成](compose/offline.test.mts)另用同一份八秒叠化清单，从工作台和 Agent 分别提交。两项任务重开后均可播放，Range 返回 206，叠化中点 RGB 均为 119、47、120。另存取消与模拟覆盖失败均保留原件。

## 五模块 §9 实测

| 模块 | 操作和样本 | p95 毫秒 | 上限毫秒 |
| --- | --- | ---: | ---: |
| CHN | 100 镜、500 资产、每镜 10 引用编译 / 万条按 ID 查询，各 30 次 | 58.23 / 0.33 | 200 / 50 |
| DIRECTOR | 绑定与发现四份指南，50 次 | 2.66 | 100 |
| PLY | 百集五步五版，首屏 20 项 / 单集摘要 / 采纳，各 100 次 | 19.87 / 9.58 / 27.03 | 50 / 100 / 50 |
| REF | 500 镜首屏五镜 / 授权后分析启动，各 20 次 | 3.74 / 8.19 | 100 / 200 |
| CMP | 120 镜入队 60 次 / 最近 20 项查询 40 次 | 79.91 / 2.24 | 100 / 100 |

导演预设的角色、目录、指南、画布摘要与拒绝结果分别估算为 61、226、465、121、23 tokens。四步新增事实为 47、50、0、0。预算拒绝未追加任务。REF 工具读取含会话记录为 12.24 ms。

CMP 一分钟 1080p 样片共 63.75 秒。校验、转码、拼接、混音、字幕、封装、导入分别耗时 4.29、4.97、21.87、5.36、22.89、2.84、1.49 秒。阶段结束采样的磁盘增量峰值为 5,349,376 字节。未测其他平台或阶段内瞬时峰值。

## 复现

在仓库根目录用 Bash 执行。依赖本槽位已构建的桌面程序、Playwright Chromium、Xvfb、系统 FFmpeg 和合成夹具字体。桌面测试缺少 HUA_M3_MOVIE 时跳过。每次使用新目录，避免覆盖已有成片。

```bash
(
set -e
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
source hua/scripts/engineer-env.sh E2 >/dev/null && HUA_M3_MOVIE="$work/movie.mp4" node_modules/.bin/vitest run --config hua/e2e/m3/chains/vitest.config.mjs journey
source hua/scripts/engineer-env.sh E2 >/dev/null && HUA_M3_MOVIE="$work/movie.mp4" HUA_FFMPEG_ROOT=/usr \
  HUA_FFMPEG_VERSION=$(ffmpeg -version | awk 'NR==1{print $3}') \
  HUA_FFMPEG_SHA256=$(sha256sum /usr/bin/ffmpeg | cut -d' ' -f1) \
  HUA_FFPROBE_SHA256=$(sha256sum /usr/bin/ffprobe | cut -d' ' -f1) \
  xvfb-run -a hua/e2e/node_modules/.bin/playwright test --config hua/e2e/playwright.config.ts m3/desktop/movie.electron.ts --output="$work/results"
for project in m3 m3/chains m3/desktop; do
  source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/tsc -p "hua/e2e/$project" --noEmit
done
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/chains/vitest.config.mjs --reporter=verbose --silent=false performance
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/director/vitest.config.mjs --reporter=verbose --silent=false session
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/playbooks/vitest.config.mjs --maxWorkers=1
source hua/scripts/engineer-env.sh E2 >/dev/null && HUA_REF_BENCH=1 node_modules/.bin/vitest run --maxWorkers=1 --reporter=verbose --silent=false hua/packages/client/ui-reference/tests/panel.client.spec.tsx hua/packages/agent/tool-reference/tests/reference.spec.ts
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/tsx --tsconfig tsconfig.json --test hua/e2e/m3/compose/performance.test.mts
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/tsx --tsconfig tsconfig.json --test hua/e2e/m3/compose/offline.test.mts
)
```

## #434 第二镜换版与回执恢复

2026-12-21，E2。沿用上面的七链主流程，桌面交接文件仍取首版。首版审阅后，在画布手改第二镜提示词，再将分镜文档里的「关掉灶火」改成「盖上锅盖」，从 v1 保存到 v2。v1 单镜计划因依据过期被拒绝，三个输出仍可查。v2 按原文档 ID 和 sh_bbbb 定位原节点，回执标明提示词已手改、旧输出已过期。确认后仅生成第二镜，首尾镜沿用原媒体。取消一次排队合成后用新键重提，得到第二份 12 秒成片。

在第二镜再次提交计划、写入目标证据后，让回执提交抛错。复制 SQLite 备份和媒体目录到独立位置，用新 Cordis 上下文加载画布和链服务。两次应用同一运行只补一份回执，不调用插入或启动任务。逐项比较画布、媒体引用、链用量和历史结果、费用记录、生成尝试、合成状态及两版 MP4 的 SHA-256。13 次录制模型调用按样本单价合计 0.00364 元，4 次离线视频生成估价为零。金额用于核对本地账本，未发起真实扣费。

文档、资产和风格继续使用测试服务。原会话重读首版编译请求，独立的 replay 用例从 JSONL 冷启动核对七链请求。中断通过提交点注入，未终止桌面进程。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/tsc -p hua/e2e/m3/chains --noEmit
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/chains/vitest.config.mjs journey --maxWorkers=1
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/chains/vitest.config.mjs replay --maxWorkers=1
```
