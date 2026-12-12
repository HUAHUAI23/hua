# 隔离 mock 负载测试

只通过以下入口运行；入口创建临时 PostgreSQL、清空环境、遮蔽 `.env` 并禁止外网。无需任何真实聊天、图片或视频 API。

```sh
python3 scripts/test-offline.py --script scripts/performance/mock-load.ts --smoke
python3 scripts/test-offline.py --script scripts/performance/mock-load.ts
python3 scripts/test-offline.py --script scripts/performance/mock-load.ts --diagnostic
```

测试进程与被测 API 进程分开，数据库仍在同一测试主机。每个场景生成独立线程/任务及合成账户；结束后清理 schema、连接和进程。完整执行会写入 `docs/performance/evidence/mock-load-full.json`，预跑写入 `mock-load-smoke.json`。这些文件会被同类型后续运行覆盖，比较前请保存原始结果。

诊断模式写入 `mock-load-diagnostic.json`：复测 1000 路统一释放、1000 路自然进入，以及 20 个任务的生产默认 Cron。它额外记录仓储方法耗时、有效租约活动峰值、最多 10 条无凭据的错误样本。首轮结果和解释见 [测评报告](../../../docs/performance/mock-load-assessment.md)。

## 真实执行范围

- ChatService、聊天仓储、消息/运行/步骤落盘、生产增量协议与事件总线。
- PostgreSQL 供应商准入队列：共享通道默认 4 路运行、64 路等待；独立通道每测试账户一个。真实凭据解析被替代，测试标识不是真实 key。
- TasksService、任务领取/续租、TaskLifecycle、持久回执、终态保存及任务事件落库。
- 本地 HTTP/WS、生产 ServerLifecycle 与 WS 连接/缓冲预算；租户和正文一致性检查。HTTP/WS 路由为测试包装，并非正式路由的完整鉴权/回放链路；任务事件使用测试订阅转发。
- 固定数据库连接池上限 10，所选领域表由当前正式 schema 生成。与未纳入测试的表之间的外键未创建。

没有运行真实登录/JWT/协作权限中间件、真实凭据解密、完整 agent 工具与提示词构造、付费余额预占、对象存储、图片解码、视频转码、TLS/反向代理或浏览器画布。因此这是服务链路负载测试，不是完整生产应用容量验收。

## 负载与计数

- 独立通道：50/100/250/500/1000 个账户，各提交一个聊天请求。mock 取得准入后先等待统一释放，尽量形成相同数量的同时活动流；必须查看 `peakActive` 与 `barrierReached`，不能把申请数当作实际活跃数。诊断中的 `peakValidActive` 还会剔除已失去租约的回调。
- 每路独立通道 mock 输出 40 块、每块间隔 50ms；共享通道输出 20 块。内容带租户标识，最终持久结果与 WS 拼接结果逐条核对。
- 统一释放前的准备等待会进入 `firstDeltaFromSubmitMs` 和 `finalFromSubmitMs`，不能把这两项直接当成生产模型首字/总响应延迟。`firstDeltaAfterBarrierReleaseMs` 单独观察释放后的应用延迟。
- 共享通道：50/250/1000 路申请，保留生产默认准入容量、排队轮询及聊天重试策略；分别记录 HTTP 受理、成功、失败、错误码和实际同时生成数。
- 任务：100/500/1000 个任务使用默认 **4 路执行并发**，另做 32 路配置比较和模拟失败/取消。mock 同步任务耗时 100ms、只输出资源引用，不做真实媒体处理。
- 任务基线测试每 **100ms** 调用一次真实 `startQueuedTasks()`，用于隔离执行服务瓶颈；没有运行生产 Cron 的其他巡检阶段。它不等于项目默认每 5 秒调度的吞吐。
- 诊断的 20 任务场景使用真正的 `BackgroundTaskScheduler` 和默认 `*/5 * * * * *`；工作流巡检替身无操作，没有加载其他可选巡检服务。它测量主任务调度间隔的影响，仍不包含整套生产后台负载。

## 指标边界

- 延迟包含客户端 HTTP 受理、终态、消息投递、历史补读，以及服务端准入/任务等待。
- `submissionAckMs` 从负载端发起 fetch 计时，包括客户端 HTTP 连接调度；`serverHttpMs` 从服务器进入提交 handler 开始计时。两个指标不能混用。`finalFromSubmitMs` 包含成功和失败终态，不是只对成功请求统计。
- `repositoryMs` 是方法调用到结束的墙钟耗时，含连接池等待、SQL 往返和应用处理，不是数据库单条 SQL 执行时间。只在诊断模式启用。
- `eventLoopTimerLagMs` 是 100ms 计时器延迟采样，不是所有事件循环任务的精确分布。
- CPU/RSS/heap 是被测 API 进程；不含数据库或负载进程。API 子进程还加载了 schema 建表工具和测试替身，RSS 基线包含这些固定开销。CPU 百分比以单核为 100%，包含该进程各线程；它们仍会竞争同一主机资源，不能外推成另一种硬件的容量。
- SQL 数包含被测服务查询及少量采样/收尾查询；WAL 是该独立测试集群区间增量。没有测出数据库连接池等待时间或生产磁盘能力。
- 实时预算对象跨场景复用，其累计发送/拒绝和历史峰值要按累计值理解；`eventBytes` 和客户端接收字节按场景重置。均为未压缩应用数据，不是公网带宽实测。
- 成功率分母包含全部申请；HTTP 202 不等于生成成功。`completed: true` 仅表示测试场景执行完毕，不代表满足上线延迟目标。
- 这轮是短时突发负载与排空观察，不是持续到达率测试或两小时耐久验收。

当前脚本还检查持久正文与实时正文一致、数据库终态计数、重复执行、意外断连、残余工作及关闭后的连接数；停机有错误会以非零退出。首轮 full/diagnostic 的历史检查只比较状态和账户，实时完成正文则与所有增量比较；新增的持久正文和显式停机断言已在最终 smoke 验证，未将旧结果改写成新版本执行结果。每次证据保存源码 SHA-256；首轮 full 的哈希独立保存在 `mock-load-source-snapshot.json`。
