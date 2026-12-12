# 真人素材备案（Media Review）

> 日期：2026-10-11
> 状态：v4，已对齐并实施
> 范围：真人模式、视频参考素材的备案（审核）、备案配置、可用性闸门、相关界面
> 前置：[渠道与 API 格式](../ai-upstreams/README.md)、[AI 号池与分流](../ai-channel-pool/README.md)

## 解决的问题

Seedance 2.x 对含真人人脸的参考图做输入审核，直接传图片 URL 会被拦下。火山方舟提供“私域素材库”：把素材用
`CreateAsset` 放进一个素材组，等它变为 `Active`，生成视频时用 `asset://<id>` 代替原图。这一过程在产品里叫
**备案**（也叫审核）。做法参考 Lumina（`temp/private-media-management.md`）：一个共享的 `AIGC` 素材组，入库即
审核，不走真人活体认证。

本系统在此基础上增加三件事：

1. **真人模式**：画布或项目开启后，其中的视频任务**必须**使用备案后的素材，绝不退回原图 URL。
2. **备案跟随连接**：素材只在发起备案的那个上游账号里有效，所以备案配置挂在连接上；不同渠道的备案流程不同，
   各渠道各自实现。
3. **用完即删**：任务结束后释放占用，没有任务再用的素材在宽限期后从火山删除，素材库不会无限增长。

## 名词

| 界面 | 代码 | 含义 |
| --- | --- | --- |
| 真人模式 | `generation_profiles.real_person_mode` | 画布 → 项目，`null` 为跟随上一级，都没设即关闭 |
| 备案配置 | `media_review_bindings` | 一条连接的备案凭据与状态 |
| 素材空间 | `space_key` | 备案素材所在的位置（火山：`region/project/groupId`），同一空间的连接共享备案结果 |
| 备案记录 | `media_reviews` | 一份素材在一个空间里的备案状态，只保存进行中的记录 |
| 占用 | `media_review_uses` | 哪个任务的哪个输入槽位在用哪条备案记录 |
| 备案驱动 | `ReviewDriver` | 一个渠道的备案实现（配置过程 + 备案过程），按渠道注册 |

## 分层

```
contracts   schemas/…/media-review   各渠道备案配置 schema（按 upstream 的 union）、错误码、接口类型
api         modules/media-review/
              review-driver.ts        驱动接口、ReviewError
              driver-registry.ts      渠道 → 驱动
              drivers/volcengine/     签名、OpenAPI 客户端、驱动（唯一与火山有关的代码）
              bindings.service.ts     连接的备案配置：保存、检查（setup）、删除、列表
              task-media-review.ts    实现 tasks 的端口：plan / attach / check / resolve / accept
              review-engine.ts        调度：提交、查询、释放、清理占用
              availability.service.ts 真人可用性
            modules/tasks/
              task-media-review.port.ts  tasks 唯一依赖的端口
```

依赖方向：`tasks` 只认端口；`media-review` 依赖 tasks 的类型与 `ChannelSelector`；驱动之间互不引用；引擎与服务不引用
`drivers/*`（只通过注册表）。由 `scripts/check-api-boundaries.ts` 守住。

没有引入的东西（以及原因）：

- **没有“备案方式”这一层**：素材只能备案到推理所在的账号，备案方式与渠道必然一一对应，驱动直接按渠道注册。
- **渠道注册表和 `ModelCaller` 不加字段**：注册表描述“请求怎么发”，格式层不需要知道备案；`asset://` 对 caller 就是一个 URL。
  “哪些模型、哪些槽位能用备案素材”由驱动声明。
- **没有素材空间表**：空间的唯一用途是身份，一列 `space_key` 足够。
- **没有通用表单引擎**：每个支持备案的渠道写自己的配置组件。
- **没有对账、令牌桶、定期巡检、空间重选**：见“取舍”。

## 驱动接口

```ts
interface ReviewDriver<Config, Secret, State> {
  readonly upstream: AiUpstream
  readonly configSchema / secretSchema / stateSchema
  supports(model: string): boolean                                   // 哪些模型可以用备案素材
  reviews(model: string, input: { kind; role }): boolean            // 这个输入要不要备案
  setup(ctx): Promise<{ spaceKey: string; state: State }>           // 配置过程：验证凭据 + 准备素材空间，幂等
  submit(ctx, { sourceUrl, kind, clientRef }): Promise<string>      // 备案过程：返回 remoteId
  find(ctx, clientRef): Promise<string | undefined>                 // 提交结果不确定时找回
  inspect(ctx, remoteId): Promise<processing | ready{ref} | rejected>
  remove(ctx, remoteId): Promise<void>
}
```

驱动失败统一抛 `ReviewError(code)`，错误码只有界面需要区分的六个：

| 码 | 含义 | 处理 |
| --- | --- | --- |
| `auth_failed` | 密钥不对 | 备案配置变为不可用 |
| `permission_denied` | 没有权限或未开通权益 | 备案配置变为不可用 |
| `space_unavailable` | 素材空间建不出来或已不存在 | 备案配置变为不可用 |
| `rejected` | 上游判定素材不合格 | 不重试，需要换素材 |
| `source_unreachable` | 上游读不到源文件 | 退避重试 |
| `transient` | 网络、限流、5xx | 退避重试 |

### 火山官方（`upstream = volcengine`）

| 项 | 内容 |
| --- | --- |
| 配置 | `{ region = 'cn-beijing', projectName = 'default', groupId? }` |
| 密钥 | `{ accessKeyId, secretAccessKey }`，与连接的 API Key 分开（OpenAPI HMAC-SHA256 签名） |
| 状态 | `{ groupId }` |
| `setup` | `ListAssetGroups` 验证凭据；填了 `groupId` 用 `GetAssetGroup` 校验，否则按名称 `mina-assets` 查找，找不到就 `CreateAssetGroup`（`AIGC`） |
| `spaceKey` | `region/projectName/groupId` |
| `supports` | Seedance 2.0 / 2.0 Fast / 2.5 |
| `reviews` | 图片的首帧、尾帧、参考图 |
| `submit` / `find` / `inspect` / `remove` | `CreateAsset`（`Name = mina:<reviewId>`）/ `ListAssets` 按 Name（`Filter` 必须带 `GroupType: 'AIGC'`；Name 是模糊过滤，精确比对、最多翻 5 页）/ `GetAsset` / `DeleteAsset` |
| `refuses` | 创建任务时按公布的图片限制检查：格式、小于 30 MB、宽高 300–6000 px、宽高比 0.4–2.5 |

接口地址 `https://ark.<region>.volcengineapi.com/?Action=…&Version=2024-01-01`，service `ark`。

### 蘑菇云（`upstream = mogu`）

蘑菇云的素材接口在视频请求所在的主机上（`https://751855.wengaocloud.com/v1/assets`），用**连接自己的密钥**
（`Authorization: Bearer`）调用，素材属于这个密钥的账号。所以它的驱动声明 `usesConnectionKey`：备案配置不保存任何
密钥，每次使用都通过 `ReviewConnectionDirectory.keyOf` 读取连接当前的密钥与视频地址，轮换密钥后自动跟上。

| 方法 | 蘑菇云 |
| --- | --- |
| 配置 | 无（`{}`），只有开 / 关 |
| `setup` | `GET /v1/assets?page=1&page_size=1` 验证密钥；`spaceKey` = 主机 + 密钥指纹（另一个密钥就是另一个素材库） |
| `supports` / `reviews` | 与火山相同：Seedance 2.0 / 2.0 Fast / 2.5 的首帧、尾帧、参考图（`drivers/seedance-assets.ts` 共用） |
| `submit` | `POST /v1/assets {asset_type, source_url, name}`，名称是 `mina-<reviewId>`（只允许字母、数字、中文、下划线、短横线） |
| `find` | `GET /v1/assets?name=…`（模糊搜索，取完全同名的一条） |
| `inspect` | `GET /v1/assets/{id}`：`active` → `asset://…`（用返回的 `uri`）；`failed` / `disabled` / 404 → 拒绝 |
| `remove` | 蘑菇云没有删除接口，素材由蘑菇云自动清理：这里只在本地忘掉 |

添加蘑菇云密钥时「真人素材备案」默认开启（高级设置里可关）：保存密钥后，界面为它的视频连接保存备案配置
`{ upstream: 'mogu', config: {} }`，关掉则删除。连接列表里这一行只有状态和「开启 / 重新检查」，没有表单。

## 表

```
media_review_bindings   一条连接一行
  id, connection_type ('platform_channel' | 'account_credential'), connection_id, account_id?,
  upstream, config jsonb, secret (sealed)?, key_preview, state jsonb, space_key?,
  status ('checking' | 'ready' | 'unavailable'), error_code?, checked_at?, revision, timestamps
  unique (connection_type, connection_id)

media_reviews           只保存进行中的记录
  id, account_id, upstream, space_key, subject_key ('mo:<mediaObjectId>' | 'url:<sha256>'),
  media_object_id?, source_url?, kind,
  status ('pending' | 'submitting' | 'processing' | 'ready' | 'rejected' | 'failed' | 'releasing'),
  remote_id?, ref?, error_code?, error_detail?, attempts, next_attempt_at, lease_token?, lease_expires_at?,
  release_at?, timestamps
  partial unique (upstream, space_key, account_id, subject_key) where status in (pending, submitting, processing, ready)

media_review_uses
  task_id, slot, slot_index (pk), review_id (index)

tasks                   status += 'preparing'；review_space text（为空即普通任务）
generation_profiles     real_person_mode boolean（null = 跟随）
```

- 个人连接的备案配置挂在 **credential id** 上（不挂版本），轮换 API Key 后配置保留。
- 一批镜头并发引用同一张图时只备案一次（部分唯一键 + upsert）。
- 备案记录在远端删除后直接删行；任务自己记录了失败原因，备案表里只有进行中的数据。

## 状态机

**备案配置**：保存或“重新检查”→ `checking` → `ready`（拿到 `space_key`）或 `unavailable(error_code)`。提交或轮询时遇到
`auth_failed` / `permission_denied` / `space_unavailable` 立即变为 `unavailable`，并保存上游回答（`error_detail`：调用、状态、错误码、消息、请求 id）。
清理（释放）失败**不会**停用配置，只稍后重试（[binding-resilience](binding-resilience.md)）。

**备案记录**：

```
pending → submitting → processing → ready
   ▲          │             └→ rejected / failed
   └ 可重试 ──┘
```

- `submitting` 先写意图再调用；结果不确定时用 `find(clientRef)` 找回，不会重复提交。
- 可重试错误按 1、2、4 分钟退避（最长 10 分钟），超过次数记为 `failed`。上游已回答且没创建任何东西的提交（`CreateAsset` 拒绝、限流）不计次数，清理时也不再查找副本；限流 15–30 秒后重试、从不判失败。
- 最后一个占用删除后设 `release_at = now + 宽限期`（默认 10 分钟）；到期有 `remote_id` 的进入 `releasing` 并调用
  `remove`，然后删行；没有 `remote_id` 的直接删行。宽限期内被新任务占用则取消释放。

**任务**：

```
创建 ─(真人模式且有需要备案的输入)─▶ preparing ─全部 ready─▶ queued → running → …
                                    ├─ 有 rejected → failed (MEDIA_REVIEW_REJECTED)
                                    ├─ 有 failed → failed (MEDIA_REVIEW_FAILED)
                                    ├─ 空间对应的连接都不可用 → failed (MEDIA_REVIEW_UNAVAILABLE)
                                    ├─ 超时 → failed (MEDIA_REVIEW_TIMEOUT)
                                    └─ 取消 → cancelled
```

任务状态机仍归 tasks 模块：`TasksService.advancePreparingTasks` 认领 `preparing` 任务、问端口 `check`，再由生命周期把
任务转为 `queued` 或失败（失败照常退还冻结的费用与配额）。占用的释放由引擎清扫：已结束任务的占用被删除，
不需要改动任务各个终态写入点，进程崩溃也不会漏掉。

## tasks 的端口

```ts
interface TaskMediaReview {
  plan(task, parsed, context: { workflowId? }): Promise<string | undefined>  // 真人模式下选空间；不需要备案返回 undefined
  attach(task): Promise<void>                                                // 幂等：upsert 备案记录、写占用
  check(task): Promise<pending{total,ready} | ready | failed{code}>
  resolve(task): Promise<Task>                                                // 换成 ref；不 ready 抛 MEDIA_REVIEW_NOT_READY
  accept(task): Promise<((connection) => boolean) | undefined>               // 提交时只留同一空间的连接
}
```

- **创建**：节点执行把画布 id 传给 `createTask`。`plan` 由备案模块解析真人模式（画布 → 项目）；开启时要求模型被驱动
  支持、并有 `ready` 的连接，否则报 `REAL_PERSON_UNAVAILABLE` / `REAL_PERSON_MODEL_UNSUPPORTED`。选中的空间写进
  `tasks.review_space`，任务以 `preparing` 落库并照常冻结费用，随后 `attach`（失败也无妨，推进时会补）。
- **选连接**：`ChannelSelector.forSubmit(task, parsed, accept?)`。`accept` 在选择器内部和“caller 不支持”一起过滤，
  所以分流比例、按集合轮转（`narrowedRotationKey`）、全部剔除时报“请求未发出”都沿用现有逻辑。
  - `plan`：只要“备案配置 ready 且驱动支持该模型”的连接，按正常权重取第一个的 `space_key`（官方火山与蘑菇云同时
    就绪时就按权重分）；
  - 提交：只要“备案配置的 `space_key` 等于 `task.review_space`”的连接，故障切换只在同一空间内进行。
- **兜底**：`resolve` 在 `MediaResolvingTaskProvider` 里、签名 URL 之后执行；真人任务绝不退回原图 URL。

## 可用性闸门

```
availability(accountId) → { available, models[], reason?, errorCode? }
```

账号的视频资金池（平台连接或我的连接）里，“已启用 ∧ 备案配置 ready ∧ 驱动支持它服务的某个模型”的连接覆盖到的模型
就是 `models`。不可用原因：`not_configured`（没有连接配置备案）、`unavailable`（配置了但不可用，带 `errorCode`）、
`unsupported`（当前连接的渠道不支持备案）。

- 真人模式开关不可用时置灰、写明原因并给出去配置的入口；服务端写入时同样校验（409 `REAL_PERSON_UNAVAILABLE`）。
- 真人模式下只能选 `models` 里的模型。
- 开启后又变得不可用：保留设置，画布提示，节点运行时报出原因，不会悄悄降级。

## 界面

- **连接卡片**（个人 · AI 服务、后台 · AI 服务）：渠道有驱动的视频连接显示「真人备案」状态与入口，打开备案配置弹窗；
  火山：Access Key ID、Secret Access Key、项目（默认 `default`）、地域（默认华北 2 · 北京），素材组 ID 收在高级设置。
  保存即检查，显示「检查中 → 可用（素材库 mina-assets）/ 不可用（原因 + 重新检查）」。
- **真人模式**：`GenerationLayerEditor` 一行（制片工作台「模型偏好」、画布设置共用），新建画布弹窗的默认值选择器同样提供。
- **画布顶栏「生成设置」**：随时打开本画布的模型偏好（侧边面板，改动即保存）；真人模式开启时按钮带「真人模式」标记，
  不可用时变为警告色。剧集画布在面板底部链接到制片工作台「模型偏好」。新建画布时偏好保存失败会明确提示，不再静默。
- **视频节点**：`preparing` 显示「素材备案中 · 2/3」；被拒显示原因并可更换图片，失败可重试。进度来自任务读取接口的
  `review: { total, ready }`，不新增推送通道。

## 报错

- **真人脸被拒**：火山对未备案的真人脸返回 `Input…SensitiveContentDetected.PrivacyInformation`。提交和轮询两条路径都归为 `PROVIDER_REAL_PERSON_REJECTED`（`@mina/i18n` 的 `realPersonRejectionCode`），提示「参考素材里有真人人脸……开启真人模式后重试」，不再混在普通的「内容未通过审核」里。画布节点显示「参考图含真人人脸」和「开启真人模式」按钮，点击直接打开画布的生成设置（`store/generation-settings-store.ts`）；历史记录里同样有这个按钮。只有画布主人看得到按钮。
- **备案出错的说明按渠道写**：用连接密钥备案的渠道（蘑菇云）显示「蘑菇云密钥未通过验证」等（`media_review_error_keyed_*`），不会出现火山的 Access Key、权益包等字样；可用性接口带 `errorUpstream`，真人模式开关里的原因也按渠道显示。

## 取舍

| 放弃 | 代价 | 应对 |
| --- | --- | --- |
| 定时对账 | 远端删除一直失败时会残留 | 记录停在 `releasing` 持续退避重试；需要时再加对账，不改表 |
| 跨副本限流 | 多副本合计可能超过账号级限流 | 每进程按 AK 与接口限速（低于公布上限）；限流按临时故障退避、不计次数 |
| 定期健康巡检 | 外部吊销密钥后，下次调用前仍显示可用 | 第一次失败立即降级；可手动重新检查 |
| 准备阶段换空间 | 空间失效时任务直接失败 | 原因明确，重试会选到别的可用连接 |
| 跨空间故障切换 | 真人任务可选连接变少 | 硬约束：`asset://` 离开所属账号即失效 |
| 备案历史 | 后台没有历史失败率 | 关键事件写入 `task_events` |
| caller 声明能力 | 新增 Seedance 型号要同步驱动 `supports` | 一致性测试：驱动支持的模型必须由该渠道提供且有 caller |

轮换 API Key 时若换成**另一个火山账号**的 Key，旧空间的素材在新账号里不可用：提交时火山报素材不存在，归为
`space_unavailable`，配置变为不可用并提示重新检查。

## 数据

开发阶段，`db:push` 同步：三张新表、`tasks.review_space`、`generation_profiles.real_person_mode`。已有数据库（canary）
用 `temp/` 下的定向升级脚本只加表加列。

## 实施说明（2026-10-11）

代码位置：

| 部分 | 位置 |
| --- | --- |
| 契约 | `packages/contracts/src/modules/media-review/media-review.schemas.ts`；`TaskStatus` 增加 `preparing`、`Task.review`（读取时计算）；生成偏好层 `realPersonMode` |
| 表 | `apps/api/src/db/schema.ts`：`media_review_bindings` / `media_reviews` / `media_review_uses`、`tasks.review_space`、`generation_profiles.real_person_mode` |
| 驱动 | `apps/api/src/modules/media-review/drivers/volcengine/`（`signer.ts`、`client.ts`、`driver.ts`） |
| 引擎与服务 | `media-review/`：`review-driver.ts`、`bindings.service.ts`、`task-media-review.ts`、`review-engine.ts`、`availability.service.ts`、`connections.ts`、`media-review.routes.ts` |
| tasks 接入 | `tasks/task-media-review.port.ts`；`TasksService.advancePreparingTasks`；`TaskLifecycle.finishPreparation / deferPreparation / failPreparation`；`ChannelSelector.forSubmit(..., accept)`；`ProviderRouter` 与 `MediaResolvingTaskProvider` 的 review 参数 |
| 调度 | `background-scheduler.ts` 增加 `advancePreparingTasks`、`advanceMediaReviews` 两个阶段 |
| 接口 | `/api/media-review/{availability,bindings[/:credentialId[/check]]}`、`/api/admin/media-review/bindings[/:channelId[/check]]` |
| 界面 | `apps/web/src/features/media-review/`：`MediaReviewDialog`、`MediaReviewLine`（个人与后台的火山视频连接）、`RealPersonModeControl`（模型偏好、画布设置、新建画布）、`RealPersonCanvasBadge`；节点「素材备案中 · 2/3」 |

实现上对设计的两处细化：

- **占用的释放**由引擎清扫（`sweepUses` 删除已结束任务的占用），不改任务各个终态写入点；进程崩溃也不会漏。
- **准备进度**由任务读取接口在 `preparing` 时附带 `review: { total, ready }`，画布节点本就轮询该接口，不新增推送。

验证：

- 单元与集成：`media-review/*.test.ts`（端口、引擎、配置、可用性、火山驱动与签名）、`media-review.drizzle-repository.integration.test.ts`（真实 PostgreSQL：复用的部分唯一键、租约认领、释放）、`tasks/tasks.media-review.test.ts`（`preparing` 流程）、`routing/media-routing.test.ts`（`accept` 保持分流比例）。
- 界面：`tests/media-review-ui.spec.ts`（截图在 `temp/media-review/`）。
- 已有库升级：`temp/media-review-upgrade/upgrade.ts`（只加表加列，DDL 由同一份 Drizzle 定义生成；dry run / `--apply` / `--restore`），已在一次性库上演练：升级后 `drizzle-kit push` 只剩已知的 `knowledge_run_bindings` 默认值差异。

尚未用真实火山账号验证：`GetAsset` 返回 `Failed` 时的原因字段（当前读取 `FailureReason` / `FailedReason` / `Message`，都没有则只显示通用原因），以及各错误码的确切名称（按 HTTP 状态与常见代码分类）。

已知未做：删除连接时不会顺带删除它的备案配置（孤立的配置不参与路由与可用性，无害）。
