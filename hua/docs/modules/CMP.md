# 模块规格：CMP 成片合成

- 负责人：E3-codex（SPEC-CMP），实现归属 B2
- 评审人：E6-slot、B0（方向审批），接口协作方为 MED、TSK、B7
- 状态：评审中
- 里程碑：M3「一句话成片」
- 相关：[任务 #287](https://github.com/HUAHUAI23/hua/issues/287)、[02 模块清单 CMP](../02-module-breakdown.md#2-模块清单)、[01 服务目录](../01-architecture.md#4-服务目录)、[B2 §5.7](../engineering/B2-data-media.md#57-成片合成引擎m3)、[B7 §5.6](../engineering/B7-domain-chains.md#56-成片规划与参考片复刻)

## 1. 职责与边界

给定一份已选定镜头版本的剪辑清单（EDL），CMP 在本机校验素材、按入出点切片、拼接及转场、混音、烧录字幕、封装并导入成片。人和 Agent 共用 `ctx.compose`。成功的判据是能用返回的媒体 ID 播放成片。另存文件是独立操作，失败后无需重新合成。

- B7 的 `composePlanner` 负责从分镜选版、对齐接缝并生成 EDL。CMP 固定提交时的媒体 ID 和参数，后续改稿不影响运行中的任务。缺镜头时返回清单位置，禁止自动生成、替换或跳过素材。
- [MED](MED.md) 管原件、派生、探测、引用、回收和播放。[TSK](TSK.md) 管任务、进度、取消、重启对账及 Agent 通知。B1 提供打包的 ffmpeg 与 ffprobe。合成离线可用，无厂商调用和额度消耗。
- 参考 mina 的[入口](../../../reference/mina/apps/api/src/modules/media-compose/media-compositions.routes.ts)与[类型](../../../reference/mina/packages/contracts/src/modules/media/composition.schemas.ts)，沿用有序片段、裁剪、原声开关、叠化和请求去重。M3 只做一条主视频轨，变速、重构图、定格、云端渲染和项目归档导出均在范围外。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/compose` | L2 服务定义、fake、Host provider、迁移和 ComposeController | `compose` |
| `@hua/tool-compose` | L3 工具注册、参数适配与结果摘要 | `huaTools`（消费） |
| B5 剧本工作台与工具卡片 | L3 客户端，通过 Remote 调用服务，订阅进度 | `remote`（消费） |
| `@hua/gen-tasks` | 本地任务调度、进度和 jobs 桥接，需扩展，见 §3 | `genTasks` |
| `@hua/media-store`、`@hua/ffmpeg`、`@hua/db` | 媒体、受管子进程、事务与迁移 | `mediaStore`、`mediaDerive`、`ffmpeg`、`huaDb` |

消费者只依赖服务定义。Controller 从当前工作区解析项目与用户身份，工具从执行上下文解析项目、Session 和调用 ID。两者都检查项目内素材的读取权与结果写入权。Host 用 `ctx.effect` 注册执行器、迁移、媒体 owner 和订阅，卸载时停止接单、终止子进程并释放注册。

## 3. 服务接口

以下是 M3 接口提案。项目和媒体 ID 沿用 `@hua/ids`，`ComposeTaskId` 是 TSK 分配的本地任务 UUIDv7 品牌，`TaskInitiator` 沿用 `@hua/contracts`。外部输入和持久化 JSON 使用严格、带版本的 schema 校验。

```ts
interface Cut {
  mediaId: MediaObjectId
  inMs: number
  outMs: number
  audio: 'keep' | 'mute'
  dissolveMs: number
}
interface EditList {
  version: 1
  clips: readonly Cut[]
  tracks: readonly {
    mediaId: MediaObjectId
    inMs: number
    outMs: number
    atMs: number
    gain: number
  }[]
  captions: readonly { startMs: number, endMs: number, text: string }[]
  output: { size: '1920x1080' | '1080x1920', fps: 30, format: 'mp4' }
}
type Stage = 'check' | 'transcode' | 'join' | 'mix' | 'subtitle' | 'mux' | 'import'
interface ComposeView {
  taskId: ComposeTaskId
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  statusVersion: number
  durationMs: number
  progress: { stage: Stage, completed: number, total: number }
  outputMediaId?: MediaObjectId
  error?: { code: ComposeErrorCode, stage: Stage, itemIndex?: number }
}
interface Compose {
  validate(projectId: ProjectId, edl: EditList): Promise<{ durationMs: number, requiredBytes: number }>
  create(projectId: ProjectId, edl: EditList, initiator: TaskInitiator, idempotencyKey: string): Promise<ComposeView>
  get(projectId: ProjectId, taskId: ComposeTaskId): ComposeView
  list(projectId: ProjectId, limit: number): readonly ComposeView[]
  cancel(projectId: ProjectId, taskId: ComposeTaskId): Promise<ComposeView>
}
```

### 清单语义

- 时间均为非负整数毫秒，区间左闭右开。1–120 段，允许重复媒体。视频须为 MED 中本机可读的 ready 视频，满足 `inMs < outMs ≤ 源时长`。按显示方向等比缩放、补黑边，统一帧率、像素格式与时间基。视频取最接近目标时刻的帧，按累计时间换算帧号，取整后片段不得为空。
- `dissolveMs` 指向下一段。0 即硬切，末段必须为 0。叠化上限 3000 ms，每段首尾重叠之和须小于段长。成片时长为各段裁后时长之和减去全部重叠。例：5 秒和 4 秒的镜头叠化 1 秒，第二段从成片第 4 秒开始，全片 8 秒。
- 保留的原声随视频裁剪，在叠化区间交叉淡化。静音或无声镜头补等长静音。附加音轨取音频原件的有效区间，从成片 `atMs` 起混入，线性增益 0–2，允许多轨重叠，超出成片部分裁掉。统一为 48 kHz 双声道，混音限幅，片尾与画面齐平。
- 字幕按成片时间排序，区间非空、互不重叠且在成片内。只接受非空纯文本，保留换行，按数据转义控制字符和样式指令，使用随包字体烧录。禁止传入路径、URL、滤镜表达式或进程参数。空字幕轨跳过烧录。
- MP4 目标为 H.264 视频与 AAC 音频。B1 在各平台验证可用编码器、转场滤镜、字幕渲染和中文字形，见 [S4](../spikes/S4-ffmpeg.md)。不假定提供 libx264，不回退到系统 PATH。缺少清单所需能力时在开工前报告。

### 调用与执行

| 方法 | 前置条件与结果 | 重复调用 |
|---|---|---|
| `validate` | 检查清单、素材权限与探测结果、编码能力、成片时长和空间，返回估算，无预留 | 只读，随素材和空间变化 |
| `create` | 先查项目内幂等键。新请求执行预检，在同一事务写任务、清单和输入引用，提交后即返回排队摘要 | UI 每次明确提交生成 UUID，Agent 用 `sessionId:callId`。同键同发起者同清单返回原任务，冲突拒绝，并发靠唯一约束收敛 |
| `get`、`list` | 只读项目内任务，单项缺失或越权统一报未找到。列表按创建时间和 ID 倒序取 1–20 项，无记录返回空数组 | 无副作用 |
| `cancel` | 对项目内任务向 TSK 请求取消，返回当前摘要，终态以提交结果为准 | 已请求或已结束时返回现状 |

所有方法免费。服务错误为带稳定码的 `HarnessError`，见 §8。失败或取消后再次合成用新键，保留原任务供诊断。

现有 `genTasks.create` 依赖生成草稿、连接和画布节点来源。M3 先在 TSK 提供本地任务接口，支持注册 `compose` 执行器、同事务入队、查询、报告进度、取消和 `attachJob`。TSK 保存项目、发起者、幂等键、状态、版本、执行代次、取消请求、进度、错误和投递收据。CMP 只通过该接口交互，不构造模型草稿或另建队列。执行器接收任务 ID、代次、AbortSignal 与进度回调，旧代次的进度和结果一律拒绝。Agent 的 job 绑定原 Session，UI 任务无需伪造 Session。

执行器复查输入和剩余空间，调用 MED 的 M3 `transcode` 派生逐段规范化，再经 `ctx.ffmpeg` 拼接转场、混音、烧录字幕、封装和探测。中间格式约定为与目标尺寸一致的 30 fps、yuv420p 视频和 48 kHz 双声道音频，派生键包含源摘要、裁剪、原声选项、目标规格和配方版本。仅 Host 解析 MED 文件位置，使用受控本地输入和参数数组，禁用网络协议与外部资源。封装完成后核对流、尺寸和时长，才可导入。

## 4. 数据

`@hua/compose` 注册 `compose` 迁移 v1。按 [09 §5.1](../09-data-placement.md#51-本地云空间列订阅云空间后是否备份)，执行记录仅在本机保存。实现迁移时同步登记该表和 TSK 本地任务表。

| 位置 | 字段、约束与生命周期 |
|---|---|
| `hua.db.compose_jobs` | STRICT 表。共用 TSK 本地任务主键 `task_id TEXT PRIMARY KEY`，外键关联任务。必填 `project_id TEXT`、`edl_json TEXT`（v1 快照）、`edl_hash TEXT`（规范化 JSON 的 SHA-256）、`duration_ms INTEGER CHECK > 0`、`created_at/updated_at INTEGER`（Unix 毫秒）。`output_media_id TEXT` 可空，引用 `media_objects.id`。索引 `(project_id, created_at, task_id)` |
| TSK 本机任务与收据 | 唯一键 `(kind, project_id, idempotency_key)`，按状态及创建时间恢复。状态和进度只存一份。Agent 终态投递以任务 ID 和终态版本去重 |
| MED 与文件系统 | 注册 local owner `compose_job`，按任务 ID 和 input/output 角色持有运行态引用。原件走 MED，规范化片段走 `media-derived/`。拼接临时文件、字幕和待导入文件放在 Host 私有临时目录的 `compose/<taskId>/<代次>/`，均不备份 |
| Session 与导出 | Session 记录工具调用、摘要、展示元数据及终态通知。另存副本仅在用户选择的位置。数据库和 Session 不保存绝对路径、进程输出或媒体字节 |

入队按媒体 ID 去重持有输入，终态事务释放。导入用 `mediaStore.importFile` 和 `purpose: 'compose_output'`，保留临时文件至结算。TSK 成功事务核对代次和取消标记，调用 CMP 的事务回调写输出 ID 和 MED 引用，同时写终态与通知收据。仅成功任务有输出。导入成功但未提交时，未引用原件由 MED 按保留期处理，禁止直接删除可能共享的字节。清理历史时释放结果引用。用户把成片保存到项目时，由对应可备份实体另建持久引用，按 MED 规则备份原件。

## 5. 事件

以下是 TSK 本地任务扩展拟提供的事件，与已有生成任务的 `GenTask` 载荷分开。全部在事务提交后发送，CMP 不重复广播。

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/task/local-updated` | 入队、开工、阶段切换或完成一段 | kind、项目与任务 ID、状态、statusVersion、progress | 任务中心、ComposeController |
| `hua/task/local-settled` | 成功、失败或取消 | 同上，附发起者、结果媒体 ID 或错误摘要 | B5、TSK jobs 与 B6 通知 |
| `hua/task/local-recovered` | 启动对账完成 | kind、任务 ID、状态、代次、statusVersion | 任务中心、诊断 |

进度按当前阶段报告，转码以片段计，其他阶段以步骤计。Controller 按项目过滤后转发，客户端忽略旧版本，重连用 `list/get` 补齐。事件不携带字幕正文或临时文件位置。进度不进入模型上下文。

## 6. 给模型的工具

| 工具 | kind | sideEffect | 参数 | 返回 | 卡片 |
|---|---|---|---|---|---|
| `compose_final_cut` | job | draft | `edl` | taskId、jobId、状态、预计时长 | 镜头数、输出规格、任务入口 |
| `compose_status` | instant | read | `taskId` | 状态、阶段、计数、时长、结果媒体 ID 或错误摘要 | 单次查询快照 |
| `compose_cancel` | instant | draft | `taskId` | taskId、当前状态 | 取消请求或已有终态 |

工具用 `defineHuaTool` 注册。提交后由 TSK 关联 job，绑定失败返回已创建的 taskId 和恢复提示，禁止重新提交。终态走 TSK 投递收据与 B6 既有 Session 通知途径，模型可用 `media_view` 查看结果。工具不能指定导出路径或覆盖外部文件。

Model Experience：提交仅传一次 EDL，输入开销随镜头和字幕增长。每次结果预计 60–150 tokens，只含摘要，失败给出阶段、从 0 开始的条目索引和可执行的修正建议。卡片回放只读已记录的 `tool/result` 与 `presentationMeta`。不把轮询进度反复追加到对话，保持历史缓存前缀稳定。

## 7. 给人的 UI

剧本工作台主面板的「成片」页显示当前清单和最近任务。空状态引导用户选择已生成的镜头。用户可调整顺序、入出点、转场、原声、配乐和字幕，切换横竖屏。校验中禁用提交，错误定位到具体行。提交后清单快照只读，后续编辑可另建任务。

```text
成片    2 个镜头 · 00:08    横屏 1080p      [校验] [合成]
01  00:00–00:05  原声  → 叠化 1 秒
02  00:00–00:04  静音  → 结束
配乐  1 条       字幕  3 条
最近任务   转码 1/2                         [取消]
上次成功   ▶ 00:08                          [另存为]
```

关闭面板不取消任务。失败保留上次成功预览，提供修改或重试。成功后通过 MED 的 `urlFor` 和支持 Range 的媒体路由播放。另存为仅由人触发，桌面端保存对话框确认目标与覆盖，Host 流式复制到目标同目录临时文件，完成后原子替换。取消或写失败清理副本临时文件，保留原目标和 MED 成片。

## 8. 失败与恢复

`ComposeErrorCode` 采用下表的 `HUA_COMPOSE_` 前缀加后缀。保留失败阶段与条目索引，底层诊断只进脱敏 Host 日志。

| 后缀 | 行为与用户操作 |
|---|---|
| `INVALID_EDL`、`MEDIA_UNAVAILABLE` | 指出清单字段或缺失片段，修正时间或恢复素材后重试 |
| `NOT_FOUND`、`KEY_CONFLICT` | 检查项目与任务，重放原请求或使用新提交键 |
| `UNSUPPORTED`、`NO_SPACE` | 资源包缺失、能力不足或空间不足，提示修复安装或释放空间。运行中磁盘写满也停止本次任务 |
| `TIMEOUT`、`RENDER_FAILED`、`INVALID_OUTPUT` | 各阶段独立超时，停止后续步骤，显示失败步骤。进程退出成功但流缺失或时长偏差超过一帧也拒绝入库 |
| `IMPORT_FAILED`、`PERSISTENCE_FAILED` | 导入失败不发布结果。提交结果不明时先按原键查询，存储恢复前禁止宣告成功或重复入队 |
| `INTERRUPTED`、`EXPORT_FAILED` | 中断后可从原清单重新合成，另存失败可直接重选位置 |

- 排队取消直接结算。运行时 TSK 先持久化取消请求，再中止派生、进程和导入，待资源释放后结算 cancelled。成功提交先完成则保留成功，否则取消优先，迟到结果不能发布。
- Host 重启后 TSK 重建未结任务的输入引用，排队任务继续调度。已请求取消的任务补结取消。其余运行中任务先核对已提交终态，未提交的标记为中断失败，由用户决定重试。清理前确认旧进程已退出，仅删除对应代次的临时文件。未投递的终态按收据补送，不重复编码。
- 若任务已成功但结果原件后来丢失，显示 MED 恢复入口，保留历史成功状态。恢复失败可从仍有效的源素材重做。

## 9. 性能预算

M3 验收目标以本地 SSD、预置 MED 元数据、120 个镜头为基准。按项目读取最近 20 项 p95 ≤ 100 ms，校验通过后入队事务 p95 ≤ 100 ms。编码、探测和文件复制均在事务外。阶段结束后 1 秒内显示进度，不依赖进程实时输出。

默认同时合成 1 条，逐段转码。按清单时长和配方码率估算中间文件、成片及导入副本峰值，计入安全余量，预检与开工时分别检查。并发、阶段时限、总时长、音轨数、字幕字节数、临时空间上限和余量由 Host Config 校验。子进程线程数、输出上限和终止宽限沿用 B1 配置。验收记录各平台 1 分钟 1080p 样片的分段耗时和峰值磁盘占用。

## 10. 测试计划

- 单元：空清单、120/121 段、重复片段、越界裁剪、连续叠化、累计帧取整、静音补齐、混音限幅、字幕换行与指令转义、空间估算。
- 契约：fake 与 provider 共跑权限、同键并发与冲突、状态查询、取消竞态。TSK 验证代次隔离、事务回滚、事件顺序、重连补读和收据去重。
- 集成：固定发行包与本地素材覆盖异构分辨率、不同帧率、无音轨、中文和特殊字符。用 §3 的 8 秒样片验证转场前中后帧、音频时间点、字幕可见区间、输出探测和 MED 引用。注入超时、缺资源、写满、零字节输出、导入失败。
- 重启：排队、编码中、取消已落库、导入后未结算、成功后未投递分别终止 Host，重启两次核对不重复发布、无悬挂引用、无残留子进程。
- 快照与端到端：无密钥 Session 回放覆盖提交、失败、取消、成功通知与工具卡片。离线桌面用同一清单分别从工作台和 Agent 提交，关闭窗口再打开，核对进度、播放、另存取消与覆盖失败后原文件完整。

## 11. 拆分与估时

每项含对应测试，先合入定义、fake 和契约测试，再接 provider。CMP 本体及双入口验收共 11 人日，另列 TSK、B1 和 MED 的 5 人日配套工作。CMP-4a 至 CMP-4c 先用 fake，CMP-5 接真实服务。

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| CMP-1a 与 B7 冻结 EDL v1、服务定义、fake 和契约用例 | 1 | SPEC-CMP 获批、MED 类型 |
| CMP-1b 与 TSK 定义本地任务、事务回调、事件和 fake | 1 | CMP-1a、TSK |
| CMP-1c TSK 本地任务迁移、幂等入队、认领与进度 | 1 | CMP-1b |
| CMP-1d TSK 取消、启动恢复与 jobs 收据适配 | 1 | CMP-1c、B6 通知 |
| CMP-2a B1 核验发行包编码、转场、字幕与字体能力 | 1 | CMP-1a、S4 分发资源 |
| CMP-2b MED 规范化派生配方、缓存与取消 | 1 | CMP-2a、MED 视频派生 |
| CMP-2c 清单校验、帧时间计算与空间预检 | 1 | CMP-1a、CMP-2a |
| CMP-3a 迁移、快照入队、引用及任务查询 | 1 | CMP-1c、CMP-2c |
| CMP-3b 逐段转码、硬切和叠化 | 1 | CMP-2b、CMP-3a |
| CMP-3c 原声裁剪、交叉淡化与多轨混音 | 1 | CMP-3b |
| CMP-3d 字幕烧录、封装与探测 | 1 | CMP-3c |
| CMP-3e 导入与终态事务、取消清理和重启故障注入 | 1 | CMP-1d、CMP-3d |
| CMP-4a 工具、job 关联、结果卡片和 Session 快照 | 1 | CMP-1b、B6 工具注册 |
| CMP-4b Controller、工作台清单编辑与校验 | 1 | CMP-1a、工作台面板 |
| CMP-4c 进度订阅、取消、预览和桌面另存 | 1 | CMP-4b、CMP-1d、MED 播放 |
| CMP-5 双入口离线验收与性能记录 | 1 | CMP-3e、CMP-4a、CMP-4c |

## 12. 未决问题

本规格提请 B0 随 PR 审批 EDL v1 的功能范围与 TSK 本地任务扩展。各平台实际可用的编码器和字幕资源由 CMP-2a 输出能力矩阵。如果目标配置不可用，先报告受影响平台和缺失能力，再决定是否调整发行包或输出规格，禁止自动降级。
