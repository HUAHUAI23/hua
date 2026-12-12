# B2 · 本地数据与媒体底座

## 1. 定位与能力要求

**定位**：Hua 所有本地数据的底座，负责关系数据、项目实体、媒体文件，以及基于 ffmpeg 的媒体处理。其他块不直接接触文件系统和 SQLite 连接，只通过 B2 的服务访问。

**能力要求**：SQLite（事务、WAL、迁移、性能）、文件系统（原子写、大文件、跨平台路径）、音视频基础（ffmpeg / ffprobe、编码、抽帧）、HTTP（Range、缓存）。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| `ctx.huaDb`：连接、事务、按模块注册迁移、备份 | 各模块自己的表结构（由各模块定义，B2 只提供机制） |
| `ctx.projects`：项目实体、画布归属、资产作用域规则 | 画布内容（B4） |
| `ctx.mediaStore`：内容寻址存储、导入、引用计数、回收站、GC | |
| `ctx.mediaDerive`：缩略图、封面、尾帧、抽帧、转码、元数据探测 | |
| 媒体 HTTP 路由 | |
| 附件：基于 mediaStore 的 harness `attachment` provider，支持视频、音频和文档 | 附件如何转换为模型输入（与 B6 共同设计，B2 负责实现） |
| `ctx.compose`：成片合成引擎（按剪辑清单执行） | 剪辑清单如何生成（B7 的成片规划） |
| 存储空间管理：统计、清理建议 | 存储空间的界面（B5） |
| 项目导入导出（`.hua` 包）、整体数据打包与还原 | |
| 可备份表的约定与 `cloud_outbox` 自动写入（M1 起）；云空间客户端备份与恢复引擎（M6） | 云空间服务端（B8） |
| 本地数据安全：每日自动备份、启动完整性检查、从备份恢复 | |

## 3. 交付的包

| 包 | ctx 键 | 里程碑 |
|---|---|---|
| `@hua/db` | `huaDb` | M0 |
| `@hua/projects` | `projects` | M1 |
| `@hua/media-store` | `mediaStore` | M1 |
| `@hua/media-derive` | `mediaDerive` | M1（缩略图）/ M2（尾帧、抽帧） |
| `@hua/media-route` | —（Host HTTP 路由） | M1 |
| `@hua/attachments-media` | 注册到 `ctx.attachments` | M2 |
| `@hua/compose` | `compose` | M3 |
| `@hua/package-io` | `packageIo` | M3 |

## 4. 架构

```text
                    ┌──────────────── ctx.huaDb（node:sqlite，WAL，单写连接 + 读连接）────────────────┐
                    │   迁移注册表：(module, version) → up()                                             │
                    └───────────────────────────────────────────────────────────────────────────────────┘
导入（文件 / 流 / URL）
   │ 写入临时文件，边写边计算 sha256
   ▼
 去重检查 ── 已存在 ──▶ 返回已有对象（新增一条引用）
   │ 不存在
   ▼
 原子 rename 到 media/ab/cd/<sha256>.<ext> ──▶ ffprobe 探测 ──▶ media_objects 行 ──▶ 派生队列（缩略图）
                                                                                    │
                                                         media-derived/<sha256>/<kind>-<paramsHash>.<ext>
媒体 HTTP：GET /hua/media/:id[?v=thumb|poster]  → Range / ETag(sha256) / Cache-Control: immutable
```

## 5. 关键设计

### 5.1 数据库

- **驱动**：`node:sqlite`（harness 的 `storage-sqlite` 已在用，不需要原生模块）；查询层为 Kysely，只用于编译 SQL（`DummyDriver` + SQLite 编译器），执行与事务由 `@hua/db` 同步完成，模块代码不接触 Promise 执行接口（[S3](../spikes/S3-sqlite.md)）。
- **连接**：一个写连接（所有写操作串行，`BEGIN IMMEDIATE`），一个或多个只读连接；开启 WAL，`synchronous = NORMAL`，`foreign_keys = ON`。
- **迁移**：每个模块注册 `(module, version, up)`，按模块和版本单调执行；记录在 `_migrations` 表中；只能前进，不支持回退。迁移前与每天一次自动 `VACUUM INTO` 备份到 `backups/`（保留最近 7 份）；启动时 `PRAGMA quick_check`，失败时引导用户从备份恢复。没有订阅云空间的用户，本地备份是唯一的保护（[09 §7](../09-data-placement.md)）。
- **可备份表的约定**（M1 起强制，ADR-0012）：`deleted_at` 墓碑、`rev`、`origin_device_id`；业务代码通过 `db.writeSyncable(table, row)` 写入，辅助函数在同一事务内自动写 `cloud_outbox(entity_type, entity_id, rev, op, created_at)`。CI 检查：登记为可备份的表不允许绕过辅助函数直接 `INSERT/UPDATE/DELETE`。
- **约定**：主键使用 UUIDv7（TEXT）；时间统一为 UTC Unix 毫秒整数（SQLite INTEGER，TypeScript `number`，Remote 与 JSON 同一单位；S3 决定）；业务表都有 `created_at`、`updated_at`，需要软删除的表加 `deleted_at`。
- **长操作不占事务**：网络请求和 ffmpeg 处理都在事务之外进行，结束后再用短事务写入结果。

### 5.2 项目实体与资产作用域

沿用 mina 的规则：

- `projects`：项目；`project_canvases`：画布归属（一个画布最多属于一个项目）。
- **资产作用域**：画布在项目内时，使用项目的资产作用域；独立画布使用画布自己的作用域。画布加入或离开项目时，资产随之迁移（由 B7 的资产服务监听 `hua/project/canvas-moved` 事件完成迁移）。
- `projects.listed`：项目是否在首页列出（Agent 创建的临时工作区可以不列出）。

### 5.3 媒体库

```text
media_objects(id, sha256 UNIQUE, mime, bytes, width, height, duration_ms, has_audio,
              purpose, source_kind, source_ref, status, created_at, deleted_at)
media_refs(media_id, owner_kind, owner_id, role, created_at, PRIMARY KEY(media_id, owner_kind, owner_id, role))
media_derivations(media_id, kind, params_hash, output_media_id | path, status, error)
```

- **身份**：sha256 决定文件身份；同一个文件导入多次，只会有一个 `media_objects` 行。
- **purpose**：`upload`、`generation_output`、`derived`、`chat_attachment`、`compose_output`。
- **引用计数**：业务实体（画布节点版本、资产图片、文档、附件）通过 `ref` 和 `unref` 声明自己使用了哪些媒体；**不允许业务表直接保存文件路径**。
- **GC**：引用为 0 且超过 7 天 → 移入回收站；在回收站中超过 30 天 → 彻底删除。可以从回收站恢复。GC 在空闲时运行，每次处理有上限。
- **URL 下载**（生成结果）：支持超时、取消，以及按 Range 断点续传（视频可能有几百 MB）。下载完成并且 sha256 计算完毕之后，才算导入成功。

### 5.4 媒体派生

| kind | 输入 | 说明 |
|---|---|---|
| `thumb` | 图片、视频 | 最长边 512px，webp |
| `poster` | 视频 | 首个非黑帧 |
| `tail_frame` | 视频 | **在最后 1 秒内选帧，跳过全黑和全白的帧**（mina 设计稿 37 的规则）；输出原始分辨率的 png |
| `frames` | 视频 | 按时间点或固定间隔抽帧，供模型「看视频」 |
| `transcode` | 视频 | 统一为成片合成可用的中间格式 |
| `probe` | 全部 | 时长、分辨率、帧率、是否有音轨 |

- 派生结果按 `(sha256, kind, paramsHash)` 缓存，相同的请求只做一次。
- 派生队列的并发数可配置（默认为 CPU 核数的一半），ffmpeg 进程降低优先级，并设置超时。

### 5.5 媒体 HTTP 路由

- 注册在 Desktop Host 的 webserver 上，复用 Desktop 的认证（S2 验证具体做法）。
- 原件按 id 访问；`ETag` 使用 sha256；因为内容寻址，可以设置 `Cache-Control: immutable`。
- 支持 Range 请求（视频拖动播放），支持 `HEAD`。

### 5.6 附件（M2）

- harness 的 `attachment` 只支持光栅图片。B2 实现一个以 mediaStore 为后端的 attachment provider，让对话附件与画布、资产使用**同一个媒体身份**。
- 附件转换为模型输入的规则（与 B6 共同确定）：图片直接作为图片输入；视频转换为若干帧 + 时长说明；音频按模型能力转换（无能力时只传元数据）；文档提取文本。

### 5.7 成片合成引擎（M3）

- 输入：剪辑清单（EDL），由 B7 的成片规划生成。内容包括片段（媒体 id、入点、出点）、转场、音轨、字幕、输出参数。
- 执行：逐段转码为中间格式 → 拼接 → 混音 → 封装。**每一步都有时限**，失败时记录是哪一步失败、原因是什么（mina 设计稿 18）；开始前检查磁盘空间。
- 作为 `ctx.jobs` 任务运行，可以取消；输出以 `purpose = compose_output` 导入 mediaStore。

### 5.8 导入导出（M3）

- `.hua` 包 = zip（`manifest.json` + 相关表的 JSON 导出 + 画布 Y.Doc 快照 + 被引用的媒体原件）。导入时重新生成 id 并修正引用，避免与已有数据冲突。

## 6. 对外接口

```ts
interface HuaDb {
  transaction<T>(fn: (tx: Tx) => T): T
  read<T>(fn: (db: ReadDb) => T): T
  registerMigrations(module: string, migrations: readonly Migration[]): Disposable
}

interface MediaStore {
  importFile(path: string, opts: { purpose: MediaPurpose; move?: boolean }): Promise<MediaObject>
  importStream(stream: ReadableStream<Uint8Array>, meta: { mime: string; purpose: MediaPurpose }): Promise<MediaObject>
  importUrl(url: string, opts: { purpose: MediaPurpose; headers?: Record<string, string> }, signal: AbortSignal): Promise<MediaObject>
  get(id: MediaObjectId): MediaObject | undefined
  ref(id: MediaObjectId, owner: MediaOwnerRef): void
  unref(id: MediaObjectId, owner: MediaOwnerRef): void
  urlFor(id: MediaObjectId, variant?: 'thumb' | 'poster'): string
  pathFor(id: MediaObjectId): string          // 只供 Host 内部使用（例如 ffmpeg、上传给厂商）
}

interface MediaDerive {
  derive(id: MediaObjectId, req: DeriveRequest, signal?: AbortSignal): Promise<MediaObject>
}

interface Projects {
  create(input): Project; list(filter): Project[]
  attachCanvas(projectId, canvasId): void; detachCanvas(canvasId): void
  assetScopeOf(canvasId: CanvasId): AssetScope   // { kind: 'project', id } | { kind: 'canvas', id }
}
```

| 依赖 | 来自 |
|---|---|
| `ctx.ffmpeg` | B1 |
| `ids`、`contracts` | B0 |
| 剪辑清单的 schema | B7（M3 之前冻结） |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `apps/api/src/modules/media` | 1,841 | 媒体对象状态机、purpose 与引用规则可以参考；对象存储逻辑换成本地磁盘 |
| `apps/api/src/modules/media-compose` | 821 | 合成步骤、时限、失败记录可以直接移植 |
| `apps/api/src/modules/projects`、`storage` | 1,186 + 2,386 | 项目归属、资产作用域迁移、存储空间统计的规则 |
| `docs/design/storage-space-management`、`agent-plaza/18`、`37` | — | 设计依据 |

## 8. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0 | S2（媒体路由）、S3（SQLite 选型）、`@hua/db` |
| M1 | projects、mediaStore（导入、去重、引用计数）、缩略图、媒体路由 |
| M2 | 尾帧、抽帧、封面、探测；附件 provider；回收站与 GC；URL 断点续传 |
| M3 | 成片合成引擎；导入导出；存储空间统计 |

## 9. 验收标准

- 导入 100MB 视频 < 2 秒（不含派生）；同一个文件导入两次，磁盘上只有一份；
- 进程在导入过程中被杀死后重新启动，不留下半个文件，也不留下孤立的数据行；
- 500MB 视频在播放器中拖动，响应 < 300ms；
- 尾帧选取在测试素材集（包括结尾渐黑、闪白的片段）上全部正确；
- GC：被引用的媒体永远不会被删除（有专门的属性测试）；
- 迁移：在空库和上一个发布版本的库上都能成功执行。

## 10. 风险

| 风险 | 应对 |
|---|---|
| `node:sqlite` 在 Electron RunAsNode 下的可用性和性能 | S3 验证；后备方案是 better-sqlite3（需要处理原生模块） |
| 用户磁盘被大量媒体占满 | 存储空间统计 + 清理建议 + 回收站 |
| ffmpeg 处理大文件时占满 CPU 或内存 | 并发上限、进程优先级、内存与超时限制 |
