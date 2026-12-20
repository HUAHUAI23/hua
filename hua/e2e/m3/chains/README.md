# CHN-7 离线验收

从仓库根目录运行，按槽位替换 E1。沿用 M3 合成样本的受管 FFmpeg、ffprobe 和字体资源。独立配置只收集本目录的用例。

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && node_modules/.bin/tsc -p hua/e2e/m3/chains --noEmit
source hua/scripts/engineer-env.sh E1 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/chains/vitest.config.mjs --maxWorkers=1 --reporter=verbose --silent=false
```

## 验收记录

2026-12-20 在 Linux x86_64 分组运行，6 项通过。

- 七链分别回放正常、首次返回错误对象后修复成功、连续两次返回错误对象耗尽，共 21 种组合。使用真实注册表、SQLite、提示词库和 JSONL Session，冷启动逐次核对 35 次模型请求。文档、资产、风格、看片附件和审阅上游使用固定测试数据。
- 一句话生成剧本和三镜分镜。参考 mina 的 `apps/api/src/modules/agent/chains/production/storyboard-to-video/chain.test.ts` 改写上下文断言，逐镜检查 hua 请求内的完整剧本、完整分镜和唯一目标镜号，不约束 JSON 字段顺序。人改剧本后两个入口均拒绝旧计划，画布零写入。显式指定剧本第 2 版和原分镜重编，核对工作台 Remote 与工具的输入、图、逐镜摘要和回执。
- 真实 Yjs 画布插入后尚无任务。按镜号调用 FLW，TSK 的离线供应商依次返回红、绿、蓝视频，每段 4 秒。取每镜有效输出组装 EDL，经本地队列和 CMP 合成 12 秒 MP4，将成片作为本地视频节点加入同一画布授权看片。MED 实际抽帧，核对三个不同附件摘要和逐镜审阅的时间引文、未知项。模型回答来自固定样本，未评估视觉识别质量。工作台入口调用 Host 控制器，未启动 Electron。审批和刷盘在此场景中模拟。
- Intel Xeon E5-2696 v2 2.50 GHz，分别预热 3 次再测 30 次，取升序第 29 项。已加载 500 个资产的快照，100 镜各绑定 10 张主图，纯编译 p95 为 58.84 ms，目标 200 ms。SQLite 存有 1 万次已取消运行，按 ID 读取状态 p95 为 0.36 ms，目标 50 ms。计时不含准备、断言、推理与媒体处理。
