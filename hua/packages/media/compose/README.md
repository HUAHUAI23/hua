# @hua/compose

[成片合成规格](../../../docs/modules/CMP.md)的 Host 服务定义。工具和工作台通过 `ctx.compose` 调用 `validate`、`create`、`get`、`list` 和 `cancel`。任务归属项目，TSK 为本地任务分配 `ComposeTaskId`。

`EditListSchema` 解析外部及持久化的 EDL v1。清单含单视频轨、附加混音、纯文本字幕和横版或竖版 30 fps MP4 规格。时间单位为毫秒。素材仅以媒体 ID 引用，字幕保留换行，渲染时仍需作为数据转义。`placeClips` 按每段指向下一段的叠化时长放置片段，帧数按累计时间边界取整。`preflightCompose` 负责检查 EDL、项目内 ready 且可读的素材、Host 总时长、音轨数、字幕 UTF-8 字节数、CMP-2a 的叠化和字幕能力，以及临时空间上限和当前可用空间。

`estimateComposeBytes` 按配方视频和音频码率估算逐段规范化文件、成片和导入副本，峰值再加 Host 配置的安全余量。`createFakeCompose` 支持注入同一套配置、磁盘读取器和 `@hua/ffmpeg`，因此契约测试覆盖真实预检路径。移植的纯时间线逻辑来自 `reference/mina/apps/api/src/modules/media-compose/compose-engine.ts`，测试参考 `compose-engine.test.ts`，没有移植 mina 的服务端路由、仓储或队列。

同项目、同提交键只接受同一发起者和同一清单的重放。重放返回原任务的当前快照，失败或取消后重做须换键。调用方按 `ComposeError.code` 处理失败，底层原因仅供 Host 诊断。

## 契约测试

`createFakeCompose({ media, estimateBytes })` 创建独立的内存服务。夹具通过 `media` 提供项目内可读原件的类型和时长，通过 `estimateBytes` 提供空间估算或抛出能力、空间错误。fake 不读取真实文件，也不执行编码或持久化。

`tests/contract.ts` 导出 `composeContract`。每个用例需要两个素材互不可见的项目、各自的清单和可控执行器。参见 `tests/fake.spec.ts`，用 `start` 控制出队，用 `finish` 控制资源释放与结果提交，以复现取消和成功提交的两种顺序。

## 本地存储

Host 在 TSK 和 MED 迁移后以模块名 `compose` 注册 `COMPOSE_MIGRATIONS`。v1 的 `compose_jobs` 以本地任务 ID 为主键，保存项目、EDL v1 快照、规范化 JSON 的 SHA-256、成片时长、可空的输出媒体 ID 和毫秒时间戳。任务状态和进度由 TSK 管理。合成记录与运行态媒体引用均不参与云空间备份。

Host 插件在 `huaDb`、`localTasks`、`mediaStore` 就绪后调用 `providePersistentCompose(ctx, options, executor)`。调用方提供项目内素材读取器、预检资源和执行器。提交按对象键名排序，保留数组顺序，先以摘要和发起者查询 TSK，再对新请求预检。TSK 首次入队的写事务同时保存清单，并将视频与音轨按媒体 ID 去重后交给 MED 持有，所有者为 `compose_job`，角色为 `input`。任务查询从 TSK 取得当前版本和顺序，只补读项目内快照的时长。

项目内素材读取器由 `projectComposeMedia(ctx.mediaStore)` 提供：先用 MED 的 `projectAccess` 判断该项目是否引用了素材，再用 `get` 读取 MIME 与时长；无引用、非 ready、原件不可读、非音视频或缺少时长时返回 undefined，预检报告 `HUA_COMPOSE_MEDIA_UNAVAILABLE`。`providePersistentCompose` 同时为 `compose_job` 注册项目解析器，按 `compose_jobs.project_id` 解析。

执行器收到经摘要和 EDL v1 校验的快照。CMP 在入队事务中将去重后的输入 ID 写入本地表 `compose_job_inputs`。TSK 结算时，CMP 按任务 ID 删除这些记录，用返回的媒体 ID 调用 `mediaStore.unref`，清单损坏也可清理。输出导入与结果引用由执行器负责，`onSettled` 与输入释放共用终态事务。结算失败时，输入记录和媒体引用一起回滚。事件只由 TSK 提交后发出。

## 转码与画面拼接

Host 将同一份 `ComposeRenderOptions` 传给 `providePersistentCompose` 和 `createComposeExecutor(options, finish)`。指定已存在的本地临时根目录 `workRoot`，用 `availableBytes()` 实时读取所在卷的剩余空间。执行器开工时重查项目权限、素材、空间和编码能力，经 `mediaStore` 定位原件，用 `@hua/media-derive` 串行生成规范化片段。同一代次内复用相同配方，进度仍按清单逐段上报。

拼接按累计帧位置硬切或叠化。每批至多 12 段，较长清单再拼接各批，跨批叠化保留全片时间位置。每次拼接进程结束上报一步。转码、探测和拼接共用 TSK 的取消信号和 Host 的 FFmpeg 进程限制。

`finish(execution, edl, pictures)` 在 Host 内接收无声画面 `video`、含双声道原声或静音的 `normalized` 片段路径、按 EDL 时间线混合并裁齐画面的 AAC `audio` 文件，以及已完成 H.264/AAC 封装并通过流、尺寸与单帧时长偏差核验的成片 `output` 与 `probe`。字幕非空时由 Host 生成转义后的 ASS 文档，搭配隔离的 `fonts.conf` 与随包中文字体烧录；空字幕轨跳过烧录直接封装。回调负责导入与终态结算，所有临时文件仅在回调期间有效，任务结束时清理私有目录。画面、音频与输出时长核验的纯逻辑移植自 `reference/mina/apps/api/src/modules/media-compose/compose-engine.ts` 的 `timelineArguments` 与 `composeClips`，叠化按 hua 清单中前一段的设置计算。

工作台的 `ComposeController` 只接受桌面 owner 的请求。按项目和画布调用规划器取得固定选版，校验与入队均重新解析 EDL，返回分轨行号（从零开始）。人工提交使用客户端生成的 UUID。

工作台的 save 只接收项目和成功任务 ID，由 Host 打开系统保存对话框（Windows PowerShell、macOS AppleScript、Linux Zenity）。用户确认后流式复制 MED 原件到目标同目录，核对长度后原子替换。

ComposeController.watch 在订阅时读取项目最近 20 条任务，按 TSK 已提交的更新、结算与恢复事件刷新。取消请求交给 TSK，断开订阅仅释放监听。
