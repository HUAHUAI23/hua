# 07 — 仓库改动地图与依赖接入

[返回总览](./README.md)

## 1. 基于当前仓库的实施方式

截至 2026-09-28，仓库已有 Hono/Bun 后端、PostgreSQL/Drizzle、模块化 agent chains、后台页面组件及 ReactFlow 工作流画布。知识系统作为独立业务模块接入现有应用，不新建第二个后台服务或 React 应用。

下文“新增”路径是计划，“现有”路径是已核对的接入位置。开发时以最新工作区为准，先检查正在进行的其他修改，避免覆盖。

## 2. 后端新增模块

```text
apps/api/src/modules/knowledge/                    新增
  knowledge-admin.routes.ts                       管理 API，认证、输入输出映射
  knowledge-runtime.port.ts                       agent 使用的内部只读能力
  knowledge-admin.service.ts                      库、条目、来源与审核用例
  knowledge-graph.service.ts                      图查询、关系写入、全图校验
  knowledge-ingestion.service.ts                  导入、候选整理、来源定位
  knowledge-release.service.ts                    manifest、build、activate、rollback
  knowledge-retrieval.service.ts                  路由、召回、关系约束、快照
  knowledge-evaluation.service.ts                 实验室、基准及比较
  domain/
    applicability.ts                              受限条件三值求值
    graph-rules.ts                                端点矩阵、循环、归一化
    dependency-bundles.ts                          完整依赖闭包与预算选择
    projection.ts                                 分阶段投影与稳定序列化
    lexical-tokenizer.ts                           版本化中英文归一化
    content-fingerprint.ts                        canonical hash
  repositories/
    knowledge-content.repository.ts               ports
    knowledge-graph.repository.ts
    knowledge-release.repository.ts
    knowledge-jobs.repository.ts
    knowledge-runtime.repository.ts
    drizzle-*.repository.ts                       对应实现，SQL 留在此处
  providers/
    knowledge-model.port.ts                       extraction/planning/embedding/rerank
    platform-knowledge-model.ts                   平台 binding、admission、usage
    knowledge-document.port.ts                    原文存储及解析包装
  workers/
    knowledge-worker.ts                           有界领取、心跳、取消、drain
    ingestion-handler.ts
    index-handler.ts
    evaluation-handler.ts
```

文件按功能增量创建，不先生成几十个空壳。纯领域代码不依赖 Hono、Drizzle 或 React；服务通过 repository/provider port 调用外界。不要在 routes 中执行 embedding，不在 agent chain 中直接查询知识表。

## 3. 后端已有文件的改动点

| 现有位置 | 需要的改动 |
| --- | --- |
| `apps/api/src/db/schema.ts` | 增加知识 schema 导出及 trace privacy 字段；可拆独立 schema 文件后再显式导出 |
| `apps/api/src/db/schema-tables.ts` | 纳入新表名，避免 Drizzle 的 tablesFilter 漏表 |
| `apps/api/drizzle.config.ts` | 当前配置输出目录为 `apps/api/drizzle/`，核查时该目录尚不存在；实施迁移时创建并提交产物，扩展安装及特定 SQL 显式审查 |
| `apps/api/src/app/dependencies.ts` | 组装 repositories、providers、knowledge services 和 worker |
| `apps/api/src/app/api-router.ts` | 注册 `/admin/knowledge`，遵循已有认证和管理路由模式 |
| `apps/api/src/modules/accounts/authorization.ts` | 复用 `assertAdmin`，无需新增个人知识授权模型 |
| `apps/api/src/app/background-scheduler.ts` | 注入有界知识任务 reconcile/tick，独立并发预算 |
| `apps/api/src/index.ts` | worker 启停、启动扫描、依赖注入和热重载代际处理 |
| `apps/api/src/app/server-lifecycle.ts` | 通过 lifecycle hooks 纳入 stop/drain/abort，不让数据库先于任务关闭 |
| `apps/api/src/lib/documents/extract-document-text.ts` | 通过包装复用，必要时新增带稳定 span 的解析结果，不破坏现有附件契约 |
| `apps/api/src/lib/storage/` | 平台对象 key 和存储适配；签名下载保持后台鉴权 |
| `apps/api/src/modules/storage/storage-lifecycle.service.ts` | 注册知识原件及产物引用；计费/清理不归某位管理员个人 |
| `apps/api/src/modules/system-settings/` | 复用加密和平台出站约束；知识用途凭据增加不可变版本 |
| `apps/api/src/lib/ai/drizzle-provider-queue.ts` | 复用外部供应商 admission，保留自身租约语义；不要代替 job queue |
| `apps/api/src/test/doubles/` | 添加内存 repository/provider doubles，支持确定性断言 |

当前 AI capability 为 image/video/llm。embedding/reranking 先放知识模块的 purpose 与 adapter，不贸然扩大全站枚举、用户凭据 UI 和计费任务类型。如果未来其他模块需要共享 embedding，再抽到通用 AI capability 并单独迁移。

## 4. Agent 接入地图

| 现有位置 | 接入责任 |
| --- | --- |
| `modules/agent/core/chain-module.ts` | `ChainRuntimeDeps` 增加 knowledge runtime port，测试可注入 disabled 实现 |
| `modules/agent/agent-responder.ts` | 在已固定提示词包及 credential binding 后建立 knowledge run binding，传播隐私标签 |
| `modules/agent/core/prompting/assemble-prompt.ts` | 保持协议组装职责；必要时扩展显式上下文输入，不把全文库塞进 static modules |
| `modules/agent/core/context/video-generation-context.ts` | 给知识适配器提供实际生成模型/能力，不能从聊天历史猜测 |
| `modules/agent/chains/writing/storyboard/chain.ts` | 场景/节拍需求分析、局部指导和输出 shot 映射 |
| `modules/agent/chains/assets/extract/chain.ts` | 资产身份抽取后，在逐资产图片提示词步骤接知识 |
| `modules/agent/chains/production/shared/shot-generation.ts` | 接收固定知识上下文，在正常生成和 repair 中复用 |
| `modules/agent/chains/production/storyboard-to-video/chain.ts` | 逐实际生成单元解析需求和预算，沿用原并发与输入事实 |
| `modules/agent/chains/production/single-shot/chain.ts` | 复用同一 adapter |
| `modules/agent/chains/production/node-form-revise/chain.ts` | 由节点类型和允许修订字段限制知识应用范围 |
| `modules/agent/core/runtime/llm-trace.ts` 与 `llm-stream.ts` | 带入 visibility/snapshot ID，调用前记录，repair 自动继承 |
| `modules/agent/services/llm-trace.service.ts` | 普通用户过滤增加 restricted 维度；保持生成原有计费 |
| `modules/agent/repositories/llm-calls.repository.ts` 与 Drizzle 实现 | 持久化新字段、历史 DTO 投影 |
| agent/chat 的实时事件及错误投影入口 | 统一隐私判定，覆盖流式与非流式路径 |

上述路径在 `apps/api/src/` 下。现有 semantic asset recall 解决的是角色/素材召回，不能直接替代知识检索；可复用合适的归一化和观测模式，但必须保留不同的数据边界。

知识服务返回失败/空上下文时共享 shot generation 仍可运行。不要在每个 chain 内复制另一套 ranking/graph traversal，也不要让生成 chain 承担知识管理的 CRUD。

## 5. 前端目录与复用边界

```text
apps/web/src/features/admin/knowledge/             新增
  api/knowledge.client.ts
  api/knowledge-keys.ts
  hooks/use-knowledge-entries.ts
  hooks/use-knowledge-graph.ts
  hooks/use-knowledge-jobs.ts
  pages/KnowledgeHomePage.tsx
  pages/KnowledgeEntriesPage.tsx
  pages/KnowledgeRelationsPage.tsx
  pages/KnowledgeImportsPage.tsx
  pages/KnowledgeLabPage.tsx
  pages/KnowledgeReleasesPage.tsx
  pages/KnowledgeSettingsPage.tsx
  components/KnowledgeEntryInspector.tsx
  components/KnowledgeEntryForm.tsx
  components/KnowledgeRelationForm.tsx
  components/ApplicabilityBuilder.tsx
  components/SourceEvidenceViewer.tsx
  components/ReleaseDiff.tsx
  graph/KnowledgeGraph.tsx
  graph/KnowledgeNode.tsx
  graph/KnowledgeEdge.tsx
  graph/layout.worker.ts
  graph/graph-view.store.ts
```

新增对应 `apps/web/src/routes/admin.knowledge*.tsx` 路由文件，按当前 TanStack file route 生成规则组织；运行项目已有 routes:generate，而不是手改生成的路由树。

修改 `admin-navigation.tsx`；复用 `AdminPageShell`、`AdminDataTable`、现有 API client 认证及错误处理、`use-debounced-filter.ts`。图可复用工作流画布的视觉 primitives、ReactFlow 辅助实现；不复用工作流执行边、任务节点 schema、运行状态、Yjs 文档或操作权限语义。

Graph store 只管理当前页面图视图；服务端 nodes/edges 由 Query 缓存提供。表单保存后针对 entity/relation/graph/impact 查询失效；布局保存不触发条目列表和索引构建的失效。

## 6. 契约、国际化与测试入口

- `packages/contracts/src/modules/knowledge/`：新增并在 `packages/contracts/package.json` 显式 exports，不能依赖未导出的深层路径。
- `packages/contracts/src/modules/agent/llm-trace.schemas.ts`：公开 DTO 与服务端受限字段投影分离。
- `packages/i18n/messages/zh-Hans.json`、`en.json`：管理页、状态、错误和 aria 文案。
- `apps/api/src/modules/knowledge/*.test.ts`：纯领域及 service 测试。
- repository `*.integration.test.ts`：事务、并发发布、lease、扩展与查询隔离。
- 现有 prompt privacy 测试扩展混合知识场景，不能只测新管理接口。
- 前端页面、hooks 和图交互测试放 feature 旁；跨角色端到端在仓库现有 Playwright 组织下增加测试。

## 7. 数据库及部署变更顺序

1. 确认开发、CI、生产 PostgreSQL 主版本、扩展安装权限、备份方式及 pgvector 可用性。
2. 部署配置安装 `vector` 扩展；迁移进程拥有所需 DDL 权限，应用 runtime 不要求超级用户权限。
3. 增加基础内容/关系/版本/发布/任务表及 trace 字段，加入 schema tablesFilter。
4. 增加平台知识对象存储引用、用途模型配置及加密 binding 版本。
5. 部署 disabled runtime port 和关闭状态的开关，验证旧生成行为不变。
6. 后台录入、导入、构建、实验室可用后，建立首个候选，完成回归。
7. 开启管理员内部生产灰度，再按阶段启用正常流量。

部署默认 `knowledgeRuntimeEnabled=false`。没有 pgvector 或 profile 时管理页展示具体配置缺失；原有图片/视频功能保持可用。生产迁移不得运行仓库会 drop/reset 数据库的脚本，也不能用 `db:push --force` 代替有审查的迁移。

一阶段精确检索无需 HNSW DDL。后续 HNSW 索引通过独立审核的运维迁移创建，不能允许管理员提交任意 SQL 或在请求事务内等待大索引构建。索引名称、维度和空间过滤由受控构建工具生成。

## 8. 模块依赖约束

```mermaid
flowchart TD
  Web[管理员 React 页面] --> Contracts[共享管理契约]
  Routes[Knowledge routes] --> Services[Knowledge services]
  Agent[Agent chains] --> Runtime[KnowledgeRuntimePort]
  Runtime --> Services
  Services --> Domain[纯领域规则]
  Services --> Ports[Repository / Provider ports]
  Impl[Drizzle / Storage / Model adapters] --> Ports
  Composition[app/dependencies] --> Impl
  Composition --> Services
```

agent 只依赖 runtime port；knowledge domain 不依赖 agent 的完整运行对象。adapter 把现有上下文转换成 TaskFacts，以避免两个模块互相 import services 形成循环。
