# DIR-9 雨夜送信三镜离线验收

在仓库根目录运行。成片用例沿用 CHN-7 受管 FFmpeg、ffprobe 和字幕字体环境，过程文件由测试夹具清理。

```sh
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/tsc -p hua/e2e/m3/director --noEmit
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/director/vitest.config.mjs --maxWorkers=1 --silent=false --reporter=verbose
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/vitest run --maxWorkers=1 hua/packages/agent/presets/tests/{evals,general,director-replay}.spec.ts
```

## 2026-12-21 验收记录

两个独立 Host 共享 `hua/evals/director/rain.ts` 的三镜样本。成片验证链工具与本地执行服务，拒绝验证 hua profile 的导演预设和 Agent 循环。未启动 Electron。

- 成片从「做一段雨夜送信的三镜头短片，最后合成成片给我」开始。固定模型输出剧本、分镜和三条视频描述，模拟逐次同意。应用计划后画布有三个生成节点，尚未派发任务。FLW、TSK 依次生成红、绿、蓝三段 4 秒模拟素材，CMP 合成 12 秒 MP4。看片链分别从三个时间段实际解码出三个不同的图片摘要。计时从创建 Host 到抽帧核对共 41.98 秒。8 次链请求使用固定回执，每次输入 60、输出 20 tokens，合计 480 / 160，供离线计量使用。色块只验证媒体链路。
- 预算为零时，在第一次模型请求后手改第二镜，下一次请求含一条变化事实。后续两步沿用这条历史消息。关键帧生成被拒绝，画布与手改后的完整计划相同，任务创建和作业启动均为零。替换分镜指南和画布后，从事件副本恢复的消息与原会话逐条相同，未读取新版指南。
- 用 PRE-1 的 token 估算器统计导演请求，静态角色 61，目录 226，指南 465，画布摘要 121，拒绝结果 23。四步新增事实依次为 47、50、0、0，首步输入 4072，累计输入 18198，包含工具定义与历史。静态前缀一致。预热一次后测量 50 次从通用预设切换导演到列出四份指南的耗时，升序第 48 项为 2.76 ms。
- 通用预设、PRE-1 快照和 DIR-0 样本共 39 项通过，已有快照未更新。
