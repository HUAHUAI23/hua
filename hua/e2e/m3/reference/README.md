# 参考片三镜验收

从仓库根目录运行，工程师按槽位替换 E3。第一条覆盖面板与 Host，第二条单独检查 REF §9 的热缓存预算。

```sh
source hua/scripts/engineer-env.sh E3 >/dev/null && node_modules/.bin/vitest run hua/packages/client/ui-reference/tests/panel.client.spec.tsx hua/packages/agent/tool-reference/tests/reference.spec.ts
source hua/scripts/engineer-env.sh E3 >/dev/null && HUA_REF_BENCH=1 node_modules/.bin/vitest run hua/packages/agent/tool-reference/tests/reference.spec.ts -t P95
```

面板测试从用户点击验证确认、重试与定位。Host 用例复用 [参考片工具夹具](../../../packages/agent/tool-reference/tests/reference.spec.ts)，从面板 Remote 采样、Agent 获批分析到保存候选，第二镜改用 @char_lin 并手写视频提示。随后[交接用例](../../../packages/agent/tool-reference/tests/handoff.ts)直接调用 shots_compile 执行器、Yjs 插入与 FLW，模拟视觉和文本回复、生成任务结算。确认前画布不变，插入后任务数为零，逐组发起三次运行，跟踪各自的运行 ID。每镜一张首帧、一段视频，画布再改第二镜后重编，核对节点、成功版本和任务数。此用例不覆盖桌面进程、CHN 服务装配或真实计费。

性能用例写入 500 镜，预热一次，测量 20 次，取升序第 19 个值。readMs 为 Host 读取首页五镜，toolMs 另计工具执行与会话记录，analyzeMs 从进入已授权的分析服务到拿到运行 ID，不等待模型回复。
