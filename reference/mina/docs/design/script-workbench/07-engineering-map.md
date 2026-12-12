# 07 — 工程实现组织图

把 01–06 映射到具体文件。目录与分层遵循 `docs/architecture.md` 与
`docs/development-standards.md`（route → service → repository → data source；
doubles 按 bounded context；spec 与实现同目录）。

## 1. contracts

```text
packages/contracts/src/modules/screenwriting/          # 新 bounded context
├── script.schemas.ts          # Script / ScriptEpisode / Overview / 请求响应
├── document.schemas.ts        # ScriptDocument / Version / Proposal / Restore / Finalize
├── playbook.schemas.ts        # Playbook / Stage / Step / Module / Validator 目录
├── run.schemas.ts             # StageRun / StepRun / StepRunOutput / Reopen / Advance / Gate / 事件
├── session.schemas.ts         # SessionMessage 与各 kind 的 body 判别联合
├── script-protocol.ts         # parseScriptDocument / project* / stripScriptMarkers / assembleScript
├── script-protocol.test.ts    # 表驱动：缺 id、未知 key、锚点被删、标记剥离、重编号
├── continuity.schemas.ts      # ContinuityProjection / Diagnostics
└── index.ts
```

> `script-protocol.ts` 里 id 生成与校验 regex 与 parser **同文件锁死**，
> 与 `ReferenceTokenRegex`、`storyboard-protocol.ts` 的先例一致。

共享纯算法的中立化（一次纯移动）：

```text
packages/contracts/src/modules/series/document-diff.ts
apps/api/src/modules/series/document-splice.ts
        ↓ 移动
packages/contracts/src/modules/diff/document-diff.ts
packages/contracts/src/modules/diff/document-splice.ts
        ↑ modules/series 改为 re-export（制片工作台零行为变化）
```

改动的现有 contracts：

| 文件 | 变更 |
|---|---|
| `modules/series/script-batch.schemas.ts` | `CreateScriptBatchSchema` 改为 union，支持 `source:{kind:'script',...}`；`ScriptBatch += importSource?/importNote?` |
| `modules/series/index.ts` · `modules/diff/index.ts` | 导出调整 |
| `src/index.ts` | 导出 screenwriting 模块 |

**不改**：`chain.schemas.ts`、`chat.schemas.ts`、`story-document.schemas.ts`、
`story-asset.schemas.ts`、`collaboration.schemas.ts`。剧本工作台不往这些
契约里加任何东西。

## 2. API：新模块 `modules/screenwriting`

```text
apps/api/src/modules/screenwriting/
├── domain/                              # schema 与类型，不放逻辑、不依赖其他层
│   ├── module-spec.ts                   # ModuleManifest / ModuleSpec / kind
│   ├── step-context.ts                  # StepContextPacket
│   └── violation.ts
├── method-pack/                         # 默认层（构建期编译）
│   ├── README.md · pack.md
│   ├── loader.ts  loader.test.ts        # 构建期读盘 + 结构校验（运行时禁止 import）
│   ├── compile.ts                       # → generated.ts（gitignored）
│   ├── en/{stages/S1..S4.md, modules/M01..M41.md}
│   └── zh-Hans/{...}
├── capability/
│   ├── module-registry.ts               # L1 清单常驻 / L2 正文 LRU / 内容指纹
│   ├── module-registry.test.ts
│   ├── playbook-resolution.ts           # 纯函数：内建 ⊕ 覆盖 → ResolvedPlaybook
│   ├── playbook-resolution.test.ts
│   ├── context-assembler.ts             # stable/volatile 装配、缓存边界、投影裁剪
│   ├── context-assembler.test.ts
│   └── bible-projector.ts
├── engine/
│   ├── stage-machine.ts                 # 状态迁移表（含 reopen / needs_rebase）
│   ├── stage-machine.test.ts
│   ├── step-runner.ts                   # 03 篇 §3 的 12 步时序
│   ├── step-runner.test.ts
│   ├── module-router.ts                 # 受限动态激活
│   ├── repair-loop.ts  repair-loop.test.ts
│   ├── checkpoint-gate.ts               # 以 stepRunId 原子应用单/多文档提案
│   └── prompting/
│       ├── system-protocol.ts           # 层 1（按阶段）
│       ├── output-protocol.ts           # 层 3（由 schema 生成）
│       └── assemble-step-prompt.ts      # 层 1 + 方法层 + 层 3，顺序固定
├── model/
│   ├── model-gateway.ts                 # 接口：structured / stream，档位映射
│   ├── openai-compatible-gateway.ts     # 唯一允许 import AI SDK 的文件
│   └── trace-recorder.ts                # script_llm_calls + BillingService.chargeUsage
├── validators/
│   ├── registry.ts  registry.test.ts    # id → DeterministicAuditor（唯一事实源）
│   ├── deterministic/m05-*.ts … m41-*.ts
│   ├── wordlists/{en,zh-Hans}.ts
│   └── judges/                          # 后期
├── documents/
│   ├── script-documents.service.ts      # 版本链 / 提案 / restore / finalize / splice 写入
│   ├── script-documents.service.test.ts
│   └── section-writer.ts                # 段落定位 → 定点替换 → 提案
├── scripts.service.ts                   # 剧本 CRUD / overview / export / 集物化
├── scripts.service.test.ts
├── playbooks.service.ts                 # 方法包 CRUD / 解析 / 保存校验 / 导入导出 / dry-run
├── continuity.service.ts                # 投影重建 + 缓存 + diagnostics
├── continuity.service.test.ts
├── screenwriting.repository.ts          # 全部表的 port 接口（按表分组）
├── screenwriting.drizzle-repository.ts
├── screenwriting-mappers.ts
├── screenwriting.routes.ts              # 05 篇 §8 的全部 REST 路由
├── screenwriting.routes.test.ts
├── screenwriting-events.routes.ts       # WS：/api/scripts/:id/events
├── script-event-bus.ts
└── eval/                                # 每模块金标样例
```

### 2.1 分层纪律（code review 守住）

| 规则 | 守法 |
|---|---|
| `screenwriting/**` 禁止 import `modules/agent/*` `modules/chat/*` `modules/series/*` | `import-boundaries.test.ts` 扫描 import 图 |
| `engine/**` 禁止 import 任何厂商 SDK，只认 `ModelGateway` | 同上 |
| `engine/**` 禁止出现面向模型的自然语言字面量 | 同上（正则扫非 ASCII 字面量，白名单 `prompting/`） |
| `validators/deterministic/**` 禁止调用模型 | 同上 |
| `method-pack/{loader,compile}.ts` 禁止被运行时代码 import | 同上 |
| `domain/**` 不依赖其他层 | 同上 |

允许的反向依赖只有一条：**`modules/series` 可以 import
`screenwriting/scripts.service.ts` 的导出接口**，用于剧本批次导入（§3）。
这条依赖是单向的，且只经过一个窄接口 `ScriptExportReader`。

## 3. API：制片工作台侧的唯一改动

```text
apps/api/src/modules/series/script-batches.service.ts
  + create() 支持 { source: { kind:'script', scriptId, from, to } }：
      1. scriptExportReader.readRange(accountId, scriptId, from, to)
      2. assembleScript(...) + stripScriptMarkers + 按项目下一个集号重编号
      3. 合成 outline / summary
      4. 批次 status 直接 'ready'，记 import_source / import_note
apps/api/src/modules/series/series.routes.ts
  + POST /api/projects/:id/script-batches 接受新的 union body
apps/api/src/db/schema.ts
  + script_batches.import_source / import_note
```

`ScriptExportReader` 接口定义在 series 侧、由 screenwriting 实现并在
`app/dependencies.ts` 注入——依赖方向由消费者定义接口，避免 series 直接
依赖 screenwriting 的内部类型。

## 4. 接线

| 文件 | 变更 |
|---|---|
| `app/dependencies.ts` | 构造 screenwritingRepository + 6 个 service + ModelGateway + eventBus；把 `ScriptExportReader` 注入 ScriptBatchesService |
| `app/api-router.ts` | `.route('/', createScreenwritingRoutes(...))` + `.route('/api/scripts', createScreenwritingEventsRoutes(...))` |
| `app/background-scheduler.ts` | tick 增加 `screenwritingService.reconcileStepRuns()` |
| `db/schema.ts` | 13 张新表 + `script_batches` 两列 |
| `client.ts` | 手写路由表补 05 篇 §8 全部条目（**必须手动补，`bunx tsc` 不会替你发现**） |
| `package.json` | `method-pack:compile` 脚本 + 挂到 dev / build / typecheck / test |
| `.env.example` | `MINA_SCRIPT_MODEL_FAST` / `_MAIN` / `_JUDGE`（留空即回落主模型） |

test doubles：`apps/api/src/test/doubles/screenwriting/`（fake repository、
fake ModelGateway、playbook/script builders），`doubles/index.ts` 导出。

## 5. web：新 feature `features/screenwriting`

```text
apps/web/src/features/screenwriting/
├── api/{scripts.client.ts, documents.client.ts, playbooks.client.ts, keys.ts}
├── hooks/
│   ├── use-script-overview.ts       # 状态真源查询 + WS 失效
│   ├── use-script-events.ts         # WS 连接 + sinceSequence 补齐
│   ├── use-run-step.ts / use-advance.ts
│   ├── use-script-document.ts / use-document-review.ts
│   ├── use-playbook.ts / use-playbook-mutations.ts
│   └── use-continuity.ts / use-diagnostics.ts
├── domain/
│   ├── stage-config.ts              # stage ↔ tab ↔ docType 映射（唯一）
│   ├── section-status.ts            # 段落状态点推导
│   ├── phase-ratio.ts               # S4 配比条
│   └── playbook-validation.ts       # 保存预检，与服务端同规则
├── components/
│   ├── ScriptListPage.tsx / ScriptWorkbenchPage.tsx
│   ├── StepRail.tsx / StageActionBar.tsx / ViolationList.tsx
│   ├── session/{SessionPanel,StepReportCard,ProposalCard,GateForm}.tsx
│   ├── review/{ReviewWorkspace,HistoryList,ConflictResolver}.tsx
│   ├── stages/{SynopsisStage,OutlineStage,BeatsheetStage,ScreenplayStage}.tsx
│   ├── PointerCurve.tsx / PhaseRatioBar.tsx / ContinuityDrawer.tsx
│   ├── bible/{BiblePage,CharacterCard,ThreadLedger}.tsx
│   └── playbook/{PlaybookLibraryPage,PlaybookEditorPage,StepOrchestrator,ModuleDrawer,BuiltinDiff}.tsx
└── store/{stage-ui.ts, review-target.ts}
```

### 5.1 共享的展示组件（一次纯移动）

```text
features/series-studio/components/script/DocumentDiffViewer.tsx
features/series-studio/components/script/DocumentDiffSourceLines.tsx
features/series-studio/domain/document-diff-presentation.ts
features/series-studio/domain/document-diff-client.ts
features/series-studio/domain/document-diff.worker.ts
        ↓ 移动到（2026-09-03 已落地）
features/documents/{components,domain}/…
        ↑ series-studio 与 screenwriting 都从这里 import
```

只移动**纯展示与纯计算**部分；`DocumentPanel` / 评审弹层这些带查询的组件
留在各自 feature 里各写一份——数据层独立是这次设计的前提。

移动时顺手中立化类型：视图吃 `modules/diff/document` 的 `DocumentDiff`
而不是 `StoryDocumentDiff`（它只读 `hunk.semantic.label`，所以中立类型的
`semantic.type` 是开放字符串，各格式自己命名地标）；off-thread 计算按
`format` 是否传入切换 series 语义标注版 / 中立版。`StageSplit` 不搬——
纯布局，两边共用现有一份即可。

### 5.2 制片工作台侧

| 文件 | 变更 |
|---|---|
| `features/series-studio/components/script/ScriptImportDialog.tsx` | 顶部来源 segmented + 剧本选择器 + 集范围 |
| `features/series-studio/components/StudioPage.tsx` | 导入提交分支透传 `source` |
| `features/series-studio/components/script/StageOutputsCard.tsx` | 批次卡显示来源徽标 |

## 6. i18n

`packages/i18n` 两个 catalog 新增 `script_workbench_*` / `script_playbook_*` 键；
方法包内容不进 catalog。改完跑 `bun run i18n:compile`。

## 7. 测试落位

| 层 | 内容 | 位置 |
|---|---|---|
| parser | 记录块 / 锚点 / 标记 / 重编号的表驱动用例 | `contracts/.../script-protocol.test.ts` |
| 校验器 | 每个 id ≥1 pass + ≥1 block | `validators/registry.test.ts` + 同目录 |
| 解析合并 | 稀疏覆盖、禁用、新增模块、恢复默认 | `playbook-resolution.test.ts` |
| 状态机 | 全部迁移 + 重启恢复 + 幂等重放 | `stage-machine.test.ts` / `step-runner.test.ts` |
| 上下文 | stable 段跨集逐字节相同；第 20 集规模 ≈ 第 2 集 | `context-assembler.test.ts` |
| 文档层 | 版本链、提案、逐块决策、冲突、restore | `script-documents.service.test.ts` |
| 边界 | import 图纪律（§2.1 六条） | `import-boundaries.test.ts` |
| 交接 | 剧本 → 批次：重编号、outline 合成、ready 状态 | `script-batches.service.test.ts` |
| 前端 | 段落状态点、配比条、编排保存预检 | `*.spec.ts`（`bun test` in `apps/web`） |
| 金标回归 | 每模块 3–10 条样例 | `modules/screenwriting/eval/` |

`bun run typecheck` 而非 `bunx tsc`（后者会漏掉过期的 API 声明）。
UI 扫尾后必须在 `apps/web` 里单独跑 `bun test`。
