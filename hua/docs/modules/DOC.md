# 模块规格：DOC 文档与版本

- 负责人：E5-slot，审查人：E6-slot
- 里程碑：M2，状态：评审中（[DOC-1a #189](https://github.com/HUAHUAI23/hua/issues/189)）
- 依据：[B7 §5.2、§6](../engineering/B7-domain-chains.md#52-文档与版本)、[数据归属 §5.1](../09-data-placement.md#51-本地云空间列订阅云空间后是否备份)、[ADR-0012](../adr/0012-cloud-space-backup.md)

## 1. 职责与边界

文档属于项目或独立画布。DOC 管理剧本（`script`）、分镜（`storyboard`）与文本（`text`）的完整版本，防止并发覆盖，记录每次创作实际读取的上游文档版本。调用方解析作用域、指定作者，决定是否重新同步上游内容。云空间负责传输与多设备冲突副本。

## 2. 包与角色

`@hua/documents` 声明 Host 的 `ctx.documents: Documents`。本次交付服务定义、内存 fake、数据库迁移与备份注册。插件加载依赖 `ctx.huaDb`，测试可独立调用 `ctx.provide('documents', createFakeDocuments())`。持久化服务实现另行交付。

## 3. 服务接口

所有方法同步执行，无费用。作用域为 `{ kind: 'project', id: ProjectId }` 或 `{ kind: 'canvas', id: CanvasId }`。作者为 `person`、`agent` 或 `system`。读操作幂等，返回独立快照。

| 方法 | 行为 |
|---|---|
| `create(scope, { kind, title, content, author, basisRefs? })` | 每次创建独立文档及第 1 版，返回含 `currentVersion` 的摘要。初始依据默认为空。 |
| `list(scope, { kind? }?)` | 按作用域和可选类型列出有效文档摘要，按更新时间、文档 ID 降序排列。 |
| `read(id, { version?, range? }?)` | 默认读当前全文。可指定历史版本和从零起算的 UTF-16 半开区间 `[from, to)`。返回当前文档摘要、所读版本元数据与选定正文。 |
| `save(id, content, { expectedVersion, author, basisRefs? })` | 仅在当前版本等于预期版本时追加下一版并返回完整版本。省略依据沿用当前版，显式传空数组清除。 |
| `history(id)` | 按版本号降序返回全部元数据，含当前版、作者、依据与创建时间，省略正文。 |
| `restoreVersion(id, version, { expectedVersion, author })` | 按保存时的并发条件追加一版，正文和依据取自指定版本，作者为恢复操作人。历史保持原样。 |
| `staleness(id)` | 比较当前版的直接依据 `{ documentId, version }` 与各上游的当前版本。返回 `{ stale, changes }`，仅列出有差异的依据及其 `currentVersion`，上游不可用时为 `null`。 |

版本号从 1 连续递增。保存和恢复成功后，重复提交原来的预期版本会冲突。依据记录实际使用的正整数版本号，允许上游之后更新或暂未恢复到本机。读取过期状态不会改写依据或递归遍历。

## 4. 数据

本地 `hua.db` 的 `documents` 模块从迁移 1 开始。两张 STRICT 表的 `id` 均为独立的小写 UUIDv7 文本主键。公共字段为毫秒整数 `created_at`、`updated_at`、可空墓碑 `deleted_at`、整数 `rev` 和文本 `origin_device_id`。两表都备份，覆盖全部版本。

| 表 / 备份实体 | 业务列与约束 |
|---|---|
| `documents` / `document` | 文本 `scope_kind`、`scope_id`、`kind`、`title`，正整数 `current_version`。复合外键在提交时检查当前版本属于该文档且存在。按作用域、更新时间和 ID 建有效行索引。 |
| `document_versions` / `document_version` | `document_id` 外键、正整数 `version`、文本 `content`、`author`、JSON 数组 `basis_refs_json`。同文档版本号唯一。 |

在一次 `huaDb.transaction` 内核对预期版本，用事务会话的 `writeSyncable` 写入文档指针和新版本。`@hua/db` 管理公共时间字段、墓碑、设备、修订号与 `cloud_outbox`。业务版本号独立于每行的备份修订号。

## 5. 事件、工具与界面

助手工具与作品、画布内的编辑器共用 DOC 服务。客户端通过 `hua/documents/navigate` 读取文档及指定版本，按真实作用域定位。文字创作域由 PLY 核对记录的作品、作品会话及稿件位置。共用原文无法唯一定位时留在原处。画布域核对画布 ID，项目域核对来源画布所属项目。镜头编译卡使用运行记录中的目标画布。没有明确来源时按会话绑定或唯一归属定位，不使用点击时选中的画布。归属或版本不可用时返回失败，由原链接就地提示。

`@hua/ui-documents` 提供共用编辑弹窗。旧版本只读，可以打开最新版或从版本历史比较、恢复。保存和恢复都检查预期版本，冲突时展示本地草稿或待恢复版本与最新正文的差异。确认恢复时以冲突框展示的最新版本为预期版本，追加所选版本的正文及依据。刷新或恢复成功后退出旧版预览。通过 `staleness` 获取上游变化，写入成功后通知作品和文档节点刷新。

## 6. 失败与恢复

`DocumentError` 继承 `HarnessError`。文档或版本缺失分别为 `HUA_DOC_NOT_FOUND`、`HUA_DOC_VERSION_NOT_FOUND`。越界或无效的读取区间为 `HUA_DOC_INVALID_RANGE`，无效的依据版本号为 `HUA_DOC_INVALID_BASIS`。并发冲突为 `HUA_DOC_VERSION_CONFLICT`，携带 `currentVersion`，调用方保留本地草稿并重新读取。写入失败回滚整个事务，持久化服务用 `HUA_DOC_STORAGE_FAILED` 报告存储故障。重启按已提交版本读取，迁移按登记版本跳过已执行步骤。

## 7. 性能与测试

列表和历史只取元数据。单版读取使用文档与版本号唯一索引。过期检查仅查询直接引用。契约用例供 fake 与后续持久化服务复用，覆盖作用域、范围读取、并发失败、历史恢复、依据变化和快照隔离。临时 SQLite 库验证重复注册、卸载、约束、备份队列、回滚与重开。

## 8. 拆分

DOC-1a 预计 1 人日，无未合并的前置依赖。持久化服务、工具和界面由后续任务接入。
