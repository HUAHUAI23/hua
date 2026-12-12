# 分镜分类器验收记录

日期：2026-09-21。范围：分镜表与分镜视频聊天的共享语义分类、图片参考、联合修改与冲突保护。没有接入 Jev 服务。

## 真实模型分类

使用工作区现有系统模型配置，本次实际解析到环境模型 `gemini-3.7-flash`。脚本优先读取后台保存的系统配置，未保存时使用环境配置；不读取或输出用户密钥。

两轮相同的 25 个案例均通过，第二轮包含完整调用用量记录：

| 指标 | 结果 |
| --- | --- |
| 预期操作、范围及目标校验 | 25/25 |
| 单次分类中位耗时 | 2,655 ms |
| 单次分类 P95 | 4,260 ms |
| 输入 token 合计 | 50,212 |
| 输出 token 合计 | 1,122 |

覆盖缺失／空白／已有分镜表的三图生成要求、13–15 秒与第 13–15 镜的区别、新镜头数量、参考与目标分离、排除条件、按标题选镜、全表与已绑定节点范围、礼貌请求、只读咨询、编排子集、不存在的镜号、跨集请求、模糊反馈、历史图片未重传和对建议的追问。

这是有限合成案例集的路由符合率，不是泛化准确率或经过校准的置信度；未把 `certainty` 当作概率。第一轮未填齐跟踪标识，未采集到 token 用量，因此用量与延迟表采用第二轮完整记录。实际供应商价格未在本次验收中核实，不用 token 数量推算货币费用。

原始决策与指标见 [classification-results.json](./classification-results.json)。

## 真实多模态链路

使用可复现的三张合成双格 PNG，内容为红球依次靠近、绕过蓝盒并停在黄旗旁。未使用用户业务图片。

1. 分镜表聊天携带旧 `revise` 模式、三张图片及完整生成要求，真实分类器将其路由到整表生成。
2. 生成六个稳定 ID 的镜头，每镜 14 秒，共 84 秒，正文正确包含红球、蓝盒及黄旗的事件顺序。
3. 将前两镜绑定到内存画布节点，从分镜视频聊天要求依据原图优化全部已绑定节点。
4. 生成前两镜的正文、视频提示词及联合保存载荷，保持全部时长，后四镜内容逐项相同；目标节点 ID 与初始绑定一致。
5. 准备结果期间原始文档版本和正文不变。模型读取了实际图片内容，不是模拟模型返回值。

该链路一次实测通过，共六次模型调用，整体约 41 秒。视频编译使用测试视频模型配置，未提交视频渲染任务。文档和画布仓储为内存测试实现；真实事务提交、回滚与并发写入由下述 PostgreSQL 测试单独验证，不能将两者描述为一次生产数据库端到端操作。

正文、优化结果、目标 ID 与调用指标见 [multimodal-results.json](./multimodal-results.json)。该记录不构成用户原始三张宫格图的创作质量验收。

## 自动化回归

- Agent、Chat、Series 三个模块：614 项通过、21 项跳过、0 失败。跳过项包含显式开启的真实模型和数据库集成测试；相关分镜测试已另行执行。
- 真实 PostgreSQL：12 项通过，覆盖原子提交、事务回滚、提示词单独变化、并发、旧版本、重放和客户端写入锁。
- 浏览器：9 项通过，覆盖三图上传、空表／已有表模式、批量请求、联合保存失败重试、旧建议拒绝、独立节点及损坏草稿恢复。
- 分类器错误输出、无效／重叠参考目标、正文在分类期间变化、节点删除／重绑等边界由模拟模型测试覆盖。

## 复现

在仓库根目录执行，真实模型命令会调用当前配置的供应商并产生用量；只传输合成案例，不修改业务数据库：

```sh
bun apps/api/scripts/eval/storyboard-intent.ts /tmp/storyboard-intent-eval.json
bun apps/api/scripts/eval/create-storyboard-grids.ts
MINA_STORYBOARD_LIVE=1 bun test apps/api/src/modules/agent/agent-responder.test.ts --test-name-pattern 'live model accepts'
```

最后一条命令使用 `/tmp/mina-storyboard-grids` 下的图片，结果写入 `/tmp/mina-storyboard-live-flow.json`。普通测试不会自动调用真实模型。

```sh
bun test apps/api/src/modules/agent apps/api/src/modules/chat apps/api/src/modules/series
MINA_STORYBOARD_DB_TEST=1 bun test apps/api/src/modules/series/storyboard-canvas-persistence.integration.test.ts
bunx --no-install playwright test --config playwright.series-studio-ui.config.ts tests/episode-production-ui.spec.ts --workers=1 --grep 'storyboard chat distinguishes|shot video chat uploads|failed joint save|stale storyboard proposal|independent video node|storyboard cleared|damaged storyboard'
```
