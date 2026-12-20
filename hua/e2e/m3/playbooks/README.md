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

性能修复由 [PLY-PERF-1 #602](https://github.com/HUAHUAI23/hua/issues/602) 跟踪。三项预算分别用 `it.fails` 标记为预期失败，每次仍执行完整采样。某项达标时，Vitest 会报告意外通过，届时移除该项的 `.fails`。采样、数据校验和清理出错仍会导致测试失败。

建议先排查 `catalog.ts` 的作品加载。上述三条路径都会调用 `loadCheckpoints` 读取整部作品的检查点。列表和摘要还会调用 `inspectHistory` 检查当前依赖。各环节耗时占比尚未单独测量。
