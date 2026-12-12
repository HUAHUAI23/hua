# Agent 协作架构 V2 重构方案

状态：已实施 M1–M5（2026-06-12，提案于 2026-06-11；M6 意图路由按方案标注保持可选未实施）。
2026-06-12 第二轮工程优化：系统协议改为每链从原子片段显式组合
（identity / reference grammar / manifest 契约），删除单体基座
`creativeAgentProtocol`；conversation.general 的真实系统提示词归链包所有
（app 装配从链导入）；continuity 默认模块移至 `chains/shared/`；新增
`assembleSystemForChain` / `requireChainScope` / `withPhase` 三个核心原语
消除执行器样板；`failedPlanItem` 并入 shot-generation。
2026-06-12 第三轮（提示词完全自治）：删除 `core/prompting/fragments.ts`，
每条链统一为 `chain.ts`（执行）+ `prompt.ts`（完整提示词面，含各自人设）；
@ref 文法提示文档移入 contracts 与 `ReferenceTokenRegex` 同文件，
manifest 格式提示文档移入 `core/context/asset-manifest.ts` 与
`buildAssetManifest` 同文件（协议两端同文件锁死同步）；core/prompting
只剩机制（组装引擎、默认模块 id、locale→语言名数据）。本文是对 `apps/api/src/modules/agent` 及其周边
（story-assets、web agent-chat）的整体重构方案，覆盖五个已确认的问题，
并给出目标架构、数据迁移与里程碑。V1 设计见本目录 01–05；本文不推翻
V1 的固定决策（自由创作层 + 确定性编译层、Yjs 客户端插入、durable run、
@ref 引用协议），只重组工程结构并补齐缺失链路。

---

## 1. 问题诊断

### P1 — 缺少"文本 → 资产"链路

`assets.curation` 只覆盖"上传图片/音频 → 分析 → 绑定到资产"。用户上传
剧本、小说、分镜脚本时没有任何链路做人物/场景/道具抽取，更没有
"抽取 → 生成图像节点上画布 → 跑完结果回绑为项目资产"的闭环。
Lumina 在 `pipelines/task/{entity-extract,scene-extract}` 实现了这条链：
结构化抽取（与既有实体对账的 delta：new / update / mention / unresolved）
→ 并发生成每个实体的图像提示词（含变体）→ 确定性归一（角色三视图、
场景/道具负面词、变体裁剪）→ 产出 TaskGraph 到画布。

### P2 — 缺少项目风格链路

Lumina 有 `pipelines/project/style.ts`：从文本 + 参考图提炼
`{summary, image:{prompt,negativePrompt}, video:{...}, referenceNotes}`
并持久化为项目风格档案。Mina 完全没有风格概念——generation profile 只管
模型选择，不管创作风格；production 链生成的提示词没有任何风格一致性约束。

### P3 — 资产作用域强绑项目

`story_assets.project_id NOT NULL`（schema.ts:580）。后果：

- `assets.curation` 在独立画布上直接抛错
  （asset-curation.chain.ts:42 "requires the canvas to belong to a project"）；
- production 链在独立画布上 `storyAssets = []`，@ref 协议整体失效；
- 做一条广告、一个小短篇必须先建项目，违背产品直觉。

正确语义：**每个画布永远解析到唯一一个资产作用域**——画布在项目内时用
项目资产；独立画布用画布自己的资产集；加入/脱离项目时作用域随之切换。

### P4 — 工程化组织不到位

一条链路的代码散在 4–5 个中央文件里：

| 内容 | 现位置 | 问题 |
|---|---|---|
| 链定义 | `chains/chain-registry.ts` 中央数组 | 新增链要改中央文件 |
| 执行器 | `chains/chain-executors.ts` 中央 map | 同上 |
| 系统协议 | `prompts/system-protocols.ts` 一个 `Record<ChainKey,string>` | 所有链的系统提示词挤在一个文件 |
| 输出协议 | `prompts/output-protocols.ts` 同上 | 同上 |
| 链逻辑 | `chains/<family>/<chain>.chain.ts` | 唯一在自己目录的部分 |

另外：

- `production/production-shared.ts`（379 行）是 grab-bag：作用域解析、
  upload refs、manifest 文本、LLM 调用、协议修复、plan 聚合、持久化全在一起，
  且被 assets 链跨 family 引用（curation 链 import production 的
  `projectIdForInput/uploadReferences`）。
- "生成 → 解析 → 修复"循环重复实现了三遍：curation 的 fence-regex + 手写
  repair、`parseStoryboardWithRepair`、`parseShotProductionWithRepair`，
  各自拼修复提示词。
- `contextNeeds` 只是声明，没有任何机制按声明装配上下文；每个执行器手动
  重复 resolve project / 拉资产 / 拉 profile / 组 manifest。

### P5 — 已实现的能力没有入口

- 项目资产页：`/projects/:projectId/story-assets` 路由存在，但画布/聊天面板
  没有任何入口，独立画布更是无处可看。
- Agent 设置（generation profile、prompt modules）：`/account/agent` 路由
  存在，同样没有从 AI 聊天面板进入的入口。

---

## 2. 目标架构总览

```
chat 消息 (chainKey 显式选择，后续可加路由)
   │
   ▼
AgentResponder ──► ChainRegistry（由 ChainModule[] 自动构建）
   │
   ▼
ChainModule（链即包：定义 + 提示词 + 执行器同目录）
   │  ├─ core/runtime  runProtocolCompletion（生成→解析→修复 通用循环）
   │  ├─ core/context  AssetScope 解析 / manifest / uploads / 邻窗
   │  └─ core/prompting 三层组装引擎 + 共享 prompt 片段
   ▼
结果（text / asset_changes / plan）
   │ plan → compiler（不变）→ PlanGraph → web Yjs 插入（不变）
   │ plan 节点可携带 assetBinding → 任务完成后回绑 story asset
   ▼
持久化（agent_plans / story_assets(scope 化) / style_profiles(新)）
```

设计参照：

- [Anthropic — Building Effective Agents](https://www.anthropic.com/research/building-effective-agents)：
  保持"固定 workflow 优先于自治 agent"的取向不变。本方案中
  extract 链 = prompt chaining + parallelization；未来意图路由 = routing；
  不引入框架，直接用 `ai` SDK 原语。
- Claude Code / Codex 的工程形态：**能力即包**（skill/command 自包含全部
  提示词与资源）、薄 harness 厚约定、registry 由模块装配而非中央枚举、
  LLM 调用外面包确定性外壳（解析 + 修复 + 上限）。
- Lumina 的教训：中央 prompt catalog（i18n generated json）让提示词远离
  链路、难以演进——V2 反其道，提示词与链同目录；但保留 Lumina
  pipelines 目录形态（每条 pipeline 自带 prompt/schema/normalizer）。

---

## 3. 方案 A：模块重组（P4）

### 3.1 目标目录

```
modules/agent/
├── core/                            # 链路框架，与任何具体链无关
│   ├── chain-module.ts              # ChainModule 接口 + 类型
│   ├── chain-registry.ts            # ChainModule[] → catalog + executor map
│   ├── runtime/
│   │   ├── llm-call.ts              # requireChainModel / generateChainText
│   │   ├── protocol-completion.ts   # runProtocolCompletion：生成→解析→修复
│   │   ├── phase-events.ts          # publishPhase / runId
│   │   └── messages.ts              # 历史→ModelMessage、latestUserText、附件读取
│   ├── prompting/
│   │   ├── assemble-prompt.ts       # 三层组装引擎（协议来自 ChainModule）
│   │   └── fragments.ts             # 共享片段：reference grammar、manifest 契约、输出语言
│   └── context/
│       ├── asset-scope.ts           # resolveAssetScope（见方案 B）
│       ├── chain-context.ts         # 按 contextNeeds 装配 ChainContext
│       ├── asset-manifest.ts        # （自 context/ 平移）
│       ├── uploads.ts               # uploadReferences（自 production-shared 抽出）
│       └── neighbor-window.ts
├── chains/
│   ├── conversation/general/chain.ts
│   ├── writing/
│   │   ├── novel/{chain.ts, prompt.ts}
│   │   ├── screenplay/{chain.ts, prompt.ts}
│   │   └── storyboard/{chain.ts, prompt.ts}
│   ├── assets/
│   │   ├── curation/{chain.ts, prompt.ts, schema.ts}
│   │   └── extract/                 # 新，见方案 C
│   │       ├── chain.ts
│   │       ├── prompt.ts
│   │       ├── schema.ts
│   │       ├── delta.ts
│   │       └── image-prompt-rules.ts
│   ├── style/
│   │   └── bind/{chain.ts, prompt.ts, schema.ts}   # 新，见方案 D
│   └── production/
│       ├── shared/                  # production-shared 拆分后仅服务本 family
│       │   ├── plan-persist.ts      # persistProductionPlan / aggregatePlanStatus
│       │   └── shot-generation.ts   # generateShotProduction / 协议修复包装
│       ├── single-shot/{chain.ts, prompt.ts}
│       └── storyboard-to-video/{chain.ts, prompt.ts}
├── compiler/                        # 不动；M4 增加风格注入
├── services/                        # agent-plans / generation-profile / prompt-modules / style-profile(新)
├── repositories/
├── agent-responder.ts               # 不变（仍是 chainKey → executor 薄分发）
└── agent.routes.ts
```

### 3.2 ChainModule：链即包

```ts
// core/chain-module.ts
export interface ChainModule {
  definition: ChainDefinition            // key/family/resultKind/contextNeeds/i18n keys
  /** 本链系统协议（不含共享片段；组装引擎负责拼 reference grammar 等） */
  systemProtocol: (locale: MinaLocale) => string
  /** 本链输出协议（用户不可编辑） */
  outputProtocol: string
  createExecutor: (deps: ChainRuntimeDeps) => ChainExecutor
}
```

```ts
// core/chain-registry.ts —— 唯一的"中央"文件，只做装配
import { generalConversationChain } from '../chains/conversation/general/chain'
// ... 每链一行 import
export const chainModules: ChainModule[] = [ /* 每链一行 */ ]
```

不变量：**新增一条链 = 新建一个目录 + registry 里加一行**。
`prompts/system-protocols.ts`、`prompts/output-protocols.ts`、
`chains/chain-executors.ts`、`chains/chain-registry.ts`（旧版）删除。
`prompts/default-modules.ts`（插拔模块种子）拆到各链 `prompt.ts` 导出，
registry 聚合。

共享层只保留真正整体级的东西（与用户要求一致）：AI 流/durable run 机制、
事件发射（phase-events）、消息上下文拼装（messages/context）、提示词组装
引擎与共享片段（reference grammar、manifest 契约）、协议修复循环、编译器。
其余一切（链系统提示词、输出协议、schema、归一化、apply 逻辑）住在链目录。

### 3.3 runProtocolCompletion：统一"生成→解析→修复"

```ts
// core/runtime/protocol-completion.ts
export interface ProtocolCompletionInput<T> {
  system: string
  messages: ModelMessage[]
  parse: (raw: string) => { ok: true; value: T } | { ok: false; errors: string[] }
  buildRepairPrompt: (raw: string, errors: string[]) => string
  phase: string                       // e.g. 'curation.generate'
  maxRepairs?: number                 // 默认 1
}
export const runProtocolCompletion: <T>(deps, input, ctx) => Promise<T>
```

curation 的 JSON 解析、storyboard 协议、shot production 协议全部改走这里；
phase 事件（`*.generate` / `*.repair`）由它统一发射。三处重复实现删除。

### 3.4 按 contextNeeds 装配上下文

```ts
// core/context/chain-context.ts
export interface ChainContext {
  scope?: AssetScope                  // 见方案 B
  storyAssets: StoryAsset[]
  manifestText: string
  uploads: CompileUploadReference[]
  generationProfile?: GenerationProfile
  styleProfile?: StyleProfile         // M4
}
export const buildChainContext = (deps, input, needs: ChainContextNeeds) => Promise<ChainContext>
```

`contextNeeds` 从"文档"变成"行为"：执行器不再各自手写
resolve project / listAssets / resolve profile。`ChainContextNeeds` 增加
`styleProfile: boolean`。

### 3.5 测试组织

- 链测试与链同目录（`chains/assets/extract/chain.test.ts`），用既有
  fake repository/doubles；
- `core/` 单测独立；
- 现有 `agent-responder.test.ts`、`compiler.test.ts` 行为不变，作为
  重组的回归护栏（M1 验收 = 全部测试零修改通过，除 import 路径）。

---

## 4. 方案 B：资产作用域 AssetScope（P3）

### 4.1 域模型

```ts
export type AssetScope =
  | { type: 'project'; id: string }
  | { type: 'workflow'; id: string }

// core/context/asset-scope.ts
export const resolveAssetScope = async (deps, accountId, workflowId?) => {
  if (!workflowId) return undefined
  const membership = await deps.projectRepository.findWorkflowMembership(accountId, workflowId)
  return membership
    ? { type: 'project', id: membership.projectId }
    : { type: 'workflow', id: workflowId }
}
```

规则（与产品语义一致）：

1. 画布属于项目 → 所有链用项目资产（项目内所有画布共享，现状不变）。
2. 独立画布 → 用画布自己的资产集，全部链路（curation/extract/production/style）
   照常可用。`assets.curation` 的 "requires project" 报错删除。
3. 画布加入项目 → 链路即刻切到项目 scope；画布私有资产**保留休眠**，
   不自动合并。提供显式动作"将画布资产导入项目"（refKey 冲突自动
   加后缀改名，返回改名清单）。
4. 画布脱离项目 → 回退画布 scope（休眠资产复活）；项目资产留在项目。
5. generation profile 维持 account → project 解析；独立画布落在 account 级
   （现有 fallback 已覆盖，不加 workflow 级，避免三层配置复杂度）。

### 4.2 Schema 迁移（开发期，直接改列不留兼容）

```
story_assets:
  - project_id NOT NULL                      （删除）
  + scope_type text NOT NULL                 ('project' | 'workflow')
  + scope_id   text NOT NULL
  索引:
  - story_assets_project_type_idx            → (scope_type, scope_id, asset_type, updated_at)
  - story_assets_project_ref_key_uidx        → unique(scope_type, scope_id, ref_key) where deleted_at is null
迁移: UPDATE story_assets SET scope_type='project', scope_id=project_id
```

`story_asset_images` / `story_asset_voices` 不变（跟随父资产）。
polymorphic scope_id 放弃外键，靠服务层校验 + 删除钩子
（项目/画布删除时级联软删资产）；这是 scope 多态的标准取舍。

### 4.3 API / 合约

- contracts `story-assets`：list/create 等入参 `projectId` → `scope`
  （`{ type, id }`）；
- routes：`/projects/:projectId/story-assets` 保留为 project scope 的
  便捷别名，新增 `/workflows/:workflowId/story-assets`（内部统一走
  scope 化 service）；
- `storyAssetsService.applyCurationOperations` 改收 `scope`。

---

## 5. 方案 C：新链路 `assets.extract`（P1）

文本（剧本/小说/分镜，粘贴或 document 附件）→ 抽取人物/场景/道具 →
落资产记录 → 为缺主图的资产生成图像节点上画布 → 节点跑完回绑为资产图。

### 5.1 链定义

```
key: assets.extract          family: assets        resultKind: plan
contextNeeds: { attachments: true, storyAssets: true, generationProfile: true, styleProfile: true }
```

### 5.2 执行流（prompt chaining + parallelization）

```
phase extract.entities      1 次 LLM 调用（runProtocolCompletion，JSON 协议）
        │  输入：资产 manifest + 源文本；输出 delta：
        │  { newEntities[], existingUpdates[], existingMentions[], unresolved[] }
        ▼
delta.ts 确定性归一        去重 / 过滤未知 ref / attributes 归一（纯函数，单测覆盖）
        ▼
落资产记录                  复用 storyAssetsService（create + update description/attributes）
        ▼
phase extract.image_prompts 对每个无 identity-anchor 图的资产并发（p-limit≤3）
        │  各 1 次 LLM 调用 → { basePrompt, negativePrompt, variants[] }
        ▼
image-prompt-rules.ts       确定性兜底（借鉴 Lumina entity-extract）：
        │  角色强制三视图提示；场景/道具强制负面词合并；变体裁剪与 key 归一
        ▼
编译 PlanGraph              每个变体 → image_generation 节点
        │  （capability.imageTaskDraft 已支持，plan-graph-builder 复用）
        │  节点新增 assetBinding: { assetRef, role: 'identity_anchor'|'reference', variantKey }
        ▼
persistProductionPlan 同款持久化 → parts: [asset_changes, plan, text 摘要]
```

输出协议、抽取 schema、图像提示词 schema、负面词规则全部住在
`chains/assets/extract/` 内。

### 5.3 结果回绑（节点 → 资产）

遵守固定决策"服务器永不写画布"，回绑同样走客户端：

1. contracts `PlanNode` 增加可选 `assetBinding`；
2. web 插入 plan 时把 `assetBinding` 写进节点 data（Yjs）；
3. 画布已有任务完成事实流（media preview 的 facts 通道）；节点任务成功且
   带 `assetBinding` 时，web 调 `story-assets` bind-image API
   （`mediaObjectId` 来自任务产物），按 role 落为该资产的图，幂等
   （同 mediaObjectId 重复绑定忽略）；
4. 绑定成功后资产面板（方案 E）失效刷新。

### 5.4 `assets.curation` 的关系

curation（图片上传驱动）与 extract（文本驱动）并列在 assets family，
共用 schema 片段与 applyCurationOperations；不合并成一条链——输入形态、
输出协议、修复策略都不同，合并只会做回 grab-bag。

---

## 6. 方案 D：风格链路 `style.bind` + 编译期注入（P2）

### 6.1 链定义

```
key: style.bind              family: style         resultKind: text
contextNeeds: { attachments: true, storyAssets: false, generationProfile: false, styleProfile: true }
```

输入：风格描述文本 和/或 参考图。输出协议（JSON）：

```json
{ "summary": "...",
  "image": { "prompt": "...", "negativePrompt": "..." },
  "video": { "prompt": "...", "negativePrompt": "..." },
  "referenceNotes": ["..."] }
```

落库后回复 markdown 风格卡（summary + 两个 prompt 块），并在已有风格时
支持"在现有风格基础上修改"（把现风格塞进上下文）。

### 6.2 存储

新表 `style_profiles`（不并入 generation_profiles：一个管模型选择，
一个管创作风格，演进节奏不同）：

```
style_profiles:
  id, account_id, scope_type, scope_id,        unique(scope_type, scope_id)
  summary text, image_profile jsonb, video_profile jsonb,
  reference_notes jsonb, source_text text, timestamps
```

scope 规则与 story_assets 完全一致（方案 B）。
新增 `services/style-profile.service.ts` + repository + routes（CRUD）。

### 6.3 两个注入点

1. **创作层（柔性）**：`buildChainContext` 把 style summary 附在 manifest
   旁（`## Project style` 段），writing / production 链写作时贴风格。
2. **编译层（确定性）**：`compile-shot` 将 `image_profile/video_profile`
   的 prompt 追加到对应 taskDraft prompt、合并 negativePrompt，并记
   adjustment `style_applied`——风格一致性不依赖模型自觉，符合
   "确定性归编译层"的核心原则。extract 链生成的资产图节点同样注入
   image 风格。

---

## 7. 方案 E：前端入口（P5）

入口集中在 AI 聊天面板（AgentChatOverlay）头部，项目画布与独立画布
一致可用（scope 自动解析）：

```
┌─ AI 聊天面板 ──────────────────────────┐
│  ⌁ Agent   [资产 ▣]  [设置 ⚙]   [×]  │
│  ────────────────────────────────────  │
│  …消息流（plan 卡片 / asset_changes 卡片）│
│  [链选择器][输入框…………………][发送]      │
└────────────────────────────────────────┘
```

1. **资产入口 → 侧栏 Sheet（不是 modal）**：浏览资产时通常还要继续对话/
   看画布，抽屉不打断；内容复用 `story-assets-page` 的 board 组件，
   改造为 scope-aware（接收 `scope` 而非 `projectId`）。支持增删改、
   设主图、看图集/声音。`asset_changes` 消息卡片加"查看资产"按钮直达。
2. **设置入口 → Dialog，三个 tab**：
   - 生成配置：复用 `/account/agent` 的 generation profile 表单
     （展示当前解析层级：项目覆盖/账户默认）；
   - 提示词模块：按链分组的插拔模块列表（启用/排序/编辑），复用现有
     prompt-modules API；
   - 风格：展示当前 scope 的风格卡；"生成/更新风格"按钮即向聊天发起
     `style.bind` 链消息（入口归链路，不做独立表单）。
3. `/account/agent`、`/projects/:id/story-assets` 两个全页路由保留，
   组件下沉到 feature 共享后两边复用。

---

## 8. 可选（M6）：意图路由

现状：用户在 composer 手动选链（默认 conversation.general）。保留显式
选择为第一交互；后续加 Anthropic routing 模式的轻路由：默认链先做一次
小分类调用（或在 conversation.general 系统协议里产出"建议链"标记），
聊天回复中渲染"用 assets.extract 处理这份剧本？"的一键切换建议。
不做隐式自动切换——链有副作用（写资产、上节点），显式确认更安全。

---

## 9. 里程碑

| # | 内容 | 验收 |
|---|------|------|
| M1 | 模块重组：ChainModule 化、提示词归链目录、runProtocolCompletion、production-shared 拆分、buildChainContext | 纯重构零行为变化；现有 agent/compiler/chat 测试全绿（仅 import 路径变） |
| M2 | AssetScope：schema 迁移、scope 化 service/routes/contracts、curation 解除项目限制、画布资产导入项目动作 | 独立画布上 curation/production 全链可用；项目画布行为不变 |
| M3 | `assets.extract` 链 + PlanNode.assetBinding + web 回绑 | 上传剧本 → 资产记录落库 + 画布出现图像节点 → 节点完成后图自动绑回资产 |
| M4 | `style.bind` 链 + style_profiles + 创作层/编译层双注入 | 设定风格后，production/extract 产出的节点 prompt 带风格段且记录 adjustment |
| M5 | 前端入口：资产抽屉 + 设置 Dialog（三 tab） | 两类画布的聊天面板均可直达资产与配置 |
| M6 | （可选）意图路由建议 | 默认链可建议切换目标链，一键确认 |

依赖关系：M2 → M3/M4（scope 先行）；M1 与 M2 可并行；M5 依赖 M2
（scope-aware 资产 API），其 UI 骨架可提前。

## 10. 明确不做

- 不引入 LangChain/LangGraph 等框架——现有 `ai` SDK 原语 + durable run 足够，
  符合"最简单可行"原则；
- 不做第二张 run 表、不改 Yjs 所有权、不让服务器写画布（V1 固定决策）；
- 不自动合并画布资产进项目（仅显式导入）；
- 不把 curation 与 extract 合并为一条链。
