# CMP-5 离线合成验收

在仓库根目录运行。依赖本地 Playwright Chromium、FFmpeg、ffprobe 和 CMP-0 固定字体，其他平台可通过 `HUA_FFMPEG_ROOT` 指定资源目录。无需模型密钥。用独立 TypeScript 工程引用 vendor 和 Typert 各自的声明。

```sh
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/tsc -p hua/e2e/m3/compose --noEmit
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/tsx --tsconfig tsconfig.json --test hua/e2e/m3/compose/offline.test.mts
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/tsx --tsconfig tsconfig.json --test hua/e2e/m3/compose/performance.test.mts
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/vitest run --maxWorkers=1 hua/packages/client/ui-playbooks/tests/compose.client.spec.tsx hua/packages/media/compose/tests/export.spec.ts hua/packages/agent/agent-wake/tests/restart.host.spec.ts
```

## 双入口

工作台 owner Remote 和 Agent 的 `compose_final_cut` 共用固定选版。逐项核对两个独立任务的 SQLite 清单和发起人。运行中断开工作台订阅，完成后重订阅，从 MED 路由读取前 32 字节并在 Chromium 播放，跳转至 4.5 秒后继续播放过 5 秒。另存对话框以回调模拟取消和选定已有文件，注入复制长度不符，检查原目标、MED 原件和临时文件。另建排队任务测试取消，保留两条成功预览。

使用真实本地 Job、收据、Agent 唤醒和 Session 日志，测试会话由内存控制器解析，刷盘回调写入临时文件。检查仅 Agent 任务产生一条成功通知。工作台面板的卸载、失败预览、重连与持久化重启另由上述 Vitest 用例覆盖。未启动 Electron 窗口或操作系统保存对话框。

## Linux x86_64 实测

2026-12-20，共享机 ext4，系统 FFmpeg 6.1.1-3ubuntu5 经 Host 托管，2 线程。macOS、Windows 和桌面发行包未测。

- 复用 CMP-0 现场生成横屏 24 fps 有声 5 秒、竖屏 25 fps 无声 4 秒及配乐。两份 1080p30 H.264/AAC 成片均通过 8 秒时长、转场前中后、黑边、两段中文字幕和配乐检查。4.5 秒中心 RGB 为 (119, 47, 120)，原声、叠化、静音、配乐窗口 RMS 分别为 0.263、0.136、0、0.210。
- 每份清单使用 120 个不同的 5 秒视频 ID，预置 MED 元数据，省略入队前编码能力探测。60 次同步 TSK 入队含快照与 120 条引用写入，p95 为 94.732 ms，核对共 7200 条输入引用。前 20 项填充历史后，40 次按项目读取最近 20 项 p95 为 3.342 ms。均使用最近秩，预算各 100 ms。入队余量较小，受共享机负载影响。
- 1 分钟样片含 12 个 5 秒硬切镜头，复用规范化结果，保留字幕和配乐。从 TSK 开始执行到结算 68.23 秒。按进度上报统计阶段耗时，合计与总耗时之差包含采样、任务结算和清理。

| 检查 | 转码 | 拼接 | 混音 | 字幕 | 封装 | 导入 |
| --- | --- | --- | --- | --- | --- | --- |
| 4.68 s | 5.37 s | 22.68 s | 5.35 s | 25.70 s | 2.96 s | 1.44 s |

每次上报进度时累计工作目录与 MED 下文件分配块，减去执行前基线。观测增量峰值 5,349,376 字节（5.10 MiB），包括导入后清理前的副本。阶段间短暂峰值可能更高，纯色样片的体积不能用于推算实拍内容所需空间。

对照 mina 的 `compose-engine.test.ts` 和 `timeline.test.ts`，沿用异构片段输出探测与叠化提前起播的测试思路。素材生成复用 hua 已有夹具，本次无直接移植文件。
