# 平台知识库：部署与验证

初始资料包随 `db:push` 幂等安装，embedding 配置齐备后自动构建待发布索引；操作、场景范围与缺失资料见[初始知识同步](platform-knowledge-base-initial-seed.md)。

M0–M7 工程、M8 管理/监控工具和本地备份恢复/性能验证已交付。真实内容、人工基准、生产环境与媒体灰度仍待验收；生产增强默认关闭。进度与实测证据见 [实施记录](../implementation/platform-knowledge-base.md)。

开发阶段的最短步骤、模型和环境变量见 [开发自测配置](./platform-knowledge-base-development.md)。

## 数据库准备

采用现有 PostgreSQL，增加 pgvector，不需要独立向量数据库。应用 schema 使用无固定维度的 `vector`，以 embedding space、维度及构建的复合外键隔离。首版只有精确检索所需存储与 GIN 词项索引，不创建 HNSW。

数据库服务器先安装与 PostgreSQL 主版本匹配的 pgvector 软件包。`db:push` 会用当前连接账号自动执行以下语句；账号无安装权限时，改由数据库管理员预先执行：

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

扩展安装要求数据库管理权限；应用运行账户不需要超级用户。执行 push 的账户需创建表、索引、函数和触发器的 DDL 权限。扩展类型和操作符应能通过应用连接的 `search_path` 解析（通常在 `public`）。

本地验证使用 PostgreSQL 16.15（Ubuntu 16.15-0ubuntu0.24.04.1）、pgvector 0.6.0；CI 配置使用 PostgreSQL 16、pgvector 0.8.2。这里不代表已验证生产数据库或外部模型供应商。

## 开发阶段同步数据库

当前直接使用仓库里的完整 schema，不保留知识库历史增量迁移或旧数据回填。从仓库根目录执行：

```bash
bun --filter @mina/api db:push
```

命令先检查并启用 pgvector，再执行 Drizzle push，成功后自动同步 `src/db/knowledge-invariants.sql` 中的 37 个触发器及三个单例默认值。表、列、索引与 CHECK/FK 全部由 `schema.ts` / `knowledge-schema.ts` 定义；触发器保护原文、不可变版本、发布清单和任务回执。没有独立的迁移清单或 checksum 历史。重复同步不会重置管理员配置。

若单独执行了裸 `drizzle-kit push`，补跑 `bun --filter @mina/api db:sync:knowledge`；推荐直接使用上面的项目命令。`db:check:knowledge` 仍可只读检查 PostgreSQL/pgvector。同步脚本与 `knowledge-invariants.sql` 需随源码一起提供。

`MINA_KNOWLEDGE_RUNTIME_ENABLED=false` 是默认值，数据库阶段开关为空、灰度比例为 0。环境变量为 false 时注入 disabled runtime，不执行在线知识检索。设为 true 后仍需 ready 的 active 发布、数据库总开关、阶段开关和灰度命中；后台实验室不依赖线上灰度开关。

应用代码回滚保留新增表和字段。不要做破坏性 down migration，也不要把已受限 trace 改回用户可见。

## 隔离集成验证

准备专用测试数据库；在该库安装 vector。`MINA_POSTGRES_TEST_DATABASE_URL` 仅指向测试库。测试以随机 schema 创建和清理夹具，不删除业务库。缺少该环境变量会跳过数据库集成测试，因此本地跳过结果不能作为数据库验收。

```bash
export MINA_POSTGRES_TEST_DATABASE_URL='postgres://test_user:test_password@localhost:5432/mina_test'
NODE_ENV=test MINA_OFFLINE_TEST=true bun test \
  packages/contracts/tests/knowledge.test.ts \
  apps/api/src/modules/knowledge \
  apps/api/src/db/knowledge.integration.test.ts \
  apps/api/src/db/schema.integration.test.ts \
  apps/api/src/modules/agent/services/llm-trace.service.test.ts \
  apps/api/src/modules/agent/prompt-privacy.routes.test.ts
bun run typecheck:contracts
bun run typecheck:api
bun run check:boundaries
```

数据库测试从当前 Drizzle schema 创建表并安装真实规则，覆盖重复同步、配置保留、不可变正文、错误 head、并发 head CAS、关系端点身份、Unicode 原文与 hash、同维度空间混用、零/错维度向量、冻结清单、发布 build 对应关系、审核目标、租约字段及运行删除方向。

CI 定义位于 `.github/workflows/knowledge-validation.yml`，配置真实 pgvector 服务。提交该文件不等于远程 CI 已执行。

## 上线验收边界

本地已验证 stop/drain/recovery、费用、固定构建/发布/回滚/revoke、快照隐私、10,000 独立投影与向量、真实数据库备份恢复。生产 S3/供应商连通、人工业务基准和媒体灰度尚无结果；具体开关和恢复步骤见文末。

## 管理员内容操作与浏览器验证

管理员从“平台设置 → 平台知识库”进入，先建库，再在“来源”录入原文，最后在“知识条目”建立正文、适用条件、阶段指令和来源段落。保存生成不可变版本；提交审核和审核结论针对确切版本。审核通过不会激活生产发布。

保存冲突保留本地草稿，展示服务器版本；核对合并后明确确认，再提交新的 CAS。来源下载经过管理接口鉴权，不返回永久公开地址。原件在平台 `platform/knowledge/uploads` 对象命名空间，手动录入没有模型调用、用户积分扣费。

归档先读取真实引用影响并提交其指纹，归档不会删除历史版本或已有发布引用。关系接口同样固定端点版本；正文更新后应先预览换绑，再保存和审核新的关系版本。布局属于当前管理员，不修改知识正文或图语义 revision。

“发布版本”页顶部是引导式发布：确认内容 → 构建索引 → 发布上线。`GET /api/admin/knowledge/release-proposal` 选出所有未归档、审核通过的条目与关系的当前 head 版本，按发布闸门的同一校验逐轮剔除被阻断的条目（含因强关系缺失而连带的依赖条目），列出剔除原因、未审核条目数、与线上版本的差异和服务端运行开关状态；无法靠剔除解决的问题（原文哈希等）作为阻断项返回。提议沿用线上版本的策略和向量模型（取其最新可用版本），否则取最近配置的可用 embedding 模型。“创建版本并开始构建”直接提交该清单并开始增量构建；“手动挑选条目”以该清单为初值打开原有表单。页面同时显示“AI 生成使用知识”的运行设置，发布不会自动更改灰度。版本历史、回滚与撤销在下方折叠区。

```bash
bun run typecheck:web
bunx --no-install playwright install chromium --with-deps
MINA_POSTGRES_TEST_DATABASE_URL='postgres://test_user:test_password@localhost:5432/mina_test' \
  bunx --no-install playwright test -c playwright.knowledge.config.ts
```

该浏览器套件使用 3135/3136 端口与随机数据库 schema，关停后移除自身数据和临时原件，不更改已有业务表。认证身份为确定性测试夹具；外部身份供应商、真实对象存储部署及生产发布另行验证。

## 文件导入与平台费用（M3 当前能力）

在“来源”选择“上传来源文件”，填写库、来源和使用说明。支持 PDF、DOC/DOCX、TXT、Markdown，限制沿用现有文档解析器：8 MB、12 万文字字符、PDF 200 页。先保存并校验原件，再排队解析；任务详情展示真实单元进度，可取消或重试未完成单元。解析成功后核对来源文字和缺失章节，上传新文件版本需要当前来源 revision；不会覆盖旧版本。

原件位于 `platform/knowledge/uploads`，文件按字节哈希保存。上传成功但尚无任务引用的暂存对象当前保留；后续清理必须同时检查文档版本和任务输入引用，不能仅因“没有当前文档 head”而删除。平台原件不进入普通用户媒体回收表，通用媒体 sweep 不会清理该命名空间。当前保留历史来源与无引用暂存对象，不提供自动删除平台原件的入口。

用途模型可从“模型与用量 → 模型配置”或管理员 `/api/admin/knowledge/model-profiles` 及其 `/versions`、`/revoke` 子路径配置；密钥只写，使用现有 `MINA_SECRET_ENCRYPTION_KEYS` AES-GCM keyring。旧任务固定历史 profile/binding 版本；轮换不会改写历史，撤销阻止该版本的新发送。保存配置不调用供应商，实际连通性需通过有费用预算的真实任务另行验证。

平台调用由 `MINA_KNOWLEDGE_DAILY_BUDGET_USD`（默认 25 USD）和 `MINA_KNOWLEDGE_JOB_BUDGET_USD`（默认 5 USD）约束，每个模型版本另有 `maxCallUsd`。开始请求前以事务预留单次上限，已确认用量按配置费率计入；缺失用量保守估算，超时/断连保留 unknown 和费用占用。未知费用跨 UTC 日保留，不自动当零或再次发送；管理员可在“平台用量”核对供应商账单后，显式记录金额、依据和原因来调整占用。这是人工申报估算，不是已验证的供应商成功响应。测试仅使用受控供应商响应，未产生真实模型费用。

知识 worker 在应用启动时恢复队列，不依赖通用 scheduler 开关；后台并发池独立限制为 2，并共享供应商 admission。退出及热重载先停止领取、等待任务、必要时中止调用，随后沿现有生命周期关闭数据库。线上增强由环境与数据库灰度共同控制，默认关闭。

## 固定来源提取与候选修订（M3 当前接口）

管理员 `POST /api/admin/knowledge/imports` 指定 `documentVersionId`、`profileVersionId` 和 `expectedLatestBatch`（首次为 0）。同一批次重复提交返回同一个任务，不从当前文档或模型 head 偷换输入。后续新提取必须显式使用最新批次编号。按 `GET /imports/:id` 查看任务状态与窗口报告，`GET /imports/:id/candidates` 分页核对候选；这一组操作已接入来源与导入中的“候选整理”页面。

候选保存使用 `PATCH /imports/:id/candidates/:candidateId` 和 `expectedRevision`；原始模型结果保留。`/decision` 支持待处理、拒绝和需修改，需填写理由；`/accept` 原子生成实体或关系草稿，关系需要当前 `expectedGraphRevision` 且两端候选已经采纳。采纳不会自动审核通过或发布，已采纳候选不能再改写；内容调整通过条目或关系的新版本完成。

来源段落及邻接上下文按完整内容规划，超出配置输入上限时任务创建被拒绝。引用必须是固定 span 的真实子串。缺失引文、端点歧义、非法条件、未经证实的实测声明保留为待修订；缺失章节和模型经验是管理员核对信息，不是自动认证的知识。

重试先读取 `GET /jobs/:id/retry-preview`，`POST /jobs/:id/retry` 携带 `previewHash`；存在未知回执时还必须显式传入 `acknowledgePossibleDuplicateCost: true`。任务页面提供相同的预览与确认流程。`knowledge_job_items.call_generation` 保存模型请求代次：进程崩溃恢复不改变代次，明确确认的重提取才可能生成新请求。无效格式仅重提取失败窗口，已完成候选保持不变；回执未知的旧费用预留不因重试释放。迟到回执会使旧预览失效，重新预览后可直接复用完整响应。

`GET /usage`、`GET /usage/summary` 和 `GET /usage/:id` 返回费用元数据，不返回提示词、模型正文、密钥或内部发送 token。`POST /usage/:id/reconcile` 带 `expectedFingerprint`、`costUsd`、`reference` 和 `reason`；仅允许已发送且回执未知的记录。该操作及其后续修正均保留审计；人工核对不改变 unknown 响应状态，迟到的真实回执可覆盖估算金额而保留核对记录。对应字段及回执保护已包含在当前 schema 与触发器定义中。

### 候选整理

从“来源与导入”的原文版本启动候选提取：选择可用提取模型版本，先读取 `GET /api/admin/knowledge/imports/preview` 的固定分段计划和最大费用，再明确启动任务。只读预览不调用模型；任务执行仍受每日/单任务预算约束。

“候选整理”页按批次保留机器响应和人工修订。错误引文与未知 span 必须核对原文；新一轮提取建立新批次，不覆盖旧决定。可修改主知识库、模型范围、适用阶段与正文；原始响应只读保留。候选 CAS 冲突时先比较当前版本并显式确认，再提交本地合并稿。

先将条目候选接受为草稿，再处理关系。关系必须引用本批次已接受条目的确切版本，并通过全图校验。接受操作不会审核通过、发布或声称媒体实验已验证。已接受候选不可再修改；从对应草稿的固定版本链接继续内容编辑和审核。

### 只处理明确选中的批量整理

`POST /api/admin/knowledge/imports/:id/candidates/batch` 接收 `items: [{id, expectedRevision}]` 和一个 `change`：`edit` 修改主库/种类/阶段/模型范围，`decision` 保存拒绝、需修改或重新打开的理由，`accept_entities` 仅把条目候选转为草稿。单批最多 100 项，逐项返回成功或失败；不接受“当前筛选全部”这样的隐式选择。

跨页选择保留当时的修订号；成功项移出选择，冲突项不会自动更新为新修订。先打开候选核对，再重新选择和提交。更换批次或筛选会清空选择；未执行的批量参数可保存/放弃/继续编辑。替换阶段不删现有指令，无法兼容的项不写入；批量元数据修改也不代表已核对机器证据。


### 候选更新已有条目

在候选详情选择“更新已有条目”，核对内容/标题匹配建议，或按标题搜索同种类目标。匹配只作为整理提示，不会丢弃候选或调用模型计算相似度。先编辑候选得到需要的新正文，再比较已有版本与拟创建版本；明确选择保留旧证据并追加，或者仅使用候选证据。

`GET /imports/:id/candidates/:candidateId/matches` 返回候选修订号、匹配依据与字段差异。`POST /update-preview` 接收 `expectedRevision`、`targetEntityId`、`expectedTargetRevision` 和 `sourcePolicy: retain_existing | candidate_only`；响应含固定 `fingerprint` 和影响列表。`POST /update-existing` 携带相同请求及 fingerprint。任一关联修订变化返回 409，重新加载并核对预览后再提交。

成功后目标身份和主知识库保持一致，新版本为未经验证的草稿，候选标记已采纳。原审核、媒体观察、原关系端点和已固定发布保留在原版本；不能用旧审核为新内容背书。到关系列表重新核验需要更新的端点；待审候选关系将在采纳时使用新的确切版本。更新不调用模型、不扣管理员积分，也不自动审核或发布。


### 候选拆分与合并

在未采纳的条目候选详情使用“拆分候选”，或在列表明确选中 2–20 个条目候选后选择“合并选中候选”。拆分最多产生 10 个结果。先比较原候选并编辑每个结果的正文、阶段、条件及证据；结果编辑暂存在本地整理方案，“将此正文用于预览”不会单独写入数据库。

填写理由后预览。对每条受影响关系，明确选择拒绝，或选择保留待审并指定新起点/终点。与本次整理无关的端点保持原身份。自环、非法端点、未解决的关系证据和相同条件的重复关系会阻止提交；修正原关系或明确拒绝后再预览。不同条件的合法关系不会自动合并。

`POST /imports/:id/restructures/preview` 使用固定 `operationKey` UUID、`kind`、`sources: [{id, expectedRevision}]`、完整 `outputs`、显式 `relations` 和 `reason`。预览返回 `canApply`、具体阻断项和 `fingerprint`；`POST /imports/:id/restructures` 发送 `{request, fingerprint}`。成功记录可由 `GET /imports/:id/restructures/:operationId` 重读，同操作键和完全相同请求重传返回同一结果。复用操作键提交不同内容或使用过期修订会被拒绝。

原候选保留并标记为已被整理结果替代；不能将其重新打开，也不能修改或删除。新候选可通过来源链接追溯原候选，仍需整理、采纳及单独审核。CAS 冲突时本地结果保留，先加载并核对原候选的新修订，再重新选择关系映射。关闭未提交方案时选择继续编辑或明确放弃；整理动作不会因离页自动执行。

拆分或合并的新候选不继承原模型对旧条目的提取置信度；原分数仍可在来源候选中查看。人工整理不能替代新内容的审核或媒体观察。


## 已有实体合并

条目检查器的「合并已有条目」保留当前身份，支持并入最多 19 个同类活动条目。初始正文来自保留条目；管理员通过完整正文编辑器修订结果，选择合并所有别名/来源或仅使用明确编辑后的值。超过别名或来源上限时必须整理，不自动截断。

- `POST /api/admin/knowledge/entities/merge-preview`：传 operationKey、保留/并入身份及各 expectedRevision、正文、来源/别名策略、理由和逐条关系决定。返回正文差异所需原文、证据引文、精确端点版本、所有受影响运行关系/待审候选、沿革、依赖条目、发布/评测影响、完整图问题及 fingerprint。
- `POST /api/admin/knowledge/entities/merge`：传完整 request 与 fingerprint。相同 operationKey 和相同请求/预览可安全重发；不同请求复用 key 返回 409。版本、关系、候选或其他图写入变化均要求重新核对预览。
- 每条受影响的运行关系必须明确迁移或归档。迁移创建未审核的精确版本；端点稳定身份发生变化时创建新关系身份并归档原关系。不同条件的平行边保留；自环、规范化重复和完整依赖/分类环阻止提交。
- 每条受影响的待审关系候选必须明确换绑或拒绝。换绑在原导入批次建立一个已接受的引用候选，指向保留实体的新精确版本，随后改写待审关系端点。原已接受候选、模型原始响应和旧物化版本不改写；换绑后的关系仍待审核，不会自动采纳。被压成自环或重复的候选须显式处理。
- 保留实体创建新版本，验证级别回到 unverified，模型提取置信度为空；被并入身份记录 archived_at 与 merged_into_id。非概念实体生成 supersedes 沿革，允许指向归档身份及旧版本。概念合并通过合并指向和审计保留沿革，遵守 supersedes 的非概念端点约束。
- 所有写入在同一事务和平台图锁中完成，图 revision 只增加一次。旧发布成员、旧审核事件、评测版本和既有历史沿革保持不变。合并不表示新内容或关系已审核，不触发发布。
- 条目版本历史显示合并理由、操作者、时间及两侧精确版本链接。被并入条目仍可打开，其检查器提供保留条目链接；不会删除历史内容。

409 后，页面保留本地正文，要求加载当前身份版本并明确采纳这些 revisions，再逐条重新决定关系。响应丢失时用原 operationKey/request/fingerprint 重发读取同一结果，勿换新 key 猜测提交状态。该闭环使用专用测试 PostgreSQL 和实际 HTTP/浏览器验证，不涉及生产迁移或模型调用。


## 候选批量分类

在导入候选列表明确勾选非概念条目，选择「为所选条目分类」，从概念选择器选定一个现有概念的精确版本，填写分类理由及可选条件。一次最多 100 个固定候选 revisions；不对过滤结果中的未选项执行操作。

批量接口仍为 `POST /api/admin/knowledge/imports/:id/candidates/batch`，change.kind 为 `classify`；包含 operationKey、concept 的 entityId/versionId/expectedRevision、condition 和 reason。每个选中项独立提交，成功项返回 relationCandidateId 和 referenceCandidateId，失败项返回具体 code/message。前端保留失败选择及分类设置，成功项移出选择。

- 创建独立的 classified_as 关系候选，来源为 curator_assertion，保留原候选经验证的引文。原候选正文、revision、决定和模型响应不修改。
- 同一导入与概念精确版本复用一个只读引用候选；它仅指向已有概念版本，不创建新概念，不批准概念，也不创建运行关系。引用说明及精确版本链接可在候选详情查看。
- 关系候选保持 pending。管理员先接受源条目，再独立接受关系，得到仍需审核的关系版本。此时继续执行完整图校验、图 revision 和精确端点版本检查。
- 概念 revision/head 变化时返回冲突，必须重新选择当前概念。已有引用保持旧版本；若要替换过时分类，先显式拒绝旧关系候选，再建立新的分类候选，不自动覆盖。
- 同一源候选、稳定概念及规范化条件不允许重复分类；不同条件可并存。概念候选本身的层级使用 is_a，不通过该操作分类。
- 原候选有引用/临时身份问题，或来源/概念/主库已归档时，不创建任何分类产物。批量分类不能解除这些审核阻塞。
- 每个选中项以 operationKey、importId、candidateId 的确定性审计记录保存回执。响应丢失后同一请求重发返回原结果；同一个操作键改写输入会冲突。分类不增加 graph revision，也不发起平台模型调用。

## 提取受控概念目录

- 提取前可选择最多 50 个相关概念。每次请求携带完整所选概念目录，费用预览同时显示最大单次输入上界；输入过大时减少选择或使用足够输入容量的配置，系统不静默截断目录。
- 已选版本不会自动追随概念更新。启动冲突后检查新的费用预览，必要时再次选择该概念以固定其最新版本；旧任务则继续使用启动时的完整目录和精确版本。
- 批次详情中的“固定概念目录”展示任务实际使用的版本。模型生成的目录关系与其他关系一样必须核对引文并独立采纳/审核。候选列表中的“已有概念引用”只表示端点已解析，不表示创建或批准了一个新概念。
- 当前 worker 支持 extractor-v1、extractor-v2、extractor-v3。新任务使用 v3 的原文父段上下文；历史任务和回执不能改写成新版本输入，重试会按原提示和窗口继续。恢复过程不会因为新增目录功能而重复调用已取得回执的窗口。

## 长来源段落与解析版本

新文件导入使用 `knowledge-segments-v2`。长句没有句界、完整表格或代码示例超过 4000 码点时，证据 span 可以超过优先长度，以保留原文。提取预览会检查完整 span 和邻接上下文能否进入模型输入；超预算时选择容量足够的配置或在来源层面明确整理新版本，不要通过删除例外或截断引用绕过检查。

历史任务仍使用其固定的 `knowledge-segments-v1` 切分行为，既有来源和候选不被重写；要采用新切分规则，应明确创建新来源版本。

## 原文段落手工建条目和重复文件

在来源中选择需要的历史版本，点击段落下的“从此段落创建条目”。确认原文证据、正文、适用范围和阶段指令后保存；条目仍需独立审核和发布。切换原文或离页时可以继续编辑、放弃或保存草稿。

上传文件后会检查完全相同的原始字节，匹配范围为已解析完成的全部来源版本，分页展示每份原文最近的匹配版本。匹配不意味着出处相同，也不代表当前 head 的文件相同。使用新标签页的精确版本链接核对出处，可保持为独立来源，或明确选择“关联为此原文的新版本”。已填写的元数据不会被匹配来源覆盖。

如果所选原文在上传前被他人更新，上传会返回修订冲突并保留文件和表单。核对展示的最新原文后继续；解析入队后仍会再次检查修订号，如果此时再有并发修改，任务明确失败且不写半成品。归档来源或归档库不能新增版本。预览没有存储或模型费用副作用，真正上传仍保存原件并执行解析。

## 原文对照整理

打开候选批次，选择“原文对照整理”。左侧是固定原文版本及段落目录，中间是候选，右侧是详情和编辑。选择原文段落后只显示引用该段的候选，可通过“显示全部候选”解除筛选。选择候选会定位其证据并高亮逐字引文，带问题的候选继续显示具体问题。

可直接从所选原文段落创建手工条目，也可修订或采纳已有候选。修改未保存时，切换段落、候选或离开页面会提示处理草稿；缩放到窄屏不会重建表单。需要批量分类、修改或合并时，返回候选列表继续操作。


## 构建、实验与发布操作

1. 审核准确的条目和关系版本；在“发布版本”创建候选，选择库、条目、关系和 embedding 配置的准确版本。强依赖/冲突关系及两端须完整包含；后台不会自动把已选择版本升级为 head。
2. 构建索引，打开真实后台任务查看进度。失败/取消先检查报告和用量，只重试未完成单元；有未知回执时核对可能的重复费用。全量/增量构建都可复用准确空间和文本 hash 对应的已有向量。
3. 打开“检索实验室”，选择完成的 release/build；填写实际模型、时长、台词、参考绑定等事实，不知道的保持未知。可同时对比两个版本。分镜会按明确的场景标题分组，并保留原文范围。
4. 保存并选择准确的评测样例版本，启动后台评测。样例后续编辑不改变已排队任务。新一次“运行所选样例”允许重测同一 suite，旧记录保留。检查 Recall@20、禁用命中、降级和人工复核要求；索引完整性报告不能替代内容质量评测。
5. 在版本详情核对固定清单、只读图、报告和评测后发布，填写原因。服务端比较 active pointer revision、准确 build/report hash 与就绪状态。发生 409 时关闭对话框、查看当前发布后重新操作；不自动覆盖另一位管理员的发布。

**暂停、回滚和撤销含义不同：**

- 暂停：在“生产增强设置”关闭总开关或某阶段，影响新绑定；已有运行继续其原发布和阶段快照。
- 回滚：选择曾发布、未撤销且完整可用的历史版本，核对报告后回滚。新任务切换，进行中的任务不切版本。
- 紧急撤销：不可恢复，阻止该发布的在途任务继续发送知识；若它当前生效则清空 active 指针。修复后创建新的候选版本。

个人提示词包和个人凭据默认跳过知识，不改变原来的凭据路由。不要通过修改用户输入或换用平台凭据来绕过跳过策略。平台总外发限制仍在每次物理发送前检查。

## 监控与故障处置

发布页“运行检查”以及管理员 `GET /api/admin/knowledge/health` 返回：active/build 一致性、排队数、最老排队年龄、到期租约、24 小时失败构建、检索总数/降级/空增强和 P95。检索统计包含实验室/评测，不能直接当作线上用户流量占比。详情和用量端点均为管理员权限，响应禁缓存；指标不包含原文、提示词和密钥。

应用结构化日志提供 stage、reason、duration 和新增上下文量；索引/提取失败日志只给稳定错误码与 job ID。平台费用和未知回执在“模型与用量”检查。自行接入现有监控系统时，可用持续的队列积压、降级比例上升、构建失败或指针不一致触发告警；本轮没有连接外部通知渠道。

| 现象 | 操作 |
| --- | --- |
| 队列长时间不动 | 查看 job/lease 与 worker 生命周期；恢复后保持原 generation 领取过期租约，不能手动把已完成单元清空 |
| embedding 超时/错维度 | 检查准确 profile、space、额度和用量；线上降级为空增强，构建保持失败；更换模型须新 profile/新 space/新构建 |
| 召回下降 | 固定同一 facts 与两个发布进行实验室对比，运行同一 caseVersionIds；暂停扩大灰度并回滚到已核对版本 |
| 未知回执费用 | 保留预算占用，用供应商账单核对；有依据后在后台记录费用与说明，不写成零成本或伪造成功 |
| 在途内容必须停止 | 撤销对应 release；仅暂停灰度不能撤销已有绑定 |
| 索引/快照不一致 | 停止新增强，恢复完整备份并核对 manifest/build/context hash，不能仅改 active 指针凑齐状态 |

## 备份和恢复

生产备份包含 **整个 Mina 数据库**、`platform/knowledge/uploads` 原件与版本副本、解密历史用途模型所需的加密 keyring。知识表引用用户运行和 trace，生产恢复不应只抽取几张知识表。keyring 单独保存在现有密钥管理系统，不写进日志、仓库或内容导出。

下列命令面向已配置的备份目标和**单独准备的空恢复库**；目标库应先具备相同或兼容的 vector 扩展及应用运行角色。生产备份和恢复不是本次会话已执行的操作。

```bash
pg_dump --dbname="$MINA_DATABASE_URL" --format=custom --no-owner --no-acl --file=mina-backup.dump
pg_restore --dbname="$MINA_RESTORE_DATABASE_URL" --single-transaction --exit-on-error --no-owner --no-acl mina-backup.dump
```

命令使用 PostgreSQL 16 官方 [SQL dump 说明](https://www.postgresql.org/docs/16/backup-dump.html) 与 [pg_restore](https://www.postgresql.org/docs/16/app-pgrestore.html)。恢复后由部署账户配置应用角色权限，不把 `--no-acl` 当作权限已经恢复。

恢复顺序：停止新流量并 drain worker → 恢复数据库和原件命名空间 → 恢复加密 keyring → 执行知识扩展检查并同步当前规则 → 核对 active release/build、manifest/report hash、snapshot hash 与原件 hash → 在实验室复测准确样例版本 → 管理员小流量 → 逐阶段扩大灰度。不要执行 destructive down migration 或删除历史版本；默认保留未引用暂存对象，人工清理也必须检查文档版本及所有任务输入引用。

2026-09-29 本地演练实际使用 PostgreSQL `pg_dump`/`psql`，恢复至新的随机隔离 schema；全部发布 hash、上下文正文/hash、触发器数量和不可变校验通过。它证明数据库恢复路径，**没有验证生产 S3、跨区域恢复或外部密钥管理系统**。

## 性能与上线前复核

独立性能命令：

```bash
MINA_KNOWLEDGE_BENCHMARK=1 NODE_ENV=test MINA_OFFLINE_TEST=true bun test apps/api/src/modules/knowledge/knowledge-publication.integration.test.ts --test-name-pattern '10,000 indexed'
```

需要 `MINA_POSTGRES_TEST_DATABASE_URL` 指向可清理的测试库。夹具建在随机 schema 并清理，报告写入 `/tmp/mina-knowledge-validation/performance.json`。本次 10,000 独立投影、10,000 个 768 维合成向量，热查询 P95 499 ms，满足当前 800 ms 目标；无 HNSW。冷目录、真实模型网络延迟、复杂实际关系密度及更大规模应在目标环境另测。

首发顺序：保持开关关闭 → 准备真实来源和至少 60 个人工样例（每阶段至少 20）→ 构建/实验室/文字对照 → 部署环境连通与原件恢复抽查 → 管理员视频灰度 → 图片/分镜/修订灰度 → 媒体人工观察与扩大流量。实际媒体质量单独记录，不能用“索引构建成功”替代。
