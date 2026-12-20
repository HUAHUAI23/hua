# PLY-6 三集剧本验收

在仓库根目录使用本槽位的隔离环境。浏览器用例需要本机已有 Playwright Chromium。测试只在内存中打包工作台组件，不启动桌面应用，不连接模型网关。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/tsc -p hua/e2e/m3/playbooks
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/playbooks/vitest.config.mjs route.spec.mts
source hua/scripts/engineer-env.sh E2 >/dev/null && node_modules/.bin/vitest run --config hua/e2e/m3/playbooks/vitest.config.mjs performance.spec.mts
```

## 《雨夜灯塔》

沿用 M3 原文。工作台和 Agent 工具共享 SQLite 上的 PLY、DOC 服务。工作台经 Playwright 绑定调用 Host，Agent 复用工具夹具的会话、画布绑定与审批。CHN 使用内存实现，计数取自 mock 编剧执行器。

- 390 × 844 窗口打开首集待审剧本，Tab 聚焦可见的采纳按钮，Enter 采纳。作者校订至 v2。
- 拒绝第二集报价，修订号和调用次数不变。Agent 续写第二集，作者校订至 v3，第三集承接 v3。
- 第二集大纲从 v1 改到 v2 后，第一集仍可交接，第二、三集均被阻止。重做第二集得到 v4，第三集仍引用旧稿，重做后得到 v2。
- 从 SQLite 备份仅复制 DOC 两表和 PLY 方法、作品、检查点三表到新库。逐位置核对检查点、父指针和输入版本，排除只在原机存在的运行 ID。核对旧稿与新稿正文，将第二集 v4 传给分镜链估价，不派发分镜。
- 三集各生成一份大纲和一份剧本，另有两次重做，共 8 次。M3 脚本账本省略第三集大纲，按同集大纲依赖执行时需多一次。备份恢复和交接增加 0 次调用。

改写了 mina 的 `apps/api/src/modules/screenwriting/revision-sync.integration.test.ts` 中采纳上游修改、保留下游历史和原位重做的用例。对照 `ScriptWorkbenchPage.tsx` 的按集定位，交互使用 hua 实际工作台。

## PLY §9

首屏包含一部有历史的百集作品和 19 部新作。百集作品每集五步，每步五版，均引用原文。预热后分别连续测首屏列表、末集定稿摘要各 100 次。另预热一次采纳，再逐集采纳 100 次。采纳从 CHN 返回 DOC 回执计到 PLY 提交后的检查点通知，排除准备、模型及全文比较。p95 取升序第 95 个值。

## 2026-12-20 E2 验收结果

共享 Linux 主机，Node 24.22.3，Vitest 4.1.11，源码模式。聚焦类型检查及两项功能测试通过。首次验收完成全部采样，三项延迟均超出预算。共享机负载会影响绝对时间。

| 操作 | 首次 p95 | 复测 p95 | §9 上限 |
| --- | ---: | ---: | ---: |
| 首屏 20 条 | 211.05 ms | 217.59 ms | 50 ms |
| 单集阶段摘要 | 194.19 ms | 183.74 ms | 100 ms |
| 采纳回执后提交 | 139.17 ms | 125.22 ms | 50 ms |

## PLY-PERF-1 复测

在 #601 基线上临时分段计时。每次从 SQLite 读取检查点后记录查询时间，再记录解析、校验和还原位置历史的时间，另计 `inspectHistory` 的 DOC 读取与依据追溯。表内为各段独立的 100 次均值，单位为 ms。

| 操作 | 检查点查询 | 解析与还原 | 依据追溯 | 其余 | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 首屏 20 条 | 8.83 | 39.52 | 89.52 | 12.21 | 150.09 |
| 单集阶段摘要 | 8.66 | 37.37 | 87.64 | 1.60 | 135.27 |
| 采纳回执后提交 | 30.57 | 37.57 | 不涉及 | 4.37 | 72.51 |

检查点加载占采纳事务均值的 94%。首屏与单集摘要中，依据追溯分别占 60% 和 65%。优化后移除分段计时，沿用相同数据和预热顺序。三项均执行正常的 p95 上限断言。

| 操作 | 修复后 p95 | §9 上限 |
| --- | ---: | ---: |
| 首屏 20 条 | 23.45 ms | 50 ms |
| 单集阶段摘要 | 6.58 ms | 100 ms |
| 采纳回执后提交 | 21.88 ms | 50 ms |
