# 01 — 域模型

> 修订（2026-09-03）：集数只在 **S3 的阶段门**上确定一次，`script_episodes`
> 在答门的瞬间就按总集数物化成 `Episode N` 占位行——这早于 S3 步 1 的分集规划。
> v1 在物化时读一次 `episode_plan` 投影，但那时该文档还是空骨架，所以标题、
> 集梗概、时长目标、大小和序列号永远停在占位值，规划结果只活在文档里。现在每次 S3 的
> Checkpoint 确认后都会把 `episode_plan` 投影回写到集行
> （`ScriptsService.syncEpisodesFromPlan`）。

## 1. 实体与关系

```text
account
├── script_playbooks（方法库；账户资产，可跨剧本复用、可导出）
│     ├── script_playbook_stages   （每包每阶段一行：总指令 + 交付骨架 + 步骤编排）
│     └── script_playbook_modules  （稀疏覆盖：只存被改过 / 新增的模块）
│
└── scripts（**剧本**：本工作台的一等实体）
      ├── playbook_id / locale / total_episodes / batch_size / status
      ├── script_episodes（集：号 / 标题 / 梗概 / 目标时长。**没有画布**）
      ├── script_documents（独立文档层，含版本链与提案）
      │     ├── synopsis_package    × 1
      │     ├── outline_package     × 1
      │     ├── story_bible         × 1        （跨阶段增量写入）
      │     ├── episode_plan        × 1
      │     ├── episode_beatsheet   × N        （script_episode_id 定位）
      │     └── episode_screenplay  × N        （script_episode_id 定位）
      ├── script_sessions（四阶段各一条会话）
      │     └── script_session_messages（记录：用户发言 / 步骤报告 / 违规 / 提案卡）
      ├── script_stage_runs（每阶段一行游标与闸门状态）
      │     └── script_step_runs（每次步骤执行一条持久行）
      │           └── script_run_events（append-only 事件流，会话内单调 sequence）
      ├── script_llm_calls（模型调用 trace）
      └── script_continuity（连续性投影缓存）
```

**这张图里没有 project、没有 workflow、没有 story_assets、没有 chat_thread。**
剧本工作台的域是闭合的。

## 2. Script（剧本）

| 字段 | 语义 |
|---|---|
| `id` / `account_id` | 身份与归属；账户资源，v1 仅拥有者可访问 |
| `title` / `logline` | 剧本名与一句话卖点（logline 由 S1 步 1 写入，可编辑） |
| `playbook_id` | The script's bound method package. Creation uses the explicit choice or the account default; legacy null bindings are backfilled from the current default. |
| `locale` | 剧本输出与确定性校验语言，**新建时确定，之后不可改**；方法配置另有自己的单份内容语言 |
| `total_episodes` / `batch_size` | S3 阶段门的答案；`batch_size` 默认 5 |
| `status` | `drafting`（在写） / `completed`（S4 全部集完成） / `archived` |
| `stage_summary` | 派生只读：四个阶段的 status 与进度，列表页用 |

**剧本不持有集数以外的生产概念**：没有时长档期、没有画布、没有任务。
它就是一份从创意到定稿的写作工程。

## 3. ScriptEpisode（集）

只在 S3 阶段门确认总集数时物化：先创建 N 行 `Episode N` 占位集和 N 份
`episode_beatsheet` 骨架；S3 第 1 步的 `episode_plan` 每次确认后，再把当前已规划的
标题、梗概、目标时长、事件大小和序列号同步到对应集行。总集数确认后不可修改。

| 字段 | 语义 |
|---|---|
| `script_id` + `number` | 身份；`unique(script_id, number) where deleted_at is null` |
| `title` / `synopsis` | 来自 `episode_plan`，可编辑 |
| `duration_target_seconds` | 目标时长 |
| `size` | `大` / `中` / `小`（M21 的大3中2小1 排产结果） |
| `sequence_no` | 对应大纲的哪个序列（1–10） |

**集的阶段状态是推导的，不落库**：

```text
细纲    有 episode_beatsheet 文档
正文    有 episode_screenplay 文档且 finalized_version 非空
```

物化是**追加语义**：已有集行不会重复创建；已确认的 `episode_plan` 则是集行展示
元数据的事实源，可在 Checkpoint 后覆盖占位值。重排与修改总集数不提供入口——
要修改某批规划就在 `episode_plan` 上改并回退游标，让该批流程重新走一遍。

## 4. 文档族（ScriptDocument）

独立的文档层，形态照抄制片工作台已被验证的那一套（03 篇 §7）：
一份「当前稿」+ 单调递增 `version` + append-only 版本表 + 提案表。

| doc_type | 定位键 | 谁写 | 说明 |
|---|---|---|---|
| `synopsis_package` | — | S1 步 1–5 | 《故事梗概全案》 |
| `outline_package` | — | S2 步 1–6 | 《故事大纲全案》 |
| `story_bible` | — | S1 步 3 / S2 步 4 / S4 步 2、6 + 人工 | 人物卡、语言指纹、图腾、伏笔台账 |
| `episode_plan` | — | S3 步 1 | 宏观分集表（大3中2小1 + 商业里程碑） |
| `episode_beatsheet` | `script_episode_id` | S3 步 2–6 | 单集细纲 |
| `episode_screenplay` | `script_episode_id` | S4 步 1–6 | 单集定稿正文 |

**交付文档在阶段启动时按方法包的骨架整份建好**（所有 section 带稳定锚点、
正文为空占位），此后每一步只写自己声明的那一段。理由：

1. 步骤写入退化为一次定点 splice → 提案 → 逐块 diff，评审机制统一；
2. 用户任何时候都能看到"整份交付物长什么样、还有哪几段是空的"；
3. 段落顺序由骨架固定，模型不能靠调整章节顺序绕过审计。

`story_bible` 是例外：它不属于任何单一阶段，从 S1 建起、贯穿到 S4，
`finalized_version` 语义对它不适用（它永远在演进）。

## 5. 会话与记录（ScriptSession）

每个阶段一条会话。会话里的每条记录有 `kind`：

| kind | 内容 | 谁写 |
|---|---|---|
| `user_note` | 用户的修改意见 / 自由发言 | 人 |
| `user_input` | S1 的初始创意 / 小说原文 | 人 |
| `step_report` | 状态框 + 本步诊断（章节由步骤的 `report` 声明） | 引擎 |
| `violation` | 违规项 + 方案 A/B | 引擎 |
| `proposal` | 提案卡（跳转到 diff） | 引擎 |
| `gate` | 阶段门问答（S3 总集数） | 引擎 / 人 |
| `system` | 阶段启动、回退、超限挂起等 | 引擎 |

会话记录是**给人看的审计轨迹**，不是模型上下文来源（03 篇 §4）。
这一条把"对话即上下文"的默认假设显式否定掉：40 集的剧本如果靠对话累积，
跑到第 20 集时每次调用都在为早已无关的梗概讨论付费。

## 6. 与制片工作台的唯一接缝

```text
剧本工作台                                制片工作台
scripts / script_episodes                 projects / episodes
script_documents                          story_documents / script_batches
        │
        │  GET /api/scripts/:id/export?from=&to=
        │      → 拼装正文（连续「第N集」标记）+ 集标题 + 梗概
        ▼
POST /api/projects/:pid/script-batches
   { source: { kind: 'script', scriptId, from, to }, label? }
        │
        ├─ 确定性重编号：剧本第 1..N 集 → 项目的下一个可用集号起连续编号
        ├─ 合成 outline：每个「第N集」行作为 anchor，title 取集标题
        ├─ 合成 summary：storySummary 与 episodes[] 取自 episode_plan
        └─ 批次直接落 `ready`（文本已是规范化剧本，无需再跑规范化对话）
```

要点：

- **导入是复制**。批次文档是内容快照，不持有 `scriptId` 外键。导入之后
  剧本继续改稿不会影响项目，项目侧的修订也不会回流。
- 导入者读的是**自己账户下的剧本**。项目协作者导入时只能选到自己的剧本，
  这与 owner-pays 语义一致，也避免跨账户的隐式可见性。
- 批次带 `import_source = 'script_workbench'` 标记，便于在制片工作台的
  批次卡上显示来源，也便于日后统计。
- **可以分批导入**：先导第 1–20 集去开工，剧本工作台继续写 21–40，
  之后再导一批。项目侧的追加语义（已存在集号 skipped）原样成立。

## 7. 权限与计费

| 资源 | authority | v1 规则 |
|---|---|---|
| `scripts` 及其全部子资源 | account | 仅拥有者账户可读写 |
| `script_playbooks` | account | 仅拥有者账户可读写 |
| 导入到 project | project | 沿用现有 `CollaborationAccessAuthorizer`（editor 可导入） |

剧本协作（viewer/editor 授权到某部剧本）需要
`CollaborationResourceTypeSchema += 'script'` 与一套 grant，**不在 v1**。
在此之前剧本是私人工作面，这与"一个人从创意写到定稿"的实际使用方式吻合。

计费：模型调用走同一个 `BillingService.chargeUsage` 与定价表，
idempotency key 由 `(stepRunId, attempt, purpose)` 生成。
**独立的是 Agent，不是账单。**

## 8. 术语对照

| 方法论用词 | 系统对象 |
|---|---|
| Stage N Agent 总指令 | `script_playbook_stages.instruction` |
| M01–M41 专用模块 | `script_playbook_modules`（默认层在 `method-pack/`） |
| 第 X 步激活 M0A, M0B | `steps[x].modules`（固定） |
| 智能判断并激活 | `steps[x].mayActivate`（白名单）+ 受限路由 |
| Checkpoint | 提案待决 + `stage_run.status = 'awaiting_checkpoint'` |
| 状态感知框 | `step_report` 会话记录（结构化字段，非自由文本） |
| 修改意见 | `advance{decision:'revise', notes}` → 重跑当前步 |
| 拦截判语 / 方案 A/B | `Violation.message` / `Violation.fixes` |
| 《XX 全案》 | 对应 doc_type 的当前稿 + `finalized_version` |
| 主要人物语言指纹速查表 | `story_bible` 文档 + 连续性投影 |
