# 02 — 数据模型与共享契约

[返回总览](./README.md)

## 1. 存储与版本原则

沿用 PostgreSQL、Drizzle 和现有对象存储。以下是目标 schema 规范，实际迁移在实施阶段编写。主键与仓库现有 ID 生成方式保持一致；时间使用 `timestamptz`，枚举使用契约校验加数据库 CHECK，内容 hash 统一 SHA-256。

- 稳定身份表可修改 head 指针、归档标记及乐观锁 revision。
- 正文、关系、模型配置、检索策略的版本行不可原地修改。每次有效保存生成新版本；相同 hash 不重复创建。
- 审核结果使用追加事件记录，最新状态可物化以加速查询；审核作用于精确版本。
- 生产发布固定成员，不使用“查询每个实体最新版本”来还原旧发布。
- 图布局、查询偏好、任务进度不属于知识正文版本。

## 2. 来源与知识表

| 表名 | 关键字段 | 约束及用途 |
| --- | --- | --- |
| `knowledge_bases` | id, key, head_version_id, revision, archived_at, created_by | key 唯一；平台所有，不含 owner_account_id |
| `knowledge_base_versions` | id, base_id, version, name, description, routing_summary, enabled_stages, config_json, content_hash | `(base_id,version)` 唯一；路由描述也必须可追溯 |
| `knowledge_documents` | id, base_id, title, head_version_id, revision, archived_at | 文档稳定身份 |
| `knowledge_document_versions` | id, document_id, version, object_key, original_hash, extracted_text, text_hash, parser_version, source_metadata | 文件和提取文本不可变；source_metadata 含作者、声明日期、来源及使用说明 |
| `knowledge_source_spans` | id, document_version_id, ordinal, heading_path, char_start, char_end, page_start, page_end, quote, quote_hash | offset 以提取文本的 Unicode code point 为单位；`[start,end)`；页码允许空 |
| `knowledge_entities` | id, primary_base_id, kind, head_version_id, revision, archived_at, merged_into_id | kind 稳定；迁移种类需显式操作；合并不删除历史 |
| `knowledge_entity_versions` | id, entity_id, version, title, aliases, summary, content_json, applicability_json, strength, provenance_kind, extractor_confidence, validation_metadata, content_hash | `(entity_id,version)` 唯一；验证声明含级别/模型/证据引用；JSON 按版本化契约校验 |
| `knowledge_projections` | id, entity_version_id, stage, slot, text, applicability_json, content_hash, token_estimate | `(entity_version_id,stage,slot)` 唯一；如视觉/声音两个 slot |
| `knowledge_entity_sources` | entity_version_id, span_id, role | 关联原始支持、反例或补充来源；复合唯一键 |
| `knowledge_imports` | id, document_version_id, job_id, extraction_profile_version_id, state, candidate_batch, created_by | 一次导入/再提取批次；原文固定，人工整理进度单独保存 |
| `knowledge_import_candidates` | id, import_id, kind, temporary_key, proposed_entity_id?, payload_json, source_span_ids, decision, materialized_entity_version_id?, materialized_relation_version_id?, revision | kind=entity/relation；两个 materialized 字段按种类最多一个有值，并有真实外键；临时端点接受时映射真实 ID |

`document_version` 必须先完成真实文件落库和可读性检查再进入解析。纯粘贴文本也创建原始对象及版本。来源中声明的整理日期与 `imported_at` 分开，不能按标题中的日期自动推断新旧权威。

若复用的文档解析器只能返回合并文本，第一版以稳定字符位置和标题路径定位；页码未知就不显示页码。不要从字符串估算出伪造页号。将来增强 parser 时生成新的文档版本或新的派生解析版本，不悄悄改变已有 span。

## 3. 关系、审核及视图表

| 表名 | 关键字段 | 约束及用途 |
| --- | --- | --- |
| `knowledge_relations` | id, type, from_entity_id, to_entity_id, head_version_id, revision, archived_at | 稳定关系身份；冲突关系端点排序归一化 |
| `knowledge_relation_versions` | id, relation_id, version, from_version_id, to_version_id, condition_json, condition_hash, rationale, origin, extractor_confidence, content_hash | 端点版本必须属于对应实体；完全重复关系按类型+实体对+条件 hash 检查 |
| `knowledge_relation_evidence` | relation_version_id, span_id, evidence_kind, note | 原文支持或管理员推断；不能用空引用冒充来源 |
| `knowledge_review_events` | id, entity_version_id?, relation_version_id?, decision, reviewer_id, reason, created_at | 两个目标恰有一个非空；`approve/reject/request_changes/withdraw` |
| `knowledge_audit_events` | id, actor_id, action, target_type, target_id, before_hash, after_hash, request_id, created_at | 记录合并、归档、发布、设置及批量操作；受限元数据 |
| `knowledge_graph_state` | namespace, revision | 单例工作图 revision；图语义修改递增，用于校验和并发 fence |
| `knowledge_graph_views` | id, admin_id, name, filter_json, pinned_positions, collapsed_ids, viewport, revision | 管理员个人视图偏好；不参与检索发布 |

关系端点采用复合外键或等效事务校验确保 `from_version.entity_id = from_entity_id`。外键约束不能仅检查“两个 ID 都存在”。所有正文和关系删除默认逻辑归档，历史成员及来源通过 RESTRICT 保留。

## 4. 配置、发布和索引表

| 表名 | 关键字段 | 约束及用途 |
| --- | --- | --- |
| `knowledge_model_profiles` | id, purpose, head_version_id, revision, retired_at | purpose 为 extraction / embedding / reranking / planning |
| `knowledge_model_profile_versions` | id, profile_id, provider, model, dimensions?, distance?, endpoint_policy_id, encrypted_binding_version_id, parameters, config_hash | 配置不可变；密钥不放明文；embedding 空间由完整配置指纹确定 |
| `knowledge_platform_bindings` | id, label, head_version_id, retired_at, revision | 知识用途平台凭据逻辑身份，受总出站策略控制 |
| `knowledge_platform_binding_versions` | id, binding_id, encrypted_secret, encryption_key_version, endpoint_config, created_at, revoked_at | 复用 SecretBox；不可变密钥/端点配置，撤销状态单独维护 |
| `knowledge_embedding_spaces` | id, fingerprint, provider, model_revision, dimensions, distance, normalization, input_format_version | fingerprint 唯一；prefix/instruction 等会影响向量的配置也计入 fingerprint |
| `knowledge_policy_versions` | id, version, routing_json, ranking_json, budgets_json, source_policy_json, evaluator_version, config_hash | 一次发布选择一个策略版本；外部紧急关闭开关独立 |
| `knowledge_runtime_settings` | singleton_key, enabled, enabled_stages, rollout_json, revision, updated_by | 只控制运行准入/灰度；内容与检索算法仍由发布的 policy 决定 |
| `knowledge_releases` | id, sequence, parent_id, status, revision, manifest_hash, policy_version_id, created_by, created_at, first_activated_at, revoked_at | `draft/building/ready/failed/retired/revoked`；当前是否生效由指针计算 |
| `knowledge_release_bases` | release_id, base_id, base_version_id | 固定名称、路由说明及库配置 |
| `knowledge_release_entities` | release_id, entity_id, entity_version_id | `(release_id,entity_id)` 唯一 |
| `knowledge_release_relations` | release_id, relation_id, relation_version_id | 只包含运行关系；端点版本必须与同发布成员一致 |
| `knowledge_index_builds` | id, release_id, status, embedding_profile_version_id, embedding_space_id, projection_version, tokenizer_version, build_spec_hash, manifest_hash, counts, report_json, report_hash | `queued/running/succeeded/failed/canceled`；内容指纹固定 |
| `knowledge_search_units` | id, build_id, entity_version_id, projection_id, stage, slot, search_text, tokens, embedding_id, content_hash | 同一 build+projection 唯一；只索引审核且属于 manifest 的投影 |
| `knowledge_embeddings` | id, space_id, dimensions, input_hash, vector, created_at | `(space_id,input_hash)` 唯一；同维数不同模型仍是不同空间 |
| `knowledge_active_release` | singleton_key, release_id, build_id, revision, activated_by, activated_at | 只有一条 platform 指针；更新必须 CAS |
| `knowledge_release_events` | id, release_id, action, expected_pointer_revision, operator_id, reason, report_hash, created_at | 激活、回滚、撤销等历史；可重复激活旧 release |

发布清单包含所有跨库依赖，采用全平台原子发布。一期不让五个库分别维护独立生产指针，否则跨库规则容易混用版本。界面允许按库组织“本次变更”，后台仍生成完整 manifest，未变化的成员沿用父发布版本。

审核通过的版本不能原地改成别的内容。撤销审核影响下一次发布，并通知当前发布受影响；需要立即停止使用时显式 revoke 发布或关闭增强。不要让审核表的一次变化悄悄改变固定发布的检索结果。

### 4.1 向量与关键词的具体选择

第一版：`vector` 不固定维度，配合 `space_id + dimensions` 做隔离，使用过滤后的精确余弦检索。配置连通性测试必须验证真实返回维度、数值有效、非零向量、输入限制及中文适用性。最大维度依据部署扩展能力校验，不默认所有供应商输出都能索引。

达到性能瓶颈再为已批准 embedding space 建立部分表达式 HNSW 索引。相应维度必须符合该索引类型限制；切换半精度或降维是新空间、新评测，不能偷偷截向量。近似检索在过滤后可能返回不足，需要扩大扫描或精确补查。[pgvector 官方说明](https://github.com/pgvector/pgvector#filtering)

初始 lexical 算法由应用侧稳定实现：中文连续字符生成二元词片段，加受控概念别名词典；英文技术词按归一化 token，保留模型名和 `85mm` 等专业词。保存 `tokens text[]` 并建 GIN，命中后按标题、别名、摘要、正文权重排序。不宣称这是 BM25 或完整中文分词；后续换分词器必须提高 `tokenizer_version` 并重建。关键词精确匹配为模型名和技术代码保底。

### 4.2 必须建立的索引

- 实体：`(primary_base_id,archived_at,id)`；版本：`(entity_id,version desc)`。
- 关系：`(from_entity_id,type)`、`(to_entity_id,type)`；版本端点及发布成员外键索引。
- span：`(document_version_id,ordinal)`。
- search unit：`(build_id,stage,entity_version_id)`、`GIN(tokens)`；发布的阶段/模型过滤列可按查询计划物化。
- embedding：`(space_id,input_hash)` 唯一；精确查询先缩小 search units，再取同一 space 的向量。
- 审核：目标版本及时间；audit：时间及目标。
- graph view：`(admin_id,name)`；私有布局查询必须带 admin_id。

## 5. 异步工作与平台模型调用表

| 表名 | 关键字段 | 约束及用途 |
| --- | --- | --- |
| `knowledge_jobs` | id, kind, target_id, input_snapshot, idempotency_key, state, attempt, available_at, lease_owner, lease_token, lease_until, heartbeat_at, cancel_requested_at, error_code | kind=ingest/extract/index/evaluate；幂等键按操作及目标版本限定 |
| `knowledge_job_items` | id, job_id, item_key, input_hash, state, attempt, result_ref, error_code | `(job_id,item_key)` 唯一；按段落或 search unit 保存恢复点 |
| `knowledge_job_events` | id, job_id, sequence, type, public_summary, created_at | `(job_id,sequence)` 唯一；管理页面增量读取，不混入原始密钥/整段模型输入 |
| `knowledge_platform_calls` | id, job_id?, retrieval_id?, purpose, binding_version_id, request_key, provider_request_id, state, input_tokens, output_tokens, cost_estimate, usage_source, started_at, finished_at | 平台运维成本；不写用户积分扣费流水 |

`state` 为 `queued/running/retry_wait/succeeded/failed/canceled`。`lease_token` 是私有 fence，不返回前端。领取索引采用 `(state,available_at,created_at)`，运行超时索引 `(state,lease_until)`。平台调用先持久化 pending 再发请求；超时不能伪报零花费。

现有系统设置的“当前配置”不足以固定长任务的历史密钥。复用已有加密机制，新增 knowledge 平台 binding 的不可变版本与 revoked 状态；任务固定其 ID，调用前检查紧急撤销。不要靠复制明文 key 到 job JSON 达到“可恢复”。

## 6. 运行绑定、检索轨迹与评测表

| 表名 | 关键字段 | 用途 |
| --- | --- | --- |
| `knowledge_run_bindings` | id, assistant_run_id?, lab_run_id?, release_id?, build_id?, policy_version_id?, decision, decision_reason, created_at | 二选一来源且各自唯一；未启用也固定 off/skipped 决定；agent 对接 `chat_assistant_runs` |
| `knowledge_retrievals` | id, binding_id, target_key, stage, input_hash, attempt, state, facts_snapshot, need_plan, timings_json, degraded_reason, created_at | `(binding_id,target_key,input_hash,attempt)` 唯一；保留安全事实快照供管理员诊断 |
| `knowledge_retrieval_items` | retrieval_id, entity_version_id, projection_id, outcome, reason_code, score_json, parent_item_id?, scope_binding | 选中、排除、依赖、冲突及预算原因；依赖路径可重建 |
| `knowledge_context_snapshots` | id, retrieval_id, context_text, context_hash, token_count, policy_hash, serializer_version | 每个成功/降级目标一份不可变注入文本；原文受限 |
| `knowledge_evaluation_cases` | id, head_version_id, revision, archived_at | 管理员维护的测试样例身份 |
| `knowledge_evaluation_case_versions` | id, case_id, input_facts, expected_include, expected_exclude, invariants, tags, content_hash | 可指稳定实体并固定基准版本；只存获准测试内容 |
| `knowledge_evaluation_runs` | id, release_id, build_id, suite_hash, kind, input_snapshot, model_config_snapshot, state, summary, artifact_refs, created_by | lab / retrieval / text_generation / media_review 分开统计 |
| `knowledge_feedback` | id, retrieval_id?, evaluation_run_id?, verdict, reason, artifact_ref?, reviewer_id, created_at | 人工反馈不直接改排名或审核状态 |

`lab_run_id` 外键关联 `knowledge_evaluation_runs`，其 kind 必须为 lab；这个命名覆盖交互式实验及内部批量预览，不另建同义表。不得以没有约束的任意 `resource_type + resource_id` 代替首版可明确的运行归属。诊断记录随用户运行删除时删除受限事实；发布引用关系使用 RESTRICT，不能由用户运行删除反向级联到平台知识。

为所有会携带平台知识的 LLM trace 增加独立 `visibility = user | platform_restricted` 及 `knowledge_context_snapshot_id?`。默认旧数据根据原 `promptSource` 回填；新值由服务端判断，不接受客户端写入。`promptSource` 保留原意，不用它承载两个不同维度。

## 7. 共享契约边界

新增 `packages/contracts/src/modules/knowledge/` 并在 package exports 显式导出：

```text
index.ts                  公共管理 DTO 和枚举导出
entity.schemas.ts         条目、投影、条件、来源
relation.schemas.ts       关系写入及图查询结果
release.schemas.ts        构建、发布、diff、任务状态
admin.schemas.ts          列表、筛选、审核、批量命令
evaluation.schemas.ts     测试输入和可解释结果
```

内部 `KnowledgeRuntimePort`、provider secrets、lease token 和完整运行注入文本类型放在 API 模块内部，不作为用户 API 的 shared DTO 导出。Zod 负责格式；循环、发布依赖、引用权限等业务校验由 service 负责。

统一列表：`{ items, nextCursor, total? }`；需要表格页码的页面可用受控 `page/pageSize` 并保持稳定排序，单端点不要混用两种模式。图返回 `{ nodes, edges, omittedNeighborCounts, graphRevision, viewKind, releaseId? }`，不能用图截断结果执行全局校验。

## 8. 归档、合并与清理

合并实体创建新版本、换绑候选关系、迁移别名、记录 `merged_into_id` 和沿革，不删除旧发布中的成员。归档先给出受影响依赖、候选发布、来源和评测；存在生产引用时只退出未来发布，物理删除被拒绝。

对象存储使用平台命名空间并登记真实引用，计入平台存储成本；现有 orphan sweep 必须识别这些引用。清理构建前确认无 active 指针、运行绑定、保留发布或评测引用。清理顺序先派生索引，再可重建中间结果；证据及历史正文按保留策略处理。管理员注销不导致平台知识级联删除。
