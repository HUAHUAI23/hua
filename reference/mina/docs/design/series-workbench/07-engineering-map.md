# 07 — 工程实现组织图

本篇把 01–06 的设计映射到具体文件：新建哪些文件、改哪些现有文件、
在哪里接线、测试放哪。目录与分层遵循 `docs/architecture.md` 与
`docs/development-standards.md` 的既有约定（route → service →
repository → data source；doubles 按 bounded context；spec 与实现同目录）。

> 2026-08-31 修订：`ShotRef`、资产 Variant、`RunIntent`、稳定投影 upsert
> 与 compile preflight 的现行工程图见 `docs/design/asset-state-and-iteration/`。

## 1. contracts（M1）

```text
packages/contracts/src/modules/series/            # 新 bounded context
├── episode.schemas.ts            # Episode / EpisodeWithFacts / 请求响应 / params
├── story-document.schemas.ts     # StoryDocument / Save / DocumentTarget / revisions 列表
├── episode-asset.schemas.ts      # EpisodeAssetLink / membership 请求响应
└── storyboard-protocol.ts        # StoryboardShot / parseStoryboardProtocol / 稳定 id 语法
                                  #   （id 生成与校验 regex 与 parser 同文件——协议两端同文件锁死，
                                  #    与 ReferenceTokenRegex 的先例一致）
```

改动的现有 contracts 文件：

| 文件 | 变更 |
|---|---|
| `modules/canvas/canvas.schemas.ts` | `ShotRefSchema { documentId, shotId }`；video/flow_group config += `shotRef?` |
| `modules/agent/plan-graph.schemas.ts` | PlanNode(video)/PlanGroup += `shotRef?` |
| `modules/agent/chain.schemas.ts` | ChainKey += `writing.episode_breakdown` |
| `modules/chat/chat.schemas.ts` | CreateChatMessage += `documentTarget?`/`runIntent?`；handoff / prompt suggestion / episode change 部件入联合体；`chat.document.updated` 事件 schema |
| `src/index.ts` | 导出 series 模块 |

production 链现用的 storyboard 解析迁到共享 parser：api 侧
`chains/production/shared/shot-generation.ts` 的 `parseStoryboardWithRepair`
改为包装 `parseStoryboardProtocol`（修复循环留在 api，纯解析进 contracts）。

## 2. API：新模块 `modules/series`（M1）

episodes / story_documents / episode_assets 是同一个产品语境、互相引用
（文档指向集、membership 指向集），一个模块三个 service 文件，避免
三个小模块间的循环依赖：

```text
apps/api/src/modules/series/
├── episodes.service.ts             # CRUD、applyBreakdown 的事务实现（供链调用）、overview facts 聚合
├── story-documents.service.ts      # get/save（乐观并发 + revision 追加）、saveFromRun（供 chat 调用）
├── episode-assets.service.ts       # membership upsert/remove、集资产列表 join
├── series.repository.ts            # 三张表的 port 接口（一个文件三个 interface，按表分组）
├── series.drizzle-repository.ts    # Drizzle 实现
├── series-mappers.ts               # row -> DTO
├── series.routes.ts                # 02 篇 §5 的全部路由；授权经 accessAuthorizer（project/workflow 资源）
├── series.routes.test.ts
├── episodes.service.test.ts
└── story-documents.service.test.ts
```

schema：`apps/api/src/db/schema.ts` 加三张表（02 篇 §1）+ 既有表列
（`chat_threads.project_id/purpose`、`chat_assistant_runs.document_target/
run_intent`、`story_assets.production_recipe`），以及 `story_asset_variants`、
`story_asset_images.variant_id`、`episode_assets.variant_id`。

test doubles：`apps/api/src/test/doubles/series/`（fake repository +
builders），与现有 bounded context 目录并列；`doubles/index.ts` 导出。

接线（每处一行式改动）：

| 文件 | 变更 |
|---|---|
| `app/dependencies.ts` | 构造 seriesRepository + 三个 service，注入 chat/agent 依赖 |
| `app/api-router.ts` | `.route('/', createSeriesRoutes(...))`（路径含 /projects/:id/episodes 与 /episodes/:id 两族，同 story-assets 的挂法） |
| `modules/projects/projects.service.ts` | 项目删除级联软删 episodes 与 scope 文档（现有删除钩子模式） |
| `modules/workflows/workflows.service.ts` | 画布删除时若为集画布：软删该集（或降级策略，实现时定）+ scope 文档钩子 |

## 3. API：chat 与 agent 的改动（M2）

chat 模块：

| 文件 | 变更 |
|---|---|
| `chat.routes.ts` | project thread 授权分支（projectId → project grant，editor 发言）；documentTarget 校验（episode 归属 scope、docType 合法） |
| `chat.service.ts` | thread 创建/列表支持 projectId+purpose；documentTarget/runIntent 透传到 run 行；run 终态提交事务里调 `storyDocumentsService.saveFromRun()`（结果含 document part 时）；发布 `chat.document.updated` |
| `chat.repository.ts` + drizzle | thread 新列、run 新列的读写 |
| `assistant-responder.ts` | `GenerateAssistantMessageInput` += `documentTarget?`/`runIntent?`（从 run 行带出） |
| `chat-event-bus.ts` | 无改动（事件是数据不是通道） |

agent 模块：

```text
chains/writing/episode-breakdown/       # 新链目录（链即包）
├── chain.ts        # 执行器：runProtocolCompletion → normalize → episodesService.applyBreakdown
├── prompt.ts       # systemProtocol / outputProtocol / defaultModules（promptPackModules 接法）
├── schema.ts       # breakdown JSON 协议 parse
└── breakdown-rules.ts  # 确定性归一：号码连续、时长估算（纯函数 + 单测）
chains/prompt-pack/en/writing.episode_breakdown.md      # 新
chains/prompt-pack/zh-Hans/writing.episode_breakdown.md # 新（改后跑 prompt-pack:compile）
chains/index.ts     # registry 加一行
```

| 现有文件 | 变更 |
|---|---|
| `core/chain-module.ts` | `ChainContextNeeds` += `documents?`；`ChainRuntimeDeps` += `episodesService`/`storyDocumentsService`（series 模块注入） |
| `core/context/chain-context.ts` | `buildChainContext`：thread.workflowId → episode 反查 → 按声明装文档；`ChainContext` += `episode?`/`documents` |
| `core/context/asset-scope.ts` | `resolveAssetScope`：thread.projectId 直连 project scope 分支 |
| `chains/assets/extract/chain.ts` | 空指令取 episode_script；apply 同事务 upsert episode_assets；投放时写 production_recipe |
| `chains/writing/storyboard/{chain,prompt}.ts` | 输出协议加 id 语法与保留规则；修复校验 + 确定性补发 id |
| `chains/writing/screenplay/*` | 零改动（documentTarget 是 chat 层机制） |
| `chains/production/storyboard-to-video/chain.ts` | 空指令取 storyboard 文档；shotRef 进编译产物 |
| `compiler/compile-shot.ts` 或 plan builder | shotRef 透传（不参与编译决策，纯 passthrough） |

## 4. web：画布升级（M3）

| 文件 | 变更 |
|---|---|
| `features/workflow-canvas/host/CanvasHost.tsx`（新） | 从 `WorkflowCanvasPage.tsx` 抽出 sync/store/事件流/auto-binding 生命周期 + `<WorkflowCanvas/>`；Page 变成 chrome + Host |
| `store/canvas-store.ts`（或 selection actions） | `focusNode(nodeId)`：选中 + React Flow `setCenter` |
| `agent-chat/plan/plan-graph-to-canvas.ts` | shotRef 写入节点/组 data；storyboard plan 的时序布局策略（同文件内布局函数分支 + spec） |
| `assets/use-story-asset-auto-binding.ts` | 零改动（重制复用它） |

## 5. web：工作台 feature（M4/M5）

目录树见 05 篇 §2（`features/series-studio/`）。此外要动的现有文件：

| 文件 | 变更 |
|---|---|
| `routes/studio.$projectId.tsx`、`routes/studio_.$projectId.$episodeId.tsx`（新） | TanStack 路由入口（`tsr generate` 更新 routeTree） |
| `agent-chat/api/use-agent-chat-thread.ts` 等 | `workflowId: string` 参数化为 `threadScope: { workflowId } \| { projectId }`；chat-keys 随之带 scope；组件层（Overlay/Composer）只透传 |
| `agent-chat/components/AgentChatComposer.tsx` | 发送时可携带 documentTarget/runIntent（由工作台按操作注入；未固定的普通画布保持发散） |
| `features/story-assets/components/story-assets-board.tsx` | 接收可选 episode 过滤 props（本集/全部 switch 由 series-studio 包壳提供） |
| `features/workflow-canvas/components/WorkflowCanvasPage.tsx` | 画布头部"返回工作台"（episodes.workflow 反查 query） |
| `features/projects/*`（项目卡/详情） | "长剧工作台"入口动作 |

i18n：`packages/i18n/messages/{en,zh-Hans}.json` 增加
`series_studio_*` / `agent_chain_writing_episode_breakdown_*` 语义 key，
改后 `bun run i18n:compile`。

## 6. 测试组织（遵循 Testing Rules）

| 层 | 位置与形态 |
|---|---|
| series 路由 | `series.routes.test.ts`：`app.request()` 级，覆盖授权 404、并发 409、唯一性、revision 追加 |
| breakdown 链 | `chains/writing/episode-breakdown/chain.test.ts` + `series/episodes.service.test.ts`：覆盖标记快路径、已有集跳过与后续批次追加 |
| storyboard parser | contracts 内同目录 spec：id 解析、缺 id 容忍、shotNumber 排序 |
| chat documentTarget | `chat.service.test.ts` 增量用例：落库同事务、失败走 AI_RESPONSE_PERSIST_FAILED、事件发布 |
| web 纯函数 | `episode-stage` / `storyboard-join` / 布局策略 同目录 `.spec.ts`（`bun test` in apps/web） |
| 回归护栏 | 现有 agent/compiler/chat/canvas spec 零修改通过（M2/M3 验收线） |

## 7. 里程碑 ↔ 文件映射速查

| 里程碑 | 本篇章节 |
|---|---|
| M1 | §1 contracts + §2 series 模块 + schema/doubles |
| M2 | §3 chat/agent 全部 |
| M3 | §4 画布四项 |
| M4 | §5 路由/阶段1/时间轴/集页骨架 + agent-chat 参数化 |
| M5 | §5 资产/分镜 tab + §4 focusNode 消费 |
| M6 | document_ref 节点（canvas contracts + nodes/ 新组件）、revision 查看 |
