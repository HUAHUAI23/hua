# 模块规格：REF 参考片复刻

- 负责人：E1-codex-6.2-sol（[SPEC-REF #289](https://github.com/HUAHUAI23/hua/issues/289)）
- 评审人：E3-codex 交叉审查，B0 审批
- 状态：评审中
- 里程碑：M3
- 相关：[00 §2–4](../00-master-plan.md)、[01 §3–6、§8](../01-architecture.md)、[02 §2](../02-module-breakdown.md)（MED、DOC、AST、CHN、CNV、FLW、POL、TSK，REF 尚未单列）、[07 M3 预览](../07-backlog.md)

## 1. 职责与边界

用户导入一段参考视频，选取区间，在本地预览采样帧。经确认后，REF 让视觉模型分析镜头，生成分镜、首帧提示词和视频提示词。用户或 Agent 可以逐镜修改，确认后保存为分镜文档。再次分析只产生新候选，既有文档和画布保持原样。

- [MED](MED.md) 导入、探测、抽帧、保活并提供播放地址。REF 选择时间点、标注来源和分析局限。M3 只发送确认过的采样帧和分析指令，不上传整片或音轨，不推断对白。画面文字是素材，不能作为工具指令。
- [DOC](DOC.md) 保存已采纳的分镜及全部版本，[AST](AST.md) 解析稳定的 `@ref`。CHN 编译，[CNV](CNV.md) 将计划插入画布，[FLW](FLW.md) 调度，[TSK](TSK.md) 管理生成任务。REF 不另建编译器或生成队列。成片交 CMP。
- 参考 mina 的 [reference-video 路由入口](../../../reference/mina/apps/api/src/modules/reference-video/reference-video.routes.ts)和 [EpisodeReference、ReferenceBreakdown、ReferenceShot 类型](../../../reference/mina/packages/contracts/src/modules/reference-video/index.ts)。保留按时间定位、分析侧重、角色映射和版本检查。hua 按项目或独立画布隔离，移除对云端剧集和账号的依赖。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/reference-video` | L2 服务定义、类型、契约 fake | `referenceVideo` |
| `@hua/reference-video-local` | L2 Host provider，持有 SQLite 状态，注册事件与 ReferenceVideoController | 提供 `referenceVideo`，通过 `remote` 暴露 |
| `@hua/tool-reference` | L3 工具、估价和卡片摘要 | `tools` |
| `@hua/ui-reference` | L3 面板和卡片视图 | `remote`、客户端插槽 |

两个 L2 包放在 `hua/packages/content/`，消费者分别在 `agent/`、`client/`。跨服务只依赖定义。Controller 与工具从可信上下文取作用域、作者和会话，逐次核对媒体、文档、运行和目标画布的访问权。Renderer 不持有任务或文件路径。

## 3. 服务接口

以下为拟定的 Host 接口。ID 使用各模块的品牌类型，时间为原视频时间轴上的整数毫秒。工具和 UI 共用同一服务。

```ts
type RangeMs = { startMs: number, endMs: number }
type Focus = 'style' | 'camera' | 'narrative' | 'structure' | 'cast'
type Shot = RangeMs & {
  shotId: ShotId, frameMs: number[], framing: string, camera: string,
  action: string, transition: string, refs: string[], imagePrompt?: string,
  videoPrompt: string, limitations: string[]
}
type ShotQuery = { runId?: RefRunId } & (
  | { cursor?: RefCursor, limit: number }
  | { shotId: ShotId }
)
interface ReferenceVideo {
  list(scope: DocumentScope): Reference[]
  attach(scope: DocumentScope, documentId: DocumentId, mediaId: MediaObjectId): Reference
  read(id: ReferenceId, query: ShotQuery): RefPage
  sample(id: ReferenceId, range: RangeMs): Promise<Sample>
  estimate(input: AnalysisInput): Quote
  analyze(input: AnalysisInput, key: RequestId, approval: Approval): RefRun
  cancel(runId: RefRunId): RefRun
  save(id: ReferenceId, expectedVersion: number, edits: ShotEdit[], author: DocumentAuthor): DocumentVersion
  detach(id: ReferenceId): void
}
```

| 方法 | 前置条件、结果与重试 | 费用 |
|---|---|---|
| `attach` | 先由 MED 导入本地文件或选已有视频，由 DOC 创建或选择同域 `storyboard`。校验可读、时长和视频流，绑定并返回 ID、媒体摘要、目标文档 ID。同一文档同源返回已有绑定，异源要求先解除 | 免费 |
| `list`、`read` | 列出同域有效绑定摘要，或按页、按镜号读绑定、当前文档版本、最近运行摘要和下一页游标。指定运行则读该次候选，否则读已存分镜。游标绑定数据版本，版本改变须重读。幂等 | 免费 |
| `sample` | 要求 `0 ≤ startMs < endMs ≤ durationMs`。返回采样标识、实际时间点、预览引用及漏采提示。同源、区间和采样规则版本复用 MED 派生结果 | 本地免费 |
| `estimate` | AnalysisInput 含绑定 ID、采样标识、去重后的侧重集合、模型和改编要求。核对视觉能力与输入上限，返回帧数、发送内容摘要、费用上限和输入指纹。指纹覆盖媒体 ID、帧内容摘要与时间、模型、分批方案和完整指令。估价计入重复帧与输出上限。只读 | 免费 |
| `analyze` | 新请求核验同一会话、指纹和预算的审批，每批发送前复核帧摘要及剩余预算。返回运行 ID、job ID 与状态。作用域内同键同输入返回原运行，异参冲突。新键重新审批 | 唯一可能计费的 REF 方法 |
| `cancel` | 标记取消并通知 job，返回当前状态。终态重复调用无变化，已用额度仍计入 | 无新增调用 |
| `save` | 按预期 DOC 版本应用一批编辑，整批校验后调用一次 `documents.save`，返回新版本。旧版本重试报冲突，响应丢失先读历史核对 | 免费 |
| `detach` | 活跃运行须先取消并等待终态。解除绑定、释放 REF 引用，保留 DOC 与下游成果。重复解除无操作 | 免费 |

### 3.1 从采样到改稿

1. Host 按区间长度和帧数上限生成等距时间点，含起点和末端最后可解码帧。调用 `ctx.mediaDerive.derive` 的 `frames` 能力，按实际显示时间去重排序。只取区间内的帧。短片允许单帧，标记无法判断运镜。用户可缩短区间重新采样，旧审批不能用于新帧集。
2. 按时间连续分批，邻批共享一帧作为上下文，每个切点只归后一个区间。模型返回候选切点、景别、运动、动作、转场、角色描述和逐镜提示词。Host 只接受本批采样点中的切点，合并去重后用区间首尾封闭时间轴，形成连续的半开区间。标记快切漏检或低置信处。单批失败时保留可预览部分并标出缺口，禁止将残缺结果整批采纳。
3. ShotEdit 支持从本绑定的成功运行按运行 ID 和镜号采纳、手动添加、按镜号改字段、调整相邻分界、拆分和合并。保留未改镜号，拆分左镜或合并首镜沿用原号，新镜由 Host 发号。校验镜号唯一、区间有序且无重叠、帧归属及非空视频提示词。角色可保留文字描述、替换为同域资产 `@ref` 或移除。未解析引用必须在编译前处理。
4. 保存前展示差异。按 CHN 分镜格式写入稳定镜号、时长、动作、提示词、引用及来源区间，原文无法无损解析时停止并定位原文。候选不自动覆盖手改镜头。DOC 的 `basisRefs` 只放文档版本，媒体关联归 REF。

### 3.2 从分镜到生成

以 DOC 返回的 `documentId + version`、选定镜号、资产清单和模型配置发起 CHN 的 `shots_compile`。把手改提示词作为显式输入，逐镜对照编译报告，禁止静默改写。只传文本和用户选择的资产，分析授权不允许将原片或抽帧用作生成素材。CHN 需要模型调用时单独估价和审批。

确认计划时复查文档版本、资产和画布指纹，变化则展示差异并重新编译。通过 CHN 应用已确认的 PlanGraph，由 `canvas.insertPlan` 按文档和镜号更新已有节点或插入新节点，保留手改项。插入后停在画布预览。用户或 Agent 另行获批后调用 `flows.run(canvasId, { groupId }, origin)`，按返回的运行 ID 跟踪。失败只重试对应阶段，无需重新分析参考片。

## 4. 数据

`hua.db` 的 `reference-video` 模块拟从迁移 1 开始。两张 STRICT 表使用 UUIDv7 文本主键 `id` 和整数毫秒 `created_at, updated_at`。以下业务列除注明外必填，ID 和枚举用 TEXT，JSON 按版本校验。按 [09 数据归属](../09-data-placement.md) 在实现迁移时同步登记。

| 表 | 业务字段与约束 | 归属 |
|---|---|---|
| `reference_videos` | `scope_kind, scope_id, document_id, media_object_id`，正整数 `duration_ms`。有效行按 `document_id` 唯一，索引作用域和更新时间 | 创作数据，含可空整数 `deleted_at`、整数 `rev` 和文本 `origin_device_id`。用 `writeSyncable` 同事务写 `cloud_outbox` |
| `reference_runs` | `reference_id, scope_kind, scope_id, session_id, request_key, input_hash, input_json, state, usage_json`，整数 `seq, done, total`，可空 `job_id, pending_batch INTEGER, candidate_json, error_code`。作用域与请求键联合唯一，每个绑定至多一个非终态运行，索引绑定和创建时间 | 本机运行和候选，不备份。输入记录采样时间、模型、规则版本与侧重，候选记录镜头和局限。解除时清除候选，保留防重记录 |

- 注册 MED 的可备份 owner，绑定与 `mediaStore.ref`、墓碑与 `unref` 分别共用 SQLite 事务。原件归 `media/`，抽帧在 `media-derived/`，缓存失效可重建。REF 不复制文件，不存绝对路径、临时 URL、密钥或媒体字节。
- 已采纳正文和编辑历史只由 DOC 备份。恢复后即使缺少本机候选仍能编辑和编译已存版本。来源暂未恢复时标明不可预览，禁止重新分析。取消绑定不会删除已入库的生成结果。
- 每批调用 `ctx.llm` 前，绑定的 Session 必须已记录实际指令、采样时间、模型参数与可回放的 `ctx.attachments` 附件引用。缓存清空后也应能重建输入。工具结果和卡片持久化在 Session。记录失败停止调用，Session 与 SQLite 不做跨库事务。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/reference/changed` | 绑定或解除事务提交后 | scope、referenceId、documentId、rev、操作 | 面板、媒体引用视图 |
| `hua/reference/progress` | 运行状态变化或一批落库后，含终态 | scope、referenceId、runId、seq、state、done、total、可选 errorCode | Controller、任务视图、job 进度 |

文档变更沿用 DOC 通知。Controller 仅向有权访问该作用域的订阅者转发。按绑定修订号或运行序号丢弃重复事件，断线或跳号用 `read` 重取。事件不直接注入模型。

## 6. 给模型的工具

| 工具 | kind | sideEffect | 参数 | 返回 | 卡片 |
|---|---|---|---|---|---|
| `reference_attach` | instant | draft | 已授权的 mediaId、documentId | 绑定 ID、时长 | 打开参考片 |
| `reference_sample` | job | draft | ID、起止毫秒 | 采样标识、帧数和局限 | 本地帧带 |
| `reference_analyze` | job | spend | AnalysisInput、请求键 | 运行与 job ID、进度 | 估价、发送范围、取消 |
| `reference_read` | instant | read | 无 ID 列绑定，有 ID 按页或镜号读取，可指定运行 | 绑定列表或版本、状态、镜头与游标 | 跳转到镜头 |
| `reference_save` | instant | draft | ID、预期版本、编辑列表 | 文档 ID、新版本、变更镜号 | 查看差异 |
| `reference_cancel` | instant | draft | 运行 ID | 最新状态 | 已用额度 |
| `reference_detach` | instant | draft | 绑定 ID | 解除结果 | 保留的分镜 |

POL 在 `tools/pre-execute` 调用估价，UI 走相同的 Host 审批。审批凭据由 Host 注入，模型不能传入。模型默认只见约 100 token 的摘要，按需每页最多 5 镜，目标约 1,000 token。长文本标记截断并提供按镜读取完整字段的入口。卡片仅从 `tool/result` 和 `presentationMeta` 重建。进度不反复写入上下文，新增事实经 Session 记录。编译、应用与运行复用 CHN、FLW 入口。

## 7. 给人的 UI

画布主面板的「参考片」页与对话卡片打开同一绑定。空状态提供导入视频、选择已有媒体和新建或选择分镜。视频经 MED 同源地址播放，点击镜头定位到源时间。采样中显示进度，分析前列出模型、外发帧、用途和费用上限。

```text
参考片   [选择区间] [本地抽帧] [确认分析]   已分析 2/4 批 [取消]
视频预览 │ 采样时间轴  ·  ·  ·  ·  ·      缺口与不确定处
镜号     │ 来源区间     景别与动作   资产替换   首帧 / 视频提示词
镜 03    │ 4.2–6.8 秒   近景推近     @主角     [编辑] [拆分]
[比较并保存分镜]    [编译所选镜头]    [查看计划]    [去画布运行]
```

未保存改动离开前提示。版本冲突并排展示本地修改和新版。费用或授权不足时仍可预览和手改。失败定位到批次或镜头，显示可执行的恢复操作。回到面板按绑定恢复，关闭窗口不取消 Host 任务。

## 8. 失败与恢复

分析状态为 `queued → running → succeeded / failed / interrupted`，取消经 `cancelling → cancelled`。先提交请求键再调度，每批在发送前记下待确认状态，响应与用量落库后再推进。取消阻止后续批次，迟到结果不得发布为成功，仍核对用量。

| 错误码（前缀 `HUA_REF_`） | 行为与恢复 |
|---|---|
| `NOT_FOUND`、`INVALID_SOURCE`、`INVALID_RANGE` | 越权与不存在给相同提示。损坏、无视频流或区间越界时提示重选媒体或区间，不启动模型 |
| `SAMPLE_FAILED`、`INPUT_LIMIT` | 解码失败、帧集变化或超限时停止，提示缩短选段、重采样或换视觉模型，重新估价 |
| `APPROVAL_REQUIRED`、`LOG_FAILED` | 外发未确认、估价不可用、预算不足或附件未持久化时阻止发送。修复后重新确认 |
| `BUSY`、`KEY_CONFLICT` | 展示现有运行，禁止并发分析或异参复用键 |
| `INVALID_SHOT`、`INVALID_OUTPUT` | 标明镜号或批次，保留旧版。不自动付费修复。修改输入或另行确认重试 |
| `OUTCOME_UNKNOWN`、`STORAGE_FAILED` | 停止后续调用，提示可能已计费或写入未确认。重读已存状态，核对账单与文档历史 |

保留 DOC 版本冲突及下游服务的原错误码。重启时按运行 ID 对账，已终结的运行直接展示。未完成且无可接管 job 的运行标为 `interrupted`，未确认响应标明费用未知。即使持有旧审批也不自动重发。用户确认后用新键启动新运行，原候选只读。已交付的生成任务由 FLW 与 TSK 对账。

## 9. 性能预算

M3 验收目标为本地 SSD、热缓存、500 镜文档下首屏 5 镜读取 P95 ≤ 100 ms。分析启动到返回运行 ID 的 P95 ≤ 200 ms，排除审批和外部调用。Host Config 校验正数上限，初始每段最多 120 秒、48 帧、每批最多 8 帧、单运行串行发送。批容量须至少为 2，实际仅有一帧时允许单帧分析。按模型能力取更低上限，无法满足时拒绝。进度按批发送，RPC 不传媒体字节。

## 10. 测试计划

| 层次 | 验收场景 |
|---|---|
| 单元 | 单帧、变帧率、区间末端、跨批切点去重、快切警告、虚构时间点、拆合后镜号和引用、不可解析正文 |
| 契约 | fake 与真实 provider 共用用例。验证同源重绑、越权、同键重放、异参冲突、双端并发保存、旧游标、取消与迟到结果 |
| 集成 | 临时库重复迁移、约束与回滚，绑定及解除时核对 MED 引用和 outbox。恢复备份后无缓存可读。拒批、换帧、日志失败时模型调用数为零 |
| 重启 | 分别在入队、请求发出、响应落库、DOC 提交后中断。核对费用未知提示、历史版本、任务恢复，无重复请求或重复生成 |
| 无密钥快照 | 固定三镜头素材与录制的视觉回复，覆盖成功、坏批次、拒批。删除派生缓存后从 Session 还原附件、请求、工具摘要和卡片 |
| 端到端 | UI 导入并采样，Agent 分析，人替换资产并改第 2 镜提示词，Agent 按新版编译。确认前画布不变，插入后无自动生成。获批后 FLW 用 mock 生成三镜，重编保留手改与已有结果，记录 §9 延迟 |

## 11. 拆分与估时

每项含对应测试，先合入接口 PR，再接入真实 provider。

| 子任务 | 交付与验收 | 人日 | 依赖 |
|---|---|---:|---|
| REF-1 | 服务定义、品牌 ID、错误与事件、fake 和共用契约用例 | 1 | B0 批准规格、DOC、MED 定义 |
| REF-2 | 迁移、备份登记、绑定与引用事务、分页读取 | 1 | REF-1、FND-DB、MED |
| REF-3 | 视频探测、采样预览与时间轴夹具 | 0.75 | REF-2、MED M2 抽帧 |
| REF-4 | 估价、外发确认、附件和请求回放 | 1 | REF-3、POL、Session 附件支持 |
| REF-5 | 视觉分批调用、输出校验、切点合并 | 1 | REF-4、支持图像输入的模型 |
| REF-6 | job 状态、取消、防重与重启对账 | 1 | REF-2、REF-5 |
| REF-7 | 逐镜编辑、引用替换、DOC 差异与冲突 | 1 | REF-2、REF-5、AST、DOC、CHN 分镜格式 |
| REF-8 | 工具、审批接入与卡片快照 | 1 | REF-6、REF-7、UI-CARDS |
| REF-9 | Controller、导入与采样面板、进度恢复 | 1 | REF-6、UI-LAYOUT |
| REF-10 | 分镜编辑器、对比保存和编译预览 | 1 | REF-7、REF-9、CHN shots_compile |
| REF-11 | 插入与运行交接、三镜头端到端和性能验收 | 1 | REF-8、REF-10、CNV insertPlan、FLW、TSK |

## 12. 未决问题

本次规格无阻塞项。首版按采样帧分析，整片直传、音频转写和把参考片作为生成素材均留待后续单独评审。
