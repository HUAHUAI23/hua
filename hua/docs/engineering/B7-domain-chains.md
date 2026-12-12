# B7 · 创作领域与 AI 链路

## 1. 定位与能力要求

**定位**：Hua 的「专业能力」。B7 包含两部分，可以分给两个人：

- **B7a 内容域服务**：故事资产（角色、场景、道具）、文档（剧本、分镜、文本及其版本）、剧本工作台引擎；
- **B7b AI 链路**：链运行时（写剧本、提炼风格、抽取资产、写分镜、编译镜头、审阅、看片）、确定性编译器（产出 PlanGraph）、提示词包、成片规划、参考片复刻。

链路沿用 mina 的核心原则：**创作层自由，编译层确定**。

**能力要求**：B7a 需要领域建模、版本与并发控制、状态机；B7b 需要提示词工程、解析与修复、编译器（引用解析、槽位打包、能力约束）、视频创作领域知识。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| `ctx.storyAssets`：Asset → Variant → Image，`@ref` 键，manifest，作用域迁移 | 资产图片的生成（通过 B4 的画布节点或 B3 完成） |
| `ctx.documents`：文档、版本、修订历史、乐观并发、basis 依据（上游已更新提示） | 编辑器 UI（B5） |
| `ctx.playbooks`：剧本工作台引擎（阶段、步骤、按集推进、承接、依据追溯） | 剧本工作台 UI（B5） |
| `ctx.chains`：链目录、提示词三层组装、生成 → 解析 → 修复循环、进度事件、结果落地 | 调用链的工具（B6） |
| `@hua/compiler`：确定性编译（引用语法、解析、槽位打包、能力上限、语言 token 渲染、PlanGraph） | PlanGraph 落到画布上（B4） |
| `@hua/prompt-packs`：内置提示词包、用户自定义模块、云端下发（M4） | 云端执行高级链（B8 提供执行环境，B7 提供链） |
| `ctx.composePlanner`：生成剪辑清单 | 合成执行（B2） |
| 风格档案、参考片复刻 | |

## 3. 交付的包

| 包 | 子块 | 里程碑 |
|---|---|---|
| `@hua/story-assets` | B7a | M2 |
| `@hua/documents` | B7a | M2 |
| `@hua/playbooks` | B7a | M3 |
| `@hua/chains` | B7b | M3（M2 末开始） |
| `@hua/compiler` | B7b | M3 |
| `@hua/prompt-packs` | B7b | M3 |
| `@hua/style-profiles` | B7b | M3 |
| `@hua/compose-planner` | B7b | M3 |
| `@hua/reference-video` | B7b | M3+ |

## 4. 架构

```text
                  ┌─ 内容域（B7a）──────────────────────────────────────────────┐
                  │ storyAssets：Asset ─▶ Variant（默认 / 分集状态，var_* 键）─▶ Image │
                  │ documents：document ─▶ versions（单调版本号、basis_refs）        │
                  │ playbooks：方法（阶段、步骤）─▶ stage runs ─▶ 稿件版本           │
                  └─────────────────────────────────────────────────────────────────┘
                              ▲ 读上下文 / 写结果
chains.run(chainKey, scope, intent) ─────────────────────────────────────────────────
   │ 1. 按声明装配上下文（资产 manifest、文档范围、风格档案、生成配置）
   │ 2. 组装提示词：系统协议（内置）+ 可插拔模块（用户可编辑）+ 输出协议（内置）
   │ 3. ctx.llm 流式生成自由文本（引用资产时使用 @ref）
   │ 4. 解析输出协议 → 失败时进入修复回合（有上限）
   │ 5. 落地结果：文档新版本 / 资产变更 / 交给编译器
   ▼
compiler.compile(text, context) → 引用解析 → 槽位打包 → 能力上限与回退 → token 渲染 → PlanGraph
   ▼
canvas.insertPlan(plan)（B4）
```

## 5. 关键设计

### 5.1 故事资产（移植 mina）

- 三级模型：**Asset**（稳定身份：名称、描述、类型）→ **Variant**（默认状态或分集状态，支持继承，稳定的 `var_*` 引用键）→ **Image**（每张图片属于一个变体，可以带语义信息）；角色可以有声音参考。
- **作用域**：项目或独立画布（`projects.assetScopeOf`，B2）；画布加入或离开项目时迁移资产。
- **manifest**：给 LLM 看的紧凑资产清单，带稳定的引用键（`char_lihua`、`var_…`、`img_…`）；格式说明与 `buildAssetManifest` 放在同一个文件中，两端不会不同步（mina 的做法）。
- **图片选择阶梯**（编译器与预检共用）：显式 `@var_` 引用 → 文本中的状态匹配 → 分集变体绑定 → 默认变体。

### 5.2 文档与版本

- `documents(id, scope, kind: 'script' | 'storyboard' | 'text' | …, title, current_version)`；`document_versions(document_id, version, content, author: person | agent | system, basis_refs_json, created_at)`。
- 手动保存使用乐观并发（`expectedVersion`）；每次替换都保留旧版本，破坏性操作可以恢复。
- **basis 依据**：记录这个版本实际读取了哪些上游版本；上游变化时，下游显示「上游已更新」，并提供同步操作（mina `workflow-capabilities` 的设计）。

### 5.3 剧本工作台引擎（M3）

- 直接移植 mina 已经通用化的阶段编排引擎：**引擎只读能力，不读角色**（是否按集推进 `episodic`、每一步读什么 `context`、作品交付什么）；
- 阶段可以增删、调序；按集阶段支持批次大小与承接窗口（`continuity = N`）；依据按阶段边界向上追溯；
- 阶段生成由服务直接调用 `ctx.llm`，**不经过 Agent Loop**（它是确定的流程）；编剧 Agent 通过工具调用引擎。

### 5.4 链运行时

- **链 = 一个包**：`chain.ts`（执行）+ `prompt.ts`（完整的提示词，包括人设）；新增链只需要新增一个目录并注册（mina V2 的结构）。
- **提示词三层**：系统协议（内置，不可编辑）+ 可插拔模块（用户可以编辑和启用）+ 输出协议（内置，不可编辑）。
- **生成 → 解析 → 修复**：统一实现一次（mina 曾经重复实现过三次，V2 中已经合并）；修复回合有次数上限；最终失败时返回可以理解的错误。
- **执行方式**：链作为 `ctx.jobs` 任务运行，发出进度事件（供 B5 的时间线卡片使用）；**运行在 Host 内，直接调用 `ctx.llm`**，不是 Agent。
- **LLM 兼容层**（ADR-0009）：桌面端不引入 Vercel AI SDK。`@hua/chains` 提供一个用 `ctx.llm` 实现的 `streamChainText`（签名与 mina 保持一致：流式文本、用量、取消、错误分类），移植过来的链代码基本不需要修改。
- **执行位置可替换**：`ChainExecutor` 接口有 local 和 cloud 两种实现。高级链的提示词如果需要保护，可以由云端执行（B8 提供环境，D5 决定）。
- **模型能力上限**从 B3 的 ModelSpec 读取，**不在链或编译器中重复定义**。

### 5.5 编译器（纯函数，移植 mina）

| 步骤 | 说明 |
|---|---|
| 引用语法解析 | 解析 `@img_…`、`@var_…`、`@voice_…`、`@upload_1` 等引用 |
| 引用解析 | 把引用键解析为具体的媒体（经过图片选择阶梯） |
| 槽位打包 | 按出现顺序把引用填入模型的媒体槽位 |
| 能力约束 | 超出模型能力上限时回退（例如参考图太多时，合并或降级），并给出警告 |
| token 渲染 | 把引用渲染为当前语言的 token（「图1」或「image1」）——**LLM 永远看不到位置 token** |
| 构建 PlanGraph | 生成计划项（带 identity），交给 B4 收敛插入 |

编译器没有副作用，用单元测试覆盖（目标覆盖率 90%）。

### 5.6 成片规划与参考片复刻

- `composePlanner`：根据分镜与已选定的镜头版本，生成剪辑清单（片段、入点出点、转场、配乐、字幕），交给 B2 的 `compose` 执行。接缝处的简单对齐规则沿用 mina 设计稿 37。
- 参考片复刻：视频理解（抽帧 + 多模态 LLM）→ 拆解为镜头 → 复刻层与出场替换（mina 设计稿 11、19），M3 之后进行。

## 6. 对外接口

```ts
interface StoryAssets {
  list(scope: AssetScope, filter?): AssetView[]
  get(id: AssetId): AssetDetail
  upsert(scope: AssetScope, input: AssetInput, origin): AssetView
  addImage(variantId: VariantId, mediaId: MediaObjectId, opts): AssetImage
  manifest(scope: AssetScope, opts?): { text: string; refs: RefIndex }
  resolveRef(scope: AssetScope, ref: string): ResolvedRef | undefined
}
interface Documents {
  create(scope, input): DocumentView
  read(id: DocumentId, opts?: { version?: number; range?: Range }): DocumentContent
  save(id: DocumentId, content: string, opts: { expectedVersion: number; author: Author; basisRefs?: BasisRef[] }): DocumentVersion
  history(id: DocumentId): DocumentVersionMeta[]
  staleness(id: DocumentId): BasisStaleness       // 上游已更新
}
interface Chains {
  list(): ChainDescriptor[]
  run(input: { chain: ChainKey; scope: ChainScope; intent: ChainIntent; idempotencyKey: string }, owner?: Agent): ChainRun   // job
  outcome(runId: ChainRunId): ChainOutcome | undefined
}
```

| 依赖 | 来自 |
|---|---|
| `ctx.llm` | harness（连接由 B3 注册） |
| `generation.spec`（能力上限） | B3 |
| `canvas.insertPlan`、节点类型注册 | B4 |
| `projects.assetScopeOf`、`mediaStore`、`compose` | B2 |
| PlanGraph、`@ref` 语法的 schema | B0 contracts |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `apps/api/src/modules/agent/chains` | 12,002 | 各条链的执行与提示词：**直接移植**，把 chat run 机制替换为 `ctx.jobs` + 进度事件；AI SDK 调用通过兼容层改为 `ctx.llm` |
| `apps/api/src/modules/agent/compiler` | 2,707 | **原样移植**（纯函数） |
| `apps/api/src/modules/agent/core` | 4,854 | 提示词组装引擎、上下文装配：移植；`streamChainText` 用 `ctx.llm` 重新实现（兼容层） |
| `apps/api/src/modules/story-assets`、`assets` | 3,410 + 2,239 | 资产模型、作用域、manifest：移植 |
| `apps/api/src/modules/series` | 5,539 | 文档、版本、修订：移植文档部分 |
| `apps/api/src/modules/screenwriting` | 15,737 | 剧本工作台引擎：M3 移植 |
| `apps/api/src/modules/reference-video`、`style-library` | 1,021 + 359 | 参考片、风格库：M3+ |
| `docs/design/agent-collaboration/*`、`script-workbench/*`、`workflow-capabilities`、`agent-plaza/11、15、19、22、24、29–40` | — | 设计依据 |

## 8. 分阶段交付

| 里程碑 | B7a | B7b |
|---|---|---|
| M1 | 资产、文档的模块规格 | 熟悉链与编译器；规格 |
| M2 | storyAssets、documents（含 basis）；配合 B6 的工具与 B5 的资产板、编辑器 | 链运行时骨架；编译器移植与测试 |
| M3 | playbooks 引擎 | 全部链（screenplay、style、assets_extract、storyboard、shots_compile、review、watch）；提示词包；成片规划 |
| M3+ | — | 参考片复刻；云端执行（配合 B8） |

## 9. 验收标准

- 编译器：mina 已有的编译器测试全部迁移并通过；
- 每条链：录制回放测试（固定输入 → 稳定输出 → 稳定的 PlanGraph）；修复回合有覆盖；
- 「一句话成片」演示：从一句话到剧本、资产、分镜、镜头计划、出图、出视频、成片，过程中每个审阅点可以由人修改，修改后下游正确地标记为过期；
- 文档：并发保存冲突能被检测到；任何替换都可以恢复；
- 剧本工作台：mina 的引擎测试迁移并通过。

## 10. 风险

| 风险 | 应对 |
|---|---|
| 移植体量大（约 5 万行），依赖 mina 的 chat run 与 PG | 先移植纯逻辑（编译器、提示词），再替换运行机制；按链逐条迁移 |
| 提示词在桌面端可以被提取 | 高级链支持云端执行（D5 决定）；基础链本地运行 |
| 链的质量依赖具体模型 | 每条链都有录制回放测试 + 灰度阶段起每周真实模型评测（与 B6 的评测体系共用） |
