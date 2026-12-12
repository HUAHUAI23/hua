# 18 — 成片合成：不卡死、失败说清原因、资源击穿保护

> 状态：已实施（2026-11-25，分支 `fix/agent-protocol-resilience`）。无表结构变化，不需要升级脚本。
> 起因：灰度会话 `agent_session_a443689b685244229205` 的成片三次失败。灰度是 2 个实例，每个 1 核 2 GB。

## 0. 诊断（灰度库只读 + 本地复现）

| 现象 | 说明 |
|---|---|
| 每次尝试都占满 16 分钟租约，`error_debug_message` 为空 | 两次尝试都没有走到会记录错误的地方：ffmpeg 有 15 分钟上限，到时会写错误再重排，但没有写 |
| 租约一到，另一个实例在同一毫秒接手（`attempt 2`） | 卡住的尝试仍占着它所在实例；第二个实例接手后也卡住。两次用完即失败，原因丢失 |
| 第一次尝试在第 18 分钟仍无任何日志 | 卡在没有时限的步骤：从对象存储读片段（S3 客户端和管道都没有超时）或上传结果（约 100 MB 一次性上传） |
| Agent 作业 30 分钟就判失败 | 合成最长可到 2 × 16 分钟，作业先放弃 |
| 卡住的尝试一直占着本实例的合成位（`#busy`） | 两个实例各卡一个，整个灰度就不再合成任何成片，直到重启 |

工作量本身不重：12 段 1280×720、共 144 秒，本地流复制 0.6 秒；重新编码单核 87 秒。但旧的编码方式把所有片段放进一个 ffmpeg，且 ffmpeg 按宿主机核数开线程：16 线程峰值 1.3 GB、64 线程 4.3 GB，超出 2 GB 容器。

## 1. 每一步都有时限，卡住的尝试一定结束

- 整次尝试上限 `attemptTimeoutMs`（20 分钟）：到点中止当前步骤、停止续租。
- 读片段：按大小给时限（30 秒 + 大小 ÷ 256 KB/s），并且 60 秒收不到任何数据即判停滞。中止信号一路传到 S3 请求。
- 上传：从磁盘按 8 MB 分片上传（16 MB 以下一次上传），每片有自己的时限并重试一次；失败时让存储丢弃已传分片。结果不再整个读进内存。
- S3 客户端：连接 10 秒、无响应 120 秒即失败（对所有服务端读写生效）。
- 如果某个等待忽略了中止（无法打断的 await），超过上限后本实例照样放下它，继续处理别的合成，并记录日志。

## 2. 租约续期：只有进程真的不在了才会被接手

- 租约改为 2 分钟，运行中每 20 秒续一次。续租失败（已取消或已被接手）时当前尝试立即停止，什么也不写。
- 被接手时，记录里追加 `[MEDIA_COMPOSITION_WORKER_LOST] attempt N stopped renewing its lease…`，说明那个进程退出、被杀或卡死；最后一次也丢失则以 `MEDIA_COMPOSITION_WORKER_LOST` 失败。

## 3. 失败原因

- 失败码（`error_code`，接口和 Agent 可见）：`DOWNLOAD_FAILED`、`ENCODE_FAILED`、`UPLOAD_FAILED`、`TIMED_OUT`、`OUT_OF_MEMORY`、`NO_DISK`、`WORKER_LOST`、`TOO_LARGE`（均以 `MEDIA_COMPOSITION_` 开头），以及片段本身的错误码。
- 调试信息（`error_debug_message`，仅后台）按尝试逐行追加，不再被覆盖：`[失败码] attempt N failed while <步骤>: <原因>`，满 2000 字时保留最新的。
- 日志：每一步写 `Media composition step.`（含 `stage`）；失败写 `Media composition failed.`（含步骤、失败码、耗时）；成功写方法、片段数、输入输出大小、耗时与 ffmpeg 峰值内存。被接手的旧尝试迟到的结果也写日志，不再丢失。
- Agent：作业等待改为 50 分钟（覆盖两次尝试及租约）；失败摘要带上原因，例如「could not be produced (the shot videos could not be read from storage, MEDIA_COMPOSITION_DOWNLOAD_FAILED)」；仍在合成时说明还在进行。

## 4. 内存与 CPU 击穿保护

- 重新编码改为逐段归一化（同一画幅、30 fps、未压缩声音），再把各段的画面直接拼接、声音统一编码一次。内存只相当于一个解码器加一个编码器，与片段数量无关：12 段本地实测峰值 163 MB（旧方式 1.3–4.3 GB）。片段之间没有编码器空隙；12 段累计音画差 16 ms。
- ffmpeg 线程固定为 2（`ffmpegThreads`），不再随宿主机核数增长；niceness 10，单核时 API 请求优先。抽帧的 ffmpeg 同样降低优先级。
- 每个 ffmpeg 进程每 250 ms 采样常驻内存，超过上限（768 MB，且不超过开始时容器余量减 256 MB）立即终止，记为 `OUT_OF_MEMORY`，不会让容器的 OOM 杀掉 API 进程。
- 开始前检查：容器可用内存（cgroup v2/v1，页缓存可回收部分不算占用）少于 512 MB 时不领取新的合成，每 5 分钟写一次告警日志；工作盘可用空间不足「输入 × 3 + 256 MB」时以 `NO_DISK` 失败。

## 4b. 临时磁盘：不再把 Pod 撑到被驱逐（上线后补充）

上线后灰度 Pod 被驱逐：`Pod ephemeral local storage usage exceeds the total limit of containers 100Mi`。成片把 12 段片段（约 100 MB）、编码中间件和结果写进容器自己的可写层，Sealos 对整个 Pod（含日志）只给 100 Mi。旧版本没到这一步只是因为卡在了下载上。

- 统一的临时空间 `lib/process/scratch.ts`：`MINA_SCRATCH_DIR`（挂载卷路径）与 `MINA_SCRATCH_LIMIT_MB`（上限）。未配置挂载卷时写在容器层，上限默认 64 MiB；配置了挂载卷而未给上限时以卷的剩余空间为准。
- 写之前先预留：同一进程内所有任务的预留合计不超过上限，不够就直接失败，什么也不写，并写明需要多少、可用多少、怎样配置。成片预留「片段 × 2.5 + 16 MiB」（编码时每段编完就删掉原片段，峰值约为片段加结果）；参考片分析预留「源视频 × 2 + 32 MiB」。
- 运行中每秒统计目录大小，超过预留立即中止（`MEDIA_COMPOSITION_NO_DISK`）。空间不足不重试：再试也不会多出空间。
- 参考片分析空间不足返回 507 `REFERENCE_VIDEO_NO_SCRATCH_SPACE`。
- 成片面板：从面板发起的合成不属于任何 Agent 作业，没有会话事件通知结束，所以排队或进行中时每 5 秒刷新一次；失败时显示记录的原因（无法读取镜头视频、临时空间不足或不可写等）。
- 持久卷不会随重启清空：任务正常结束、失败或超时都会删掉自己的目录；进程被杀时留下的目录，由每小时第一次开工前的清扫删除（只删本程序的 `mina-compose-*` / `mina-reference-*`，且 3 小时未改动，远长于任何任务的时长）。每个实例各用自己的卷。

**部署要求**：给应用挂一个持久卷（例如 `/data/scratch`，2 GiB 以上），设置 `MINA_SCRATCH_DIR=/data/scratch`，可选 `MINA_SCRATCH_LIMIT_MB`（建议卷大小的八成）。镜像以 uid 10001 运行，新卷默认属于 root：需在 Pod 上设置 `securityContext.fsGroup: 10001`，否则目录不可写（启动时报错 `Scratch space is unusable`，成片立即以 `MEDIA_COMPOSITION_NO_DISK` 失败并写明原因，不重试）。不挂卷时成片只能处理约 20 MB 以内的片段，超过会明确失败而不是驱逐 Pod。

## 4c. 生成视频的抽帧走集群内网

每个生成的视频都会抽首帧、尾帧、封面。原来服务端先签一个读地址再 `fetch`，但签名地址指向对象存储的公网域名（`MINA_S3_ENDPOINT`），Pod 从公网域名拉自己桶里的文件，会按公网流量计；而且整段视频先读进内存，再写进容器层临时目录。

- 改为经 `MINA_S3_INTERNAL_ENDPOINT`（集群内网）流式读取到临时空间，不再签发读地址；视频不整段进内存。
- 抽帧同样在临时空间里预留（视频大小 + 8 MiB），用完即删，并纳入每小时的残留清扫（`mina-video-frame-*`）。
- 空间不足时任务错误里只写「服务器暂时没有临时空间」，路径与卷配置只进日志。

成片的读片段、上传结果、参考片分析本来就走内网端点。仍使用签名地址的只剩交给模型服务商或浏览器的链接，它们在集群外，必须走公网。

## 5. 创意市场清理

同一份日志里的 `advanceMarket` 外键报错是另一个已有问题：回收「只被驳回 / 撤回版本引用、已过 30 天」的内容时，这些版本行仍引用内容，删除被外键拒绝，整批每天失败。现在在同一条语句里连同这些版本一起删除；仍被许可（购买记录）或商品当前 / 待审版本引用的不删。市场维护各步骤互相隔离，一步失败只记日志，不影响后面的步骤。

## 6. 测试

- `lib/process/run-command.test.ts`：内存超限终止、峰值记录、niceness。
- `lib/process/resources.test.ts`：cgroup v2 / v1 / 宿主机回退、磁盘余量。
- `lib/process/scratch.test.ts`：预留合计不超上限且用完归还、剩余空间约束与配置提示、超出预留只报一次、默认上限。
- `media-compose/compose-engine.test.ts`：逐段归一化参数、拼接参数、真实 ffmpeg 的复制 / 编码路径与步骤、内存上限。
- `media-compose/media-compositions.service.test.ts`：读片段停滞（步骤与重试）、整次尝试超时且期间续租、无法中止的尝试放下并停止续租、内存不足不领取、磁盘不足、租约丢失不写记录、真实 ffmpeg 全流程。
- `media-compose/media-compositions.repository.integration.test.ts`：续租后不被接手、过期接手并记录丢失、旧尝试不能再写、调试信息逐行追加与截断。
- `market/market.integration.test.ts`：撤回版本的旧内容连同版本删除，已上架内容保留。
- `agent-capabilities/production/production-pack.test.ts`：等待时长、失败原因摘要。

## 7. 上线

无表结构变化。先给应用挂临时卷并设置 `MINA_SCRATCH_DIR`（见 4b），否则较大的成片会因空间不足明确失败。部署后两个实例重启，卡住的尝试随之释放；对灰度会话点「继续」或让 Agent 重新合成即可。若仍失败，后台查 `media_compositions.error_debug_message` 与日志中的 `Media composition step.` / `Media composition failed.`，可直接看到停在哪一步、什么原因。
