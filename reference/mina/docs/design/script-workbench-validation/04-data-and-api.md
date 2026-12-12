# 04 · 数据、契约与接口

## 1. 数据组织原则

沿用 route → service → repository → database。扩展点仍在 screenwriting 领域，复用账号认证、OperationGuard、凭据绑定、用量 trace、diff 和事件通知。

以下表名/接口是本方案目标，实际实现以代码为准。数据库结构统一维护在 `apps/api/src/db/schema.ts`，领域类型在 `packages/contracts/src/modules/screenwriting`。2026-09-06 按用户要求删除独立增量 SQL 和执行器；开发阶段使用 `db:push` 或 `db:reset:push`，不维护第二份手写建表 SQL。发布流程见 [08](08-implementation-plan.md)。

## 2. Playbook v2

新增版本化结构：

- `ScriptPlaybookSnapshot.schemaVersion: 2`、`validationEngineVersion`、`parserVersion`。
- snapshot 包含本次引用的完整 `ruleRevisions`；所有绑定 pin revision。
- `PlaybookStage.validation = { bindings, settings }`；阶段数据库新增 validation JSON 字段。
- `PlaybookStep` 支持 `auto_if_ready`、消费者能力/产物读取声明和 `producesArtifacts`。
- step 模型响应增加受声明约束的 `artifacts[]`；三类正文规划各有 schemaVersion 和输入引用，不复用无类型 report 作为数据源。
- 模块新增 `recommendedChecks`（规则引用/推荐参数，不是执行绑定）；旧 validators/params 保留兼容读取。
- `ScriptStepRun` 增加 generationRoundId、inputSnapshotHash、validationRunId 和 validationConfigRevisionId。

客户端修改模块推荐不会默默更新已存在的阶段绑定。模块页面新增检查时明确保存到所属阶段；涉及多个步骤的绑定修改由一个服务端事务完成。旧模块保存请求不得把 v2 阶段检查清空。

已实现的方法导出使用 `mina.script-playbook.v2`，携带实际引用的账号规则修订，并保留禁用模块。导入继续读取 v1；v2 的账号规则必须由文件完整提供，在目标账号生成新规则ID并重映射绑定，固定修订号与参数，不访问来源账号。整份方法先解析/编译后，一次账号事务保存规则、模块和阶段；自定义模块与阶段不受逐项保存顺序限制。复制方法和普通配置写入也共用账号锁，阶段说明编辑保留已有检查配置。

导入预览返回阶段/模块/新建规则数及错误说明，不写业务数据；界面展示后才能执行导入。执行重复相同的校验，不信任客户端预览。当前预览不预分配最终ID：执行时为每个源规则创建目标账号新身份。运行配置修订与阶段快照都计入规则引用清单，作为固定历史保留；归档不删除其定义，也不阻止只读试检查。新方法绑定及运行中新增规则的活动状态仍在账号锁内检查。

### 2.1 示例：一个绑定

```json
{
  "id": "binding_synopsis_length",
  "ruleRef": { "ruleId": "builtin.synopsis.length", "revision": 1 },
  "target": {
    "artifact": "document",
    "docType": "synopsis_package",
    "sectionIds": ["sec_synopsis"],
    "scope": "stage",
    "projection": "section.body"
  },
  "when": ["after_write", "before_finalize"],
  "params": { "min": 500, "max": 900, "unit": "non_whitespace_code_points" },
  "effect": "advisory",
  "repair": "none",
  "enabled": true,
  "addedFromModuleKey": "M10"
}
```

## 3. 新增持久实体

可以按批次增加表，不要求第一批全部上线。内置规则来源仍是代码包中的清单；账号规则才需要账号规则表。规则 revision 被解析进运行快照后不依赖实时账号列表。

| 表 | 关键字段 | 唯一性/索引与用途 |
|---|---|---|
| script_validation_rules | id、account_id、kind、status、current_revision、deleted_at | 账号隔离；当前目录与软删除 |
| script_validation_rule_revisions | id、account_id、rule_id、revision、definition、definition_hash、authored_by | unique(rule_id,revision)；不可变定义，归档不级联删除 |
| script_validation_configs | id、account_id、stage_run_id、parent_id、revision、resolved_config、fingerprint、actor、reason | unique(stage_run_id,revision)；当前运行采用的完整检查配置 |
| script_generation_rounds | id、account_id、stage_run_id、step、cursor、request_id、input_hash、budget、deadline、status | unique(account_id,request_id)；跨刷新/重启预算与幂等 |
| script_validation_runs | id、account_id、stage_run_id?、step_run_id?、config_id?、when、input_snapshot、input_hash、results、decision、mode、created_at | 历史结果，mode=active/shadow；按 stage_run/step_run/time 检索 |
| script_validation_resolutions | id、account_id、validation_run_id、finding_id、action、rule_ref、artifact_hash、dependency_hash、config_hash、actor、reason | 接受/撤销记录不可变追加；按结果/当前哈希找有效接受 |
| script_checkpoints | id、account_id、stage_run_id、step_run_id?、cursor、before_versions、after_versions、artifact_revisions、resume_state、baseline、created_at | 唯一提交 step run；基线独立键；按阶段/游标排序 |
| script_rollback_previews | id、account_id、stage_run_id、user_id、fingerprint、preview、expires_at | 10分钟有效的完整回退预览，账户/操作者绑定，过期索引；执行后请求回执单独持久化 |
| script_step_artifacts | id、account_id、stage_run_id、step_run_id、key、cursor、revision、content、content_hash、input_refs、status | proposed/confirmed/superseded；按 key/cursor/谱系检索，禁止无条件取全局最新 |
| script_review_jobs | id、account_id、script_id、stage_run_id?、request_id、input_snapshot、input_hash、rule_refs、status、lease_owner、lease_token、lease_until、credential_binding、usage、error | durable AI 任务；requestId 幂等；按状态/lease 排队和恢复 |
| script_review_findings | id、account_id、job_id、rule_ref、artifact_ref、evidence、reason、suggestions、status | 建议与反馈；可验证证据，稿件变更后 stale |

`script_validation_runs.input_snapshot` 保存准确的目标/依赖引用、哈希、规则与解析版本。已提交文档可引用不可变 document versions；未提交候选或可编辑提案必须保存不可变候选字节/内容寻址快照，不能只保存会变化的 proposalId。AI job 同样冻结必要输入，避免队列开始时读到新稿件。

检查点实际采用 `record` JSON 保存不可变快照，账户/阶段/sequence/stepRunId/parentId 保留关系列。阶段和步骤有复合归属外键，parent 与 stage head 的循环复合外键均在 `schema.ts` 定义，由 Drizzle 建表时安装。检查点元信息通过 `checkpointHeadId` 返回，读取接口提供 headId 与阶段历史，恢复时须验证当前分支及游标，不能仅按 sequence 找一个旧版本。

### 3.1 扩展已有表

`script_stage_runs` 新增 execution_version（legacy/v2）、state_revision、active_validation_config_id、generation_round_id、pause_reason。repair budget 以 round 表为准，stage 只返回投影，避免两套可变计数。

`script_step_runs` 新增 generation_round_id、validation_run_id、input_snapshot_hash、config_id。v2 执行领取唯一性使用轮次+attempt；保留旧唯一约束兼容旧运行。任何单一 stage run 同时只允许一个创作生成 owner，不能因换 round 获得第二个并发调用。

`script_document_proposals` 增加 revision 或等效 expected hash，服务端对编辑/决策更新做 CAS。`script_playbooks` 增加配置 revision，用于包含模块/阶段/绑定的原子编辑，避免现有 updatedAt 粒度不够导致覆盖。

`script_llm_traces` 及用量关联增加 reviewJobId（具体既有 trace schema 在实施时同步）；不能伪造 stepRunId 以塞入评审任务。沿用凭据版本与 account 复合归属约束。

### 3.2 数据约束

所有账户实体在 repository 方法中要求 accountId；跨表关联验证同账户，必要时建立复合外键。rule revision、文档版本、检查、checkpoint、接受记录不得因目录项软删除而级联消失。检查/评审缓存必须包含 accountId、规则/算子/配置版本、locale、全部相关输入哈希。

当前绑定采用 JSON 存储时，references API 在账号范围展开阶段 binding 与 legacy module 引用；按账号分页扫描。第一版不建立另一份可变引用事实源。需要物理清理时同时扫描运行 snapshot、配置修订和保留版本；首轮不做物理删除。

## 4. API 设计

以下路径均以 `/api` 为共同前缀，handler 集中注册于 screenwriting routes 或同领域拆分的 routes。

### 4.1 目录与账号规则

| 方法与路径 | 行为 |
|---|---|
| GET /script-checks/catalog | 系统检查与内置/账号规则的本地化描述、参数 schema、能力、默认策略 |
| GET /script-rules | 当前账号规则列表，支持状态/类型/搜索 |
| POST /script-rules | 创建 draft 或校验通过的 active rule revision |
| GET /script-rules/:ruleId | 规则、当前修订、历史修订摘要 |
| POST /script-rules/:ruleId/revisions | expectedRevision + 新定义，新增修订，返回差异 |
| GET /script-rules/:ruleId/references | 当前方法、运行配置、历史引用分类 |
| POST /script-rules/:ruleId/retire | 默认阻止有活跃方法绑定的归档；显式 detach 操作原子解除所选绑定并归档 |
| DELETE /script-rules/:ruleId | 产品删除：软删除/归档；有未处理引用返回409，不物理删修订 |

保留 GET /script-validators 返回旧描述供 legacy 客户端使用；v2 界面改用新目录。服务端不会通过旧接口暴露新规则为“具有 block 能力的 LLM validator”。

### 4.2 编排与试检查

| 方法与路径 | 行为 |
|---|---|
| POST /script-playbooks/:id/validation/preview | 接收待保存的模块/阶段/规则配置，返回 effective bindings、适用性、依赖和冲突，不写库 |
| PUT /script-playbooks/:id/validation | expectedPlaybookRevision + 阶段绑定变更，原子保存 |
| POST /script-playbooks/:id/checks/dry-run | 对明确目标和关联资料执行确定性检查；允许使用未保存配置 |
| POST /script-playbooks/:id/reviews/preview | 可选付费试评审，创建 review job；界面单独动作，不与本地试检查混用 |
| POST /script-playbooks/import/preview | 解析 v1/v2、规则 ID 重映射、未知算子与依赖诊断，无部分写入 |

现有模块 dry-run 保留兼容；新版本不按模块编号猜 docType，不回传 JSON 字符串作为唯一产品结果。若缺资料，返回 needs_input 与字段说明。目录参数 schema、preview 和执行共享解析器。

### 4.3 当前运行、人工处理、回退

| 方法与路径 | 行为 |
|---|---|
| POST /scripts/:id/stages/:stage/revalidate | expectedStateRevision、候选引用、requestId；仅重验当前稿件 |
| GET /scripts/:id/stages/:stage/artifacts | 当前游标有效规划、待审候选和历史修订摘要 |
| PATCH /scripts/:id/stages/:stage/artifacts/:artifactId | 保存当前待审规划的新修订，expectedRevision + expectedStateRevision + requestId；返回新产物与保存时的阶段版本，旧检查立即失效 |
| GET /scripts/:id/stages/:stage/checks | 当前有效结果、旧结果摘要、配置修订和 allowedActions |
| POST /scripts/:id/stages/:stage/check-resolutions | 指定 findingIds 和 accepts，校验稿件/依赖哈希，保存接受或撤销 |
| POST /scripts/:id/stages/:stage/validation-config/preview | 对比当前运行与候选检查配置，返回影响 |
| POST /scripts/:id/stages/:stage/validation-config | CAS 追加配置修订并重验；不换模块/步骤/正文 |
| POST /scripts/:id/stages/:stage/reopen/preview | guard + 重开目标；返回精确影响及fingerprint，不写业务数据 |
| GET /scripts/:id/stages/:stage/checkpoints | 阶段历史及当前 headId，含不可恢复的旧分支；实际恢复资格由预览校验 |
| POST /scripts/:id/stages/:stage/rollback/preview | checkpointId + expectedStateRevision + requestId；预览文档差异、规划/待审稿、分集信息、共享文档冲突及下游影响 |
| POST /scripts/:id/stages/:stage/rollback | previewToken + expectedStateRevision + requestId + acknowledgeManualChanges；服务端重新验证并原子恢复 |

reopen执行还必须携带服务端预览返回的previewFingerprint，在控制事务中重算并拒绝旧影响范围；预览无额外持久实体。advance和reopen现在强制携带expectedStateRevision、expectedPendingStepRunId（无待审稿时显式null）及requestId；包含文档恢复时还要求expectedDocumentVersion。接受review问题仍走独立的版本化resolution接口，不通过confirm携带任意忽略标记。previewToken只是服务端已存预览的引用，不替代执行时版本校验。advance rollback保留单文档语义，完整检查点恢复使用专用接口。

完整回退及阶段控制操作都使用 `script_configuration_requests` 保存账户内幂等回执。完整回退预览后的文档版本/字节、规划草稿/引用、待审稿、分集信息或阶段状态变化返回409；旧预览不能覆盖新改动。执行响应返回恢复后的stageRun、checkpoint、文档和规划。请求成功后，响应丢失可使用同一请求重放，原结果的回放不受预览过期影响。单文档入口通过已有文档历史生成差异并携带状态/文档版本guard，不使用完整检查点token；过期预览的定期清理尚需纳入数据生命周期维护。

已确认规划不可直接 PATCH 覆盖：从对应检查点重开形成新候选与新修订，后续产物沿依赖链失效。规划确认复用 step checkpoint 提交，不另设绕过阶段状态的 confirm 接口。文档协议 v2 的结构块、RhythmPlan 与三份执行规划 schema 见 [07](07-method-upgrade.md)。

规划编辑接口允许保存未完成的字段。合法完整内容存入 `value`；不完整的当前草稿另存 `draftContent`，保留上一份完整 `value` 作为历史基底。所有检查和展示优先采用当前草稿，不能拿旧值代替当前内容通过检查；带 `draftContent` 的产物禁止确认。每次编辑生成新 ID 和槽位修订，记录 `parentArtifactId`、作者，旧产物置为 superseded。规划编辑也拦截站内跳转与浏览器历史返回：未保存时需明确放弃，取消保留本地字段；保存/重验进行中等待完成后再离开。

界面的“保存草稿并检查”先调用 PATCH，再以返回的阶段版本调用 `/checks/revalidate`，两个请求均不调用模型。这样重验失败也不会丢失已保存的草稿；界面分别告知保存与检查结果，并保留冲突时的本地编辑。PATCH 的幂等响应固定为保存时结果，不被后续重验改写。

### 4.4 AI 任务与反馈

| 方法与路径 | 行为 |
|---|---|
| POST /scripts/:id/reviews | 稿件快照、规则引用、requestId，返回202与jobId |
| GET /scripts/:id/reviews/:jobId | 排队/运行/完成/失败/过期状态与建议 |
| POST /scripts/:id/reviews/:jobId/cancel | 幂等取消，已完成则返回完成状态 |
| POST /scripts/:id/reviews/:jobId/feedback | 有帮助/误判/资料不足/已采纳，记录具体 finding |

点击“按建议修改”使用现有 revise/run-step 意图通道，明确传入用户选中的建议；评审接口自身不能写正文。

## 5. 输入与响应约定

所有修改请求均有 requestId 和对应 expected revision；重复 requestId+payload 返回同结果，不同 payload 返回409。新 UI 不传自定义 severity 让后端相信，只传规则绑定可编辑的策略。系统检查和 LLM 限制由服务端校验。

结果响应至少包含：检查状态、可读规则信息、实际/期望、定位、适用/缺资料原因、有效参数、检查时机、流程影响、当前 allowedActions、input/config fingerprints、stale 标记。客户端通过本地化 message key 和结构化位置渲染，不用异常英文字符串做业务判断。

## 6. 错误码

| 错误码 | 状态码 | 用户恢复动作 |
|---|---|---|
| SCRIPT_CHECK_CONFIG_INVALID | 400 | 修改参数/目标/冲突绑定 |
| SCRIPT_CHECK_VERSION_UNAVAILABLE | 409 | 采用受支持的规则版本；保留当前稿件 |
| SCRIPT_CHECK_IN_USE | 409 | 查看引用并解除 |
| SCRIPT_CHECK_NOT_APPLICABLE | 400 | 选择兼容目标；执行结果中的不适用不是HTTP错误 |
| SCRIPT_VALIDATION_STALE | 409 | 重验当前稿件 |
| SCRIPT_REQUIRED_CHECK_FAILED | 422 | 编辑必需数据或回退 |
| SCRIPT_REVIEW_REQUIRED | 409 | 处理 review 结果或明确接受 |
| SCRIPT_STAGE_REVISION_CONFLICT | 409 | 刷新当前状态，不重复提交 |
| SCRIPT_ROLLBACK_DEPENDENCY_CONFLICT | 409 | 查看受影响文档，通过对应重开流程处理 |
| SCRIPT_REVIEW_INPUT_MISSING | 400 | 补齐评审资料 |
| SCRIPT_REVIEW_UNAVAILABLE | 503 | 可选评审稍后重试，稿件仍可用 |

延续认证/资源不存在等既有错误。未知规则在预检阶段报告，不由 `runScriptValidators` 抛裸 Error 后误映射为模型未配置。

## 7. 事件

新增或扩展：`validation.completed`、`validation.config_changed`、`validation.resolved`、`repair.stopped`、`checkpoint.committed`、`checkpoint.rolled_back`、`review.queued/started/completed/failed/cancelled`、`artifact.confirmed/superseded`。

事件包含 stageRunId、stepRunId?、generationRoundId?、validationRunId?、reviewJobId?、stateRevision 和可安全显示的摘要。全文、模型 prompt 和大段证据按需从账号鉴权接口获取。每个持久操作与事件在同一事务记录，现有 WebSocket/SSE 传输按事件序号去重重放。

旧 violation 记录作为历史读取投影保留；v2 检查和 AI 建议不回填到会驱动旧状态机的 violations 数组。删除规则保留老消息可读的显示快照，不要求每次历史渲染都查询仍在目录中的规则。
