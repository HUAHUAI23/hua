# 模块规格：MED 本地媒体存储与派生

- 负责人：E2-codex（按 B0 Issue #57 调整）
- 评审人：E1-codex-6.2-sol；方向批准：B0-claude
- 状态：评审中
- 里程碑：M1 / M2
- 相关：`hua/docs/engineering/B2-data-media.md` §2–6；`hua/docs/09-data-placement.md` §2.2、§3、§5、§7、§9；ADR-0012；S2；mina `apps/api/src/modules/media`、`docs/design/storage-space-management/README.md`、`docs/design/canvas-local-media-upload.md`、`docs/design/agent-plaza/37-continuation-tail-frame-and-ux.md`；Issue #62

## 1. 职责与依赖

MED 管理本地媒体原件的导入、去重、元数据、引用、读取、派生和 HTTP 表示。媒体字节由 `$HUA_HOME/media/` 与 `$HUA_HOME/media-derived/` 保存，结构化记录由 `@hua/db` 管理。B4、B7、B3 和 B6 通过媒体服务传递稳定媒体 ID，不直接操作文件或 SQLite。

MED 不管理项目与画布关系、生成任务状态、厂商请求、Agent 工具策略、媒体查看器 UI、成片合成、云端 AI 网关或云空间服务端。生成结果的临时 URL 由 TSK 下载并调用 `mediaStore` 导入；云空间上传与恢复由 M6 客户端完成。

M1 提供媒体对象、引用、图片/视频缩略图、基本元数据和同源媒体路由。M2 增加视频探测、海报/尾帧/抽帧、可取消的断点续传、回收站与 GC、基于 `mediaStore` 的图片附件 provider。媒体内容进入模型请求时仍通过 Harness 的 `ctx.attachments` 接口，tool-result image block 的 Session 持久化由 B6 定义；MED provider 不改变 Harness 核心层。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/media-store` | 媒体记录、原子导入、去重、引用与读取服务 | `mediaStore` |
| `@hua/media-derive` | 缩略图、探测与有限的视频派生任务 | `mediaDerive` |
| `@hua/media-route` | Host 同源 GET、HEAD 与 Range 路由 | — |
| `@hua/attachments-media` | 将 Harness 图片附件读写委托给 mediaStore，M2 | 注册到 `ctx.attachments` |

依赖 `@hua/db`、`@hua/ids`、`@hua/contracts`、B1 `ctx.ffmpeg`、Harness 图片附件接口与 `@deepseek-ai/dsh-host-webserver`。M1 图片缩略图使用已随 Harness 提供的图片处理依赖；M2 视频处理使用固定分发的 ffmpeg/ffprobe，不回退到系统 `PATH`。

## 3. 服务接口

```ts
interface MediaStore {
  importFile(path: string, options: { purpose: MediaPurpose; owner?: MediaOwnerRef; move?: boolean; signal?: AbortSignal; onCommit?: (object: MediaObject, session: SqliteSession) => void }): Promise<MediaObject>
  importStream(stream: ReadableStream<Uint8Array>, options: { purpose: MediaPurpose; owner?: MediaOwnerRef; mimeHint?: string; signal?: AbortSignal; onCommit?: (object: MediaObject, session: SqliteSession) => void }): Promise<MediaObject>
  importUrl(url: string, options: { purpose: MediaPurpose; owner?: MediaOwnerRef; headers?: Readonly<Record<string, string>>; signal?: AbortSignal; onCommit?: (object: MediaObject, session: SqliteSession) => void; maxRedirects?: number; expected?: { sha256?: string; bytes?: number; mime?: string } }): Promise<MediaObject>
  get(id: MediaObjectId): MediaObject | undefined
  open(id: MediaObjectId, range?: ByteRange, signal?: AbortSignal): Promise<OpenedMedia>
  ref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): void
  unref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): void
  restore(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): MediaObject
  urlFor(id: MediaObjectId, variant?: MediaVariant): string
  registerOwnerKind(kind: string, persistence: 'backup' | 'local'): () => void
  registerOwnerScope(kind: string, resolve: MediaOwnerScope, details?: MediaOwnerDetails): () => void
  projectAccess(projectId: ProjectId, mediaId: MediaObjectId): boolean
}

interface Config {
  maxImportBytes: number
  remoteFetchMaxBytes: number
  remoteFetchTimeoutMs: number
  maxRedirects: number
  deriveConcurrency: number
  deriveTimeoutMs: number
  tempFileRetentionMs: number
  gcBatchSize: number
}

interface MediaStoreHost extends MediaStore {
  pathFor(id: MediaObjectId): string
}

interface MediaDerive {
  derive(id: MediaObjectId, request: DeriveRequest, signal?: AbortSignal): Promise<MediaDerivative>
  get(id: DerivationId): MediaDerivative | undefined
}
```

`MediaObjectId` 是 UUIDv7 记录 ID。`sha256` 是不可变的字节身份。`get` 只返回元数据。`open` 为 Host 消费者与媒体路由提供有界可读流。只有需要启动 ffmpeg 等进程的 Host 代码可以调用 `MediaStoreHost.pathFor`，该方法不在通用服务定义或 Remote 注册中暴露。模块用 `registerOwnerKind` 声明引用所有者的持久性并取得 disposer；未注册的 owner kind 失败，不静默按本地或云空间处理。

媒体对象按内容在账号内去重，同一对象可被多个项目引用，MED 不保存项目字段。媒体属于项目 P，当且仅当存在一条有效的 `media_refs` 或 `media_runtime_refs` 引用，其 owner 解析到 P。owner 到项目的解析由拥有该 owner kind 的领域通过 `registerOwnerScope` 注册，MED 的 `projectAccess` 只汇总；不属于任何项目的 owner（如对话附件）解析为 `undefined`。任一有效引用的 owner kind 没有解析器时，`projectAccess` 抛出 `HUA_MEDIA_OWNER_SCOPE_MISSING`。需要按项目读取素材的消费者（如 CMP 预检）先调用 `projectAccess`，再用 `get` 读取元数据与可用性。写入活跃引用会授予对应项目访问权。除导入等明确授权的操作外，写入方应在创建引用前校验项目访问权，不能仅凭媒体 ID 授权。

资产库可通过可选的 `details(ownerId, mediaId)` 读取引用所属的画布及文件名。该信息只用于列表筛选和展示，项目访问权仍由 `resolve(ownerId, role)` 决定。

当前解析器：`canvas_node`（canvas-yjs，从 `<canvasId>:<nodeId>` 取画布所属项目）、`task`（gen-tasks，经任务来源画布）、`compose_job`（compose，`compose_jobs.project_id`）、`story_asset_image` 与 `story_asset_voice`（story-assets）、`reference_video`（reference-video-local），三者按 `project` 作用域或画布所属项目解析；`chat_attachment`（attachments-media）恒为 `undefined`。

`importFile` 默认复制文件。`move: true` 时，只能在媒体文件与数据库记录均提交后删除源文件；遇到已存在的相同对象时，也在确认复用记录和引用提交成功后删除源文件。失败时保留调用方源文件。`importStream` 消费单个流并施加背压。`importUrl` 遵守 §5 的约束，且只有在正文校验和提交后才返回。每种导入方法都接收用途与可选的媒体引用。`onCommit` 在写入 ready 记录的同一事务中执行，供调用方同时保存自己的状态，抛错时媒体记录一并回滚，导入失败。相同字节再次导入时复用现有 ready 对象，并至多添加一条相同的引用。`media_objects.purpose` 与 `source_kind` 记录首次提交的来源分类，后续用途与所有者由 `media_refs.role` 表达，内容寻址对象不会因复用改写来源分类。

同一 `(media_id, owner_kind, owner_id, role)` 元组的 `ref` 与 `unref` 具备幂等性。再次添加软删除过的相同引用时恢复原记录并递增 `rev`。领域服务将当前 `SqliteSession` 传给 `ref` 与 `unref`，使领域实体与引用在同一事务提交；省略 session 时，媒体服务创建短事务。`restore` 在同一事务内恢复被回收对象并添加引用。只有 `deleted_at IS NULL` 的引用才计入使用中数量。存在使用中引用的媒体对象不能移入回收站或永久清理。

## 4. 数据与文件布局

原件存放在 `$HUA_HOME/media/<sha256-前2位>/<sha256-接下2位>/<sha256>.<规范扩展名>`。临时导入文件使用 `$HUA_HOME/tmp/media-imports/` 下的唯一文件名。派生文件存放在 `$HUA_HOME/media-derived/<source-sha256>/<kind>-<params-hash>.<extension>`，可删除后重新生成。

| 表 | 主要字段 | 云空间 |
|---|---|---|
| `media_objects` | `id`、`sha256`、`mime`、`bytes`、可空的 `width`、`height`、`duration_ms`、`has_audio`、`purpose`、`source_kind`、可空的 `source_ref`、`status`、`created_at`、`updated_at`、`deleted_at`、`rev`、`origin_device_id` | 云空间只备份被可备份引用使用的对象元数据。恢复时按 sha256 取回字节。 |
| `media_refs` | UUIDv7 `id`、`media_id`、`owner_kind`、`owner_id`、`role`、`created_at`、`updated_at`、`deleted_at`、`rev`、`origin_device_id` | 随可备份的所属实体备份。本机运行态实体的引用不上传。 |
| `media_runtime_refs` | UUIDv7 `id`、`media_id`、`owner_kind`、`owner_id`、`role`、`created_at`、`updated_at` | 本机任务、临时运行等引用；不备份，不产生 cloud outbox。 |
| `media_local_state` | `media_id`、`availability`、`last_verified_at`、`unreferenced_since`、`created_at`、`updated_at` | 每台设备的可用性与 GC 时间；不备份。 |
| `media_derivations` | UUIDv7 `id`、`media_id`、`kind`、`params_hash`、`generator_version`、`output_sha256`、`status`、`error_code`、`created_at`、`updated_at` | 仅作本地缓存索引，恢复后重新生成。派生文件路径由派生键计算，不写入数据库。 |

所有表由 `@hua/media-store` 的模块迁移创建。`media_objects.id`、`media_refs.id`、`media_runtime_refs.id` 和 `media_derivations.id` 均为 UUIDv7 TEXT 主键。`media_objects.sha256` 唯一且为 64 位小写十六进制，`bytes` 为非负整数；唯一索引排除 `purged` 墓碑，使重新导入已清理的字节时可以创建新 ID。`media_refs` 对 `(media_id, owner_kind, owner_id, role)` 建唯一约束并外键关联 `media_objects.id`，对有效引用和所有者分别建索引。`media_runtime_refs` 采用相同的引用唯一键，但不注册为备份表。`media_local_state` 以 `media_id` 为主键并引用 `media_objects.id`。`media_derivations` 对 `(media_id, kind, params_hash, generator_version)` 建唯一约束，`output_sha256` 只用于本机缓存校验。Config 校验正整数、合理超时和批次数，运行时值可由 Host 设置，不在消费者中另设默认值。精确列类型、检查约束与索引在 MED-1 迁移中按这些规则冻结并同步到 09。

`@hua/media-store` 将 `media_objects` 和 `media_refs` 注册为云空间备份表，通过 `huaDb.writeSyncable` 写入。所有 `media_refs` 行都属于已注册为 `backup` 的 owner kind；本机运行态 owner 使用 `media_runtime_refs`。云空间客户端只上传至少有一条有效 `media_refs` 的对象，并按 ADR-0012 处理墓碑。`status` 的生命周期值为 `ready`、`trashed`、`purging` 和 `purged`。`media_local_state.availability` 取值为 `available`、`missing`、`corrupt` 或 `quarantined`，`unreferenced_since` 记录最后一条引用移除时间；这些字段不进入云空间同步。物理清理前保留删除墓碑与 outbox 记录。回收站中的原件字节不上传，结构化墓碑遵循 ADR-0012。`media_runtime_refs`、`media_local_state` 和 `media_derivations` 不是备份表。派生文件与未完成的临时文件不进入云空间备份。媒体字节不进入 SQLite，业务表不保存 Host 路径。

数据库记录 ID 与内容身份分开。SHA-256 相同的两次导入解析为一条 ready 媒体记录和一个规范原件。MIME 根据文件字节检测并保存，不信任文件名或 HTTP header。相同 hash 的文件经检测却产生冲突 MIME 时，返回完整性错误供诊断，不静默替换记录。

## 5. 导入与一致性规则

1. 解析输入源，并在 Hua 数据目录内以排他创建方式建立随机临时文件。流式写入时计算 SHA-256 并执行 Config 最大字节数限制。取消、超时、流失败或磁盘空间耗尽时删除临时文件。
2. 检测文件签名与支持的媒体类型。可行时只从 header 读取尺寸与时长，不解码整个原件。不支持的媒体在写入数据库记录前返回稳定错误。
3. 计算完整 hash 后，在进程内按 SHA-256 合并相同导入。数据库部分唯一索引是跨进程仲裁点。若已有同 hash 的 ready 对象，验证规范文件后复用该记录；若对象处于 `trashed` 且字节仍在，则在本次引用提交时恢复；若处于 `purging`，返回冲突错误；若只有 `purged` 墓碑，则允许创建新的媒体 ID。每个分支都在事务成功后移除临时文件。
4. 对新对象使用不会覆盖已存在目标文件的原子发布操作写入内容寻址路径。若另一个进程已发布目标文件，先校验目标文件的大小和 SHA-256，再进入写事务；唯一键冲突时读取并复用已提交的媒体行。原子发布与 SQLite 唯一约束保证不会把不完整字节标记为 ready。
5. 在短 SQLite 事务中通过 `huaDb.writeSyncable` 插入 `media_objects` 与可备份 `media_refs`，本机运行态引用写入 `media_runtime_refs`。只有目标文件存在且大小和 hash 已校验后，记录才可标记为 `ready`。无引用的对象在 `media_local_state` 记录 `unreferenced_since`。
6. 若进程在文件发布后、数据库提交前退出，启动核对会识别没有记录的内容寻址文件，将其隔离并按临时文件保留期清理。核对不会在缺少原始用途和来源信息时自动创建数据库记录。数据库记录存在但原件缺失时，在 `media_local_state` 中记录不可用状态并报告 `HUA_MEDIA_FILE_MISSING`，不能作为 ready 对象返回。

文件系统和 SQLite 不能原子提交。临时文件、内容寻址名称和启动核对使中断状态可检测。导入不会暴露部分写入的目标文件或指向未校验字节的 ready 记录。`move: true` 只在引用和记录提交成功后删除调用方源文件。`hua/media/imported` 事件是提交后的通知，不是持久任务队列；缩略图和其他派生任务以 `media_derivations` 状态和启动核对恢复，消费方也可按稳定 ID 幂等重试。

远程 URL 导入供厂商输出及明确授权的 Host 流程使用。调用方可用 `maxRedirects: 0` 禁止重定向，用 `expected` 声明应得的 SHA-256、大小和 MIME，不符时不发布原件并返回 `HUA_MEDIA_REMOTE_FETCH_FAILED`。远端以 401、403、404 或 410 拒绝地址时，该错误的 `reason` 为 `LINK_REJECTED`，调用方应换新地址再试。只接受不含内嵌凭据的 HTTP 或 HTTPS URL；解析 DNS 后拒绝回环、链路本地、私有、IPv4-mapped 非公网地址及其他非全球单播地址。请求绑定到本次校验通过的地址，同时 TLS 仍以原 hostname 验证证书。HTTP 客户端逐个处理重定向，每次重新解析、校验并固定目标地址，超过 `maxRedirects` 后拒绝。调用方可传入一次性下载 header，header 只用于当前 Host 请求，不写入媒体记录、迁移、日志或错误消息。重定向到其他 origin 时移除 `authorization`、`cookie`、`proxy-authorization`，禁止把上游凭据转给新 origin。调用方只从系统钥匙串读取凭据，不经 Renderer、URL 或持久化配置传递。操作遵守 Config 中的 `remoteFetchMaxBytes` 与 `remoteFetchTimeoutMs`，响应 `AbortSignal`，拒绝其他 scheme。HTTP Content-Type 只是提示，必须与检测出的媒体类型一致。可续传 Range 下载属于 M2，临时传输记录保存校验器与字节偏移。导入提交前仍须校验完整 SHA-256。`source_ref` 只保存允许恢复来源关系的稳定 ID，不保存原始 URL、请求 header、路径或凭据。

## 6. 派生文件与 HTTP 路由

| 派生项 | 阶段 | 规则 |
|---|---|---|
| `thumb` | M1 | 最长边不超过 512 px，使用 WebP、确定的参数和缓存键；视频由 `poster` 缩小得到 |
| `probe` | M1/M2 | 读取支持的图片/视频元数据；只有文件头无法提供所需数据时才调用 ffprobe |
| `poster` | M2 | 选择视频前 60 秒内首个可用的非黑帧，都很暗时取其中最亮的一帧 |
| `tail_frame` | M2 | 依据 mina 设计稿 37，在最后一秒内选帧并跳过全黑和全白帧 |
| `frames` | M2 | 只抽取指定时间点或有限数量的采样帧，不为模型输入扫描无界视频 |
| `transcode` | M3 | 生成成片合成服务定义的中间格式 |

派生键为 `(source sha256, kind, params hash, generator version)`。`media_derivations.status` 为 `pending`、`running`、`ready` 或 `failed`，相同键最多有一条记录；并发请求共享一次进行中的派生任务。失败或取消的派生不会发布部分文件，并可重试。应用启动时将中断遗留的 `running` 记录恢复为 `pending`，校验 `ready` 文件的 SHA-256；缺失或校验失败的文件会重新派生。Config 管理并发数与单项截止时间。生成文件先写入临时路径，只有子进程成功且输出元数据通过校验后才原子发布。M1 图片缩略图使用 `sharp@0.35.5`，由 `@hua/media-derive` 显式声明固定依赖，不依赖根目录提升。

`@hua/media-route` 通过 `WebResourceRoute` 在 `/hua/media/:id` 下注册 `GET` 与 `HEAD`，不会直接访问文件。Host webserver 执行常规来源校验。Desktop 的 `dsh-app://app/hua/media/...` 请求依赖 S2 定义的协议转发与 Host Cookie 注入。凭据不出现在 URL 路径或查询参数中。

原件使用由 SHA-256 派生的强 ETag。派生资源 ETag 包含来源 hash、派生类型和生成器版本。带版本号的派生 URL 使用 S2 定义的 `v` 与 `rev` 查询字段，并可使用 `private, max-age=31536000, immutable`。不带派生版本的 URL 必须要求重新验证缓存。`v` 取 `thumb`、`poster` 或 `tail_frame`。派生失败返回 500，FFmpeg 不可用返回 503，正文只含稳定错误码且不缓存；两种情况都不影响原件。Desktop 转发必须保留未压缩响应的 `Content-Length`：Chromium 对自定义协议不读取 `Content-Range` 中的总长度，缺少时视频不能拖动。`If-None-Match`、`If-Range`、单字节范围、206、304、405、416、`Content-Range`、`Content-Length` 和 HEAD 行为遵循 [S2](../spikes/S2-media-http.md)。不支持多段 Range。HTTP 客户端断开时取消读取。

## 7. 引用、回收站与垃圾回收

`media_refs` 与 `media_runtime_refs` 是媒体对象当前所有权的依据。owner kind 注册时固定为 `backup` 或 `local`，运行期间不允许更改。可备份实体变更时，同一事务内通过 `writeSyncable` 增加或移除 `media_refs`；本机实体通过普通事务写 `media_runtime_refs`，不创建 outbox。长期任务在任务持久化提交时同时建立运行态引用；终态清理或取消时释放。应用启动恢复任务后，按任务的已持久化媒体 ID 重建运行态引用。引用关系不从目录扫描或 UI 状态推断。

最后一条 `media_refs` 或 `media_runtime_refs` 移除 7 天后，对象才符合移入回收站的条件。处于可恢复状态的任务必须仍持有运行态引用。回收站保留元数据与字节 30 天并支持恢复。移入回收站时将生命周期状态改为 `trashed` 并写入同步墓碑；已上传的云空间副本也收到该对象不再可恢复的变更。`restore` 在仍保留原件字节的回收期内，以同一写事务清除对象墓碑并增加引用。30 天保留期结束且云空间收到删除墓碑确认后，写事务将对象改为 `purging` 并再次确认没有有效引用；此状态下新增引用失败。事务提交后删除原件，再将对象记录改为 `purged`。进程在任何一步退出后，启动核对按状态继续操作。重启核对会报告缺少数据库行的孤立文件，并保留可能仍属于导入中任务的新文件。`purged` 墓碑不占用 SHA-256 唯一键，允许稍后重新导入相同字节并分配新媒体 ID。

GC 在应用空闲时分批执行，每批有上限。空间统计按原件、派生文件、临时文件、备份和回收站分类。删除派生文件不改变来源对象的云空间状态。MED 后续向 B5 暴露状态和清理操作，本规格不定义存储管理 UI。

## 8. 事件与稳定错误

| 事件 | 时机 | 载荷 |
|---|---|---|
| `hua/media/imported` | 校验后的记录与文件提交后 | 媒体 ID、SHA-256、MIME、字节数、用途 |
| `hua/media/availability-changed` | 核对发现或修复缺失字节后 | 媒体 ID、可用状态 |
| `hua/media/derived` | 派生文件成功或失败后 | 来源媒体 ID、派生 ID、类型、状态、错误码 |
| `hua/media/trashed` | 无引用对象进入回收站后 | 媒体 ID、删除时间 |
| `hua/media/restored` | 回收站对象恢复后 | 媒体 ID |
| `hua/media/purged` | 满足保留期和同步条件并删除字节后 | 媒体 ID、SHA-256 |

事件在所属事务提交后发出，作为消费者的状态通知，不保证持久投递。消费者需按持久化 ID 幂等读取，并在启动时核对待处理媒体与派生状态。载荷只含 ID 与元数据，不包含本地路径、字节、含凭据 URL 或 HTTP header。

| 错误码 | 含义 |
|---|---|
| `HUA_MEDIA_NOT_FOUND` | 找不到指定 ID 的媒体记录 |
| `HUA_MEDIA_UNAVAILABLE` | 记录存在，但字节缺失、损坏或仍在隔离区 |
| `HUA_MEDIA_FILE_MISSING` | 核对发现 ready 记录对应的原件不存在 |
| `HUA_MEDIA_UNSUPPORTED_TYPE` | 检测到的媒体类型不受支持 |
| `HUA_MEDIA_TOO_LARGE` | 输入超过 Config 限制 |
| `HUA_MEDIA_IMPORT_FAILED` | 输入读取、临时写入、校验或原子发布失败 |
| `HUA_MEDIA_REFERENCE_CONFLICT` | 媒体引用与已回收或已清理对象冲突，或重复注册同一 owner kind 的解析器 |
| `HUA_MEDIA_OWNER_SCOPE_MISSING` | 有效引用的 owner kind 缺少项目解析器 |
| `HUA_MEDIA_IN_USE` | 移入回收站或清理时仍存在有效媒体引用 |
| `HUA_MEDIA_REMOTE_URL_BLOCKED` | URL scheme、DNS 地址或重定向不允许 |
| `HUA_MEDIA_REMOTE_FETCH_FAILED` | 下载失败、超时、取消或违反传输限制 |
| `HUA_MEDIA_DERIVE_FAILED` | 派生进程或输出校验失败 |

错误消息可以包含安全的媒体 ID 与修复建议，但不包含本地路径、带密钥的 URL 或厂商原始响应。脱敏后的原因保留在结构化日志中。

## 9. 消费方与附件生命周期

`@hua/generation` 读取媒体元数据，并通过仅供 Host 使用的方法取得有界源数据。`@hua/gen-tasks` 以 `purpose = generation_output` 导入厂商输出，下载并校验完成后添加媒体引用并结算任务。`@hua/canvas` 与内容模块只保存媒体 ID。`@hua/media-route` 通过 Host 授权接缝提供原件和派生文件。

M2 中，`@hua/attachments-media` 实现 Harness `AttachmentStore`，将内容寻址的图片附件 ID 映射到媒体对象。所属 Session 的工具结果追加前，先校验并持久化规范化图片字节。Harness `ImageAttachmentRef` 仍是模型可见引用，`media_objects` 仍是字节的唯一所有者。删除 Session 不会删除共享媒体。Session 感知的引用释放与 GC 需要明确的生命周期事件，因此释放信号确定前 provider 不删除由 Session 引用的字节。

TOOL-GEN M1 的 `media_view` 集成要求已经挂载 `ctx.attachments` provider，以便在 `tool/result` 前持久化图片结果；这不要求该 provider 已使用 `mediaStore`。M2 的 media-backed provider 装配必须确保冷恢复 Session 后仍能使用相同附件引用和媒体字节，不再调用 `mediaStore` 或 `mediaDerive`。跨服务附件引用的注册与释放信号仍待 B0 和 E1 评审。

## 10. 性能与完成条件

- 流式导入使用有界内存并施加背压，导入 100 MB 视频时不在内存中缓冲整个对象。
- 相同字节的重复导入只保存一个原件文件和一条 `media_objects` 记录。
- 在原子发布前、发布时或发布后终止进程，都不能暴露部分字节。已提交的 ready 记录缺失文件时必须由核对事件发现。
- 媒体引用保留期间，即使并发更新引用，也不能移入回收站或永久清理。
- 读取 500 MB 原件的字节范围时不读取整个文件；本地磁盘路由目标低于 300 ms，磁盘设备与调度波动另行记录。
- 重复请求同一缩略图时复用已完成的派生文件。失败或取消的派生不会留下可见的部分输出。
- 路由测试覆盖 S2 的范围请求、缓存验证、HEAD 一致性、授权、客户端断开、媒体缺失和无效派生版本。

## 11. 测试计划与实施拆分

| 工作项 | 测试与依赖 |
|---|---|
| MED-1 导入与元数据 | 文件、流、MIME 不匹配、大小限制、重复 SHA-256、并发导入、原子发布、取消、磁盘空间耗尽和重启核对；依赖 F7b 与 `@hua/test-support` |
| MED-1 引用 | 引用增删幂等、加入事务、所有权竞争、回收资格和 cloud outbox 字段；依赖 F7b 与 ADR-0012 |
| MED-1 图片缩略图 | 确定性缓存键、元数据、并发合并、取消和原子发布；依赖 sharp 包 |
| MED-2 媒体路由 | S2 Request/Response 测试与真实 Host 授权、Range 流取消和 Desktop 协议转发；依赖 F6、F7d 与 S2 |
| MED-2 视频派生 | ffprobe 元数据、海报/尾帧 fixture、请求帧数限制、超时、取消和并发上限；依赖 B1 ffmpeg 包与视频 fixture |
| MED-2 附件/GC | media-backed Harness `AttachmentStore`、内容身份、Session 冷恢复、共享引用保留、回收站恢复与清理策略；需 B6 确认引用的注册/释放方式 |

## 12. 未决接口

- `@hua/attachments-media` 实现前由 B0 与 E1 确认媒体后端附件身份与引用释放信号。M1 `media_view` 需要已装配的 `ctx.attachments` provider；未来 provider 装配必须保留冷恢复能力。
- 当前模型不支持图片或视频模态时，由 B3 的 ModelSpec/GEN 错误码报告 `HUA_MEDIA_MODALITY_UNSUPPORTED`；媒体存储服务只报告文件与派生操作失败。
- B3 与 B2 确认支持的厂商输出类型需要完整字节、本地文件路径还是流式导入，并确认 M1 同步图片响应是否都使用同一临时文件路径。
- 各消费方在注册 `media_refs` 前冻结 `source_ref` 保留规则与 owner kind 列表。
- M2 存储配额、清理批次上限与远程下载默认值在实现前成为经过校验的 Config 字段。本规格定义其责任，不冻结部署数值。
