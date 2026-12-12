# 02 — 指令系统（Script Playbook）

> 2026-09-23：步骤输出、上下文、默认编译包与历史恢复已改为独立步骤模型，现行规则见 [独立步骤文本与版本化编排](../script-step-isolation/README.md)。本文下方的共享小节、旧模板和自动上下文描述仅保留为历史设计。

> 用户要能"像写 skill 一样写指令"，但写的是业务方法：一份阶段总指令、
> 一批模块、一套步骤编排。本篇定义这三样东西的规格、初始化模板与账户数据，
> 以及它们如何变成实际发给模型的提示词。

## 1. 三个可编辑对象

```text
ScriptPlaybook（方法配置 · 账户拥有 · 绑定到某部剧本）
├── locale                          初始化种子语言，只确定一次
├── stages[4]                       阶段总指令 + 步骤编排 + 交付骨架
│     ├── instruction: markdown     「你是商业故事总策划…」（剥离内嵌模块库后的总指令）
│     ├── deliverable: Section[]    交付文档骨架：段落 id / 标题 / 占位提示
│     ├── gate?: { ... }            阶段门（S3 = 总集数）
│     ├── batching?: { unit, size, startStep }   S3 = episode/5/步1，S4 = episode/1/步1
│     └── steps: Step[]             编排：每步激活哪些模块、写哪一段、怎么卡
└── modules[]                       M01–M41（可增删改），每个 = frontmatter + 正文
```

三者的边界：**总指令说"我是谁、怎么和人协作"；模块说"某一条判定规则怎么
执行"；编排说"第几步用哪几条规则、产出写到哪、卡不卡人"。**
把编排写进总指令（原方法文档的做法）在 Word 时代是必要的，在系统里有害：
流程状态由引擎持有，总指令里再写一遍会和 `steps` 打架。

## 2. 为什么不复用制片工作台的 prompt package

现有的 prompt package 是「账户级、按链、扁平模块列表」，它解决的是"这条链
的通用工作方法"。方法包要解决的是"这部剧的创作方法与流程编排"，两者在三个
维度上不兼容：

| | prompt package | script playbook |
|---|---|---|
| 单元 | 一条链下的一个模块（名 + 正文 + 启用位） | 一个带 `kind`/`validators` 的模块 + 显式步骤输出绑定 |
| 作用范围 | 账户，单一激活包 | 账户拥有，**绑定到某部剧本** |
| 装配方式 | 一条链的全部启用模块，一次性拼进 system | **按步骤**取固定模块 + 白名单动态激活 |
| 约束 | 无（自由文本） | 保存时校验模块引用、段落归属、卡点策略、校验器 id |

强行合并的结果是给 prompt package 长出 step/section/validator 三个它不需要
的概念，同时让两个可编辑层在同一条链上争夺中间层——这正是四阶法原文要求
"删掉总指令里内嵌模块库"的同一类 bug。所以**两套体系并存、互不引用**：
制片工作台的链继续用 prompt package，剧本工作台只认方法包。

## 3. Step 的规格

```ts
export interface PlaybookStep {
  no: number
  title: string
  /** 固定激活：对应总指令里「第 X 步（激活 M04, M05, M06）」。 */
  modules: ModuleKey[]
  /** 动态激活白名单：只有这些允许被路由临时拉进来。 */
  mayActivate?: ModuleKey[]
  /**
   * 本步的文档输出。cursor_each 会对当前批次每集生成一个独立补丁；
   * transform 允许 S4 按“草稿 → 精修 → 定稿”顺序改写同一节。
   */
  writes?: Array<{
    docType: ScriptDocumentType
    sectionId: SectionId
    scope: 'stage' | 'cursor_each'
    mode: 'replace' | 'transform'
  }>
  /** 本步额外需要的上下文切片（上游产物默认已在）。 */
  reads?: ContextSliceKey[]
  /** required = 暂停等待人工确认；auto_if_clean = 无违规时自动提交并继续。 */
  checkpoint: 'required' | 'auto_if_clean'
  /** 诊断展示模板（章节名），决定 step_report 记录的结构。 */
  report?: { sections: Array<{ id: string; title: string }> }
}
```

保存时校验，违反即拒绝：

1. `modules` / `mayActivate` 里的每个 key 必须存在于本包（内建或用户新增）。
2. `writes[].docType/sectionId` 必须存在于本阶段 `deliverable`，
   `cursor_each` 只允许用于分集文档。
3. 同一 section 可以有一个 `replace` 写入者；多步连续改写必须显式标为
   `transform`，且步号严格递增。这是 S4 草稿、精修、定稿的正常语义，
   不能被“每节只写一次”的规则误杀。
4. 一步产出多份文档（S3 默认 5 集）时，所有补丁属于同一
   Checkpoint；引擎必须原子接受或原子保持待决，不能只推进部分集。
5. 每个阶段允许 1–12 个步骤，`no` 必须从 1 连续；每步至少有一个固定模块。
   `checkpoint` 可由用户选择 `required` 或 `auto_if_clean`；后者遇到任意警告仍停下。
6. 初始方法采用 5/6/6/6 步，但这只是种子配置，不是运行时硬编码。S1/S2 禁止批处理，S3 固定
   `size=5,startStep=1` 并要求总集数门，S4 固定 `size=1,startStep=1`。

## 3.1 阶段总指令里能留什么（2026-09-03 修订）

`instruction` 只说**我是谁**和**本阶段的红线**。原始方法文档是聊天时代的
提示词，它还写了四件引擎已经拥有的事，逐字搬进来会让模型和 runtime 打架：

| 原文小节 | 为什么必须剥掉 |
|---|---|
| `[内置专用模块库 (M01–M10)]` | 模块正文由 ModuleRegistry 按步骤注入；留着等于每次调用都把整个模块库发两遍 |
| `[全局控制总线与流式工作流]` / `[X 步…推进细则]` | 步骤顺序与 Checkpoint 由 `steps` 和状态机持有；模型在这里自己编排就会自行推进 |
| `[流式谈话与动态激活机制]` 里的状态框 | `[当前步骤]/[激活模块]/[当前状态]` 是 UI，由结构化字段渲染（06 篇 P3） |
| `[定稿…输出模板]` | 一次补丁只替换某一段的**正文**；整篇模板会让模型把标题和锚点重复写进段落里 |

`method-pack/compile.ts` 的 `stripStageChoreography` 按小节标题白名单实现这条
规则：保留 `[角色定义]` 与 `[硬性视听红线 - 拦截小说腔]`，其余整段丢弃。
模块 M26–M41 只发表在阶段原文里，所以**先抽模块，再剥编排**。
`playbook-resolution.test.ts` 反向断言：四份指令都不得含上表任一小节，
且长度 < 1000 字符（剥离前 S1 是 4573 字符）。

## 4. Module 的规格：文件即规格 + 三级渐进披露

**元数据常驻、正文按需、附件再按需**。现有 M01–M41 文档正文可原样搬入，
只需补 frontmatter。

```markdown
<!-- method-pack/zh-Hans/modules/M15.md -->
---
key: M15
stage: 2
name: 双指针「至暗归零」检测器
kind: auditor
purpose: 强制审查危机序列的 R/E 是否双双归零，势能不足则退回重写
activateWhen:
  - 用户改动了危机序列或至暗时刻的事件
  - 下游模块报告高潮爆发力不足
reads: [outline.sequences, outline.pointers]
redlines:
  - 主角保留任何可自由支配的退路即判 FAIL
  - 归零必须由外力造成，禁止主角主动放弃
validators: [m15.pointers-zeroed, m15.tension-collapse]
modelTier: main            # fast | main | judge
version: 3
---
## 处理算法 SOP
（原模块文档第 4 节原样搬运，不改写、不"优化措辞"）
```

`ModuleManifest`（L1，常驻，几百 token 覆盖 41 个模块）= frontmatter；
`ModuleSpec`（L2，命中后读，带 LRU + 内容哈希）= 正文；
`refs/`（L3，按需）= 示例与反例。

### 4.1 kind 决定运行方式

| kind | 契约 | 运行方式 | 代表 |
|---|---|---|---|
| `classifier` | 受限枚举 | fast 档 + 枚举出参 | M01 受众三分类、M06 驱动、M22 QDN 编码 |
| `generator` | 产出结构化片段 | main 档 + 协议解析 | M07 人设卡、M12 十序列、M13 八要素 |
| `auditor` | 吃产物吐判决 + 违规 + A/B | **优先确定性校验器**，不足部分交判官 | M05 M09 M10 M15 M18 M20 M23 M33 M34 M40 |
| `transformer` | 受约束重写文本 | main 档 + 定点 splice | M35 台词滤网、M36 动作、M38 过渡、M39 剪辑 |
| `planner` | 分配方案 / 数值曲线 | **算术为主**，模型只补语义 | M21 切集、M16 密度、M11 双指针 |

`kind` 定错，后面的 schema、校验、模型档位全歪——迁移 SOP 第 1 步就是定它（§7）。

### 4.2 validators：用户能编排，但不能凭空造校验器

`validators` 里的每个 id 必须存在于代码侧注册表
（`modules/screenwriting/validators/registry.ts`）。保存方法包时校验，
未知 id 直接 400；编排 UI 里 validators 是**多选**而非文本框。

这条约束是整个设计的承重墙：

- 用户获得的自由是**改措辞、增删模块、改编排、改红线文字**；
- 用户拿不到的是**编造一条"系统会强制执行"的规则**——强制执行来自纯函数
  单测，不来自提示词里的祈使句；
- 用户新增的模块 `validators: []`，就是一条纯提示词模块，行为可预期。

校验器目录见 04 篇 §4。词表类校验器（M10 去水词、M33 去小说腔）的词表是
数据，模块可以通过 `params.wordlistAppend` **追加**条目，但不能删内建条目。

### 4.3 modelTier

`fast`（路由与分类）/ `main`（生成与改写）/ `judge`（判官）。写在 frontmatter，
调优不改代码。三档在 `ModelGateway` 里映射到配置（03 篇 §6），未配置时全部
回落到主模型——**不配置也能跑**是硬要求。

## 5. 默认方法包与内部初始化模板

```text
apps/api/src/modules/screenwriting/method-pack/
├── pack.md                          方法包名称与说明
├── en/
│   ├── stages/S1.md … S4.md         总指令 + deliverable + steps（YAML frontmatter）
│   └── modules/M01.md … M41.md
└── zh-Hans/  同上
            │  bun run method-pack:compile
            ▼
        generated.ts（gitignored，plain TS 数据）
            │
            └─► ModuleRegistry           运行时解析、L1 清单、L2 正文 LRU、内容指纹
```

作者改 markdown → 编译成 TS → 打进 bundle，**服务端运行时不读盘**。
`loader.ts` / `compile.ts` 是构建期专用，运行时代码不得 import。编译步骤挂到
`dev` / `build` / `typecheck` / `test` 脚本。

> 这套机制与制片工作台的 `prompt-pack/` 是**同构而非同一份代码**：
> 借用的是已被验证的工程做法（markdown 编译进 bundle、缺文件即编译失败），
> 不是共用实现——两边的文件结构与校验规则不同，强行共用一个 loader 会让
> 两组格式约束互相牵制。

### 5.1 对外只有一种方法包

用户第一次打开方法包库或第一次新建剧本时，服务端会幂等创建一个账户拥有的
默认方法包。它与后来创建的方法包能力相同：都可以改阶段指令、调整步骤模块、
新增模块和删除模块。产品界面不展示「内建方法」「覆盖」「派生」或
「恢复内建」；这些不是用户完成创作所需的概念。

新建方法包时选择一次中文或英文种子；方法包只维护这一份内容，不随界面语言
切换。复制已有方法包时沿用源包语言，不创建第二份隐藏副本。
删除仍被任一步骤引用的模块会返回 `SCRIPT_PLAYBOOK_MODULE_IN_USE`；用户需要先
从步骤中移除并保存编排。自建模块删除对应数据行，初始模块删除在内部记录为
`isEnabled=false`，两种操作对用户都统一显示为「删除模块」。

### 5.2 内部解析顺序：稀疏存储

```text
resolvePlaybook(playbookId) =
    方法包 locale 对应的初始化模板（method-pack 编译产物，仅内部可见）
  ⊕ 该包 script_playbook_stages 行（存在则整段替换该阶段）
  ⊕ 该包 script_playbook_modules 行（按 moduleKey 覆盖 / 新增）
  ⊖ 标记 isEnabled = false 的模块
```

稀疏存储是服务端的实现细节：没有修改的初始内容由编译产物补齐，已修改、
新增或删除的模块由账户行表达。API 合并后始终返回完整有效方法；前端不读取
`source` 来制造第二套产品概念。创建新方法包时只复制源包的账户行，解析结果
仍是完整方法，避免无意义地复制全部模板正文。

### 5.3 绑定到剧本

Creating a script binds the chosen method package, or the account's current default when
no choice is submitted. The account default only preselects new scripts; changing it never
rebinds existing scripts. The binding cannot be changed after creation. Legacy null
`playbook_id` values resolve through the current account default until backfilled. Audit them before release with
`bun --filter @mina/api db:upgrade:script-method-bindings`; pass `--execute` to apply the backfill.

Starting a stage pins the resolved fingerprint in `script_stage_runs.playbook_version_tag`
and the resolved stages and module bodies in `playbook_snapshot`. Later stages continue
using the same bound package. Editing it affects unstarted stages; started stages restore
their snapshots unless the script is configured to follow the latest method or the author
explicitly reruns with an update to that same package. Every generated document version retains
its module fingerprints in `script_step_runs` for traceability (03, §8).

## 6. 提示词怎么拼：三层，方法包只占中间层

```text
## 1. 系统协议        ← 引擎代码（engine/prompting/system-protocol.ts）
    Checkpoint 与段落写入规则 + 剧本 locale 对应的输出语言（不翻译方法内容）
## 2. 方法层          ← 方法包
    2.0 阶段总指令（instruction）
    2.1 本步固定模块正文（按 key 升序）
    2.2 本步动态激活模块正文（按 key 升序）
## 3. 输出协议        ← 引擎代码（engine/prompting/output-protocol.ts）
    交付段落封套、诊断报告封套、违规项与 A/B 方案字段、记录块 id 规则
```

拼装顺序是成本问题不是审美问题（03 篇 §9）：**顺序稳定比顺序合理更重要**，
模块顺序抖一次整段前缀缓存全废，所以固定按 key 升序，总指令永远第一段。

### 6.1 输出协议由 schema 生成，模块正文不得重述

模块文档原有的「输出协议」段落**不搬运**，改由 zod schema 生成回写到
`method-pack` 的对应段落，CI 校验一致性。模块里重述输出协议会和真的那份
竞争，分歧时 parser 赢、模型困惑、修复轮次烧钱。

模块正文**可以写**：判断力、工作方法、质量线、失败兜底、词表红线。
模块正文**不得写**：JSON 形状与字段名、封套格式、记录块语法、模型 / 分辨率
/ 服务商。

## 7. 迁移 SOP：把 41 份 docx 变成 41 个模块文件

每个模块走同样五步：

**第 1 步 · 定 kind。** 读模块文档「核心目标」段，问"它吃什么吐什么"：
吐枚举 → classifier；吐新的结构化片段 → generator；吃现成产物吐判决 →
auditor；吃文本吐改写后文本 → transformer；吐分配方案 / 数值曲线 → planner。

**第 2 步 · 抽输出协议成 zod schema。** 文档第 4 节的 Markdown 模板逐字段
翻成 zod：`[评分 1-5]` → `z.number().int().min(1).max(5)`；
`[掌控者型/关系者型/逃避者型]` → `z.enum([...])`。
**能枚举的绝不留 string**——这是后续所有确定性校验的前提。

**第 3 步 · 抽红线成可执行断言。** 文档第 1 节「红线约束」与第 5 节
「校验与报错拦截」逐条分类：可代码判定的（数值、存在性、比例、词表）写成
`DeterministicAuditor` 并注册进 registry；只能靠语义判断的留给判官并写评分卡。
**文档里已写好的「拦截判语」原文直接搬进 `Violation.message`，
「建议方案 A/B」搬进 `Violation.fixes`——这套方法最值钱的部分就在这里，别丢。**

**第 4 步 · 填 frontmatter，正文原样搬。** SOP 段落不改写、不"优化措辞"。
唯一要删的是与输出协议重复的模板段，唯一要加的是 frontmatter。

**第 5 步 · 写 3 条金标样例。** 一条正常输入、一条应触发拦截的输入、一条
边界输入，存进 `eval/M15/`。没有这三条，之后任何一次改措辞都是盲改。

### 7.1 总指令的手术清单

| 保留 | 删除 / 迁移 |
|---|---|
| [角色定义] | **[内置专用模块库 (MXX–MYY)] 整段 → 删**（正文由 registry 按步注入） |
| [流式谈话与动态激活机制] 的交互规范 | 状态框格式 → 迁到引擎系统协议（结构化记录） |
| [执行工作流细则] 里"每步做什么"的描述 | 每步的模块清单 → 迁到 `steps[].modules` |
| — | [定稿输出模板] → 迁到 `deliverable` 骨架 |

删掉内嵌模块库是硬性要求：留着会造成同一模块两个版本在上下文里打架。

### 7.2 已知缺口

M26–M29、M30–M41 目前只有总指令里的压缩版规则。迁移时按压缩版建文件、
frontmatter 照填、`validators` 能填的先填（M34 字数配比、M40 钩子非空是纯
算术，即使没有独立文档也能写校验器），正文标 `completeness: compressed`，
编排编辑器里显示为「规格待补全」。**不要因为文档缺失就把这些模块排除在
编排之外**——它们的红线是 S4 质量的主要来源。

## 8. 用户可见的编辑面（v1）

| 操作 | 位置 | 说明 |
|---|---|---|
| 选包 / 建包 / 删除 / 设为默认 | `/script/methods` | 所有方法包采用相同能力和外观 |
| 编辑阶段总指令 | 方法包 → 阶段页 | markdown 编辑器，保存为该包的阶段配置 |
| 编辑步骤编排 | 方法包 → 阶段页 | 步骤可增删/改名；模块可设为固定、按需或不参与；每步可选择人工确认或校验通过后自动继续；S3 五集、S4 单集仍是流程不变量 |
| 编辑 / 新增模块 | 方法包 → 左侧模块库 | 基本信息分组 + 全宽长文本指令编辑器 + 激活条件/读取/红线 + validators 多选 |
| 删除模块 | 方法包 → 模块库 | 被步骤引用时先解除引用；删除后不再参与解析 |
| 导入 / 导出 | 方法包菜单 | JSON，`mina.script-playbook.v1` |
| 单模块试跑 | 模块详情页 | `POST /api/script-playbooks/:id/modules/:key/dry-run`，不写任何剧本状态 |
| 绑定到剧本 | 剧本设置 | 显示当前包，切换时提示"只影响之后启动的阶段" |
