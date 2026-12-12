# 06 — 落地计划

> 实施状态（2026-11-17）：M1–M6 已在分支 `feat/agent-plaza` 落地；M0 的工具调用探测未做（需要真实付费请求），成片改为独立模块。与本计划的差异见 README §7。

## 1. 工程地图

```text
packages/contracts/src/modules/
  agent-kernel/        session / item / gate / job / tool-outcome / events 的 schema
  agent-apps/          manifest 的公开投影（广场卡片）
  canvas/              + plan-to-canvas.ts（从 web 挪来的纯转换，两端共用）
  tasks/               + video_compose 配置与 ComposeTimeline
  chat/                + purpose 'agent_session'、step kind 'tool'、通用引用 part 'ref'

apps/api/src/
  db/schema.ts                     + agent_sessions / agent_session_items /
                                     agent_session_jobs / agent_job_targets / agent_session_gates
  db/upgrade-agent-plaza.ts        canary 用的可重复升级脚本
  app/agent-composition.ts         组装三层；内核端口 ← chat / 链运行时；能力包端口 ← 各模块
  app/agent-adapters/*.ts          的公开服务（一个端口一个文件）；向 chat 注册会话域与运行
                                   观察者；向调度器注册对账阶段
  modules/chat/
    conversation-context.ts        ConversationDomains / ChatRunObserver 端口
    chat.service.ts                purpose 分支 → 域表；startSystemRun；观察者调用点
  modules/agent/                   （链运行时）
    core/runtime/llm-stream.ts     + streamChainStep（工具）与动作信封回退
    chains/agent/turn/chain.ts     循环驱动：一步 → dispatch → 继续或结束
  modules/agent-kernel/            （L2：只有机制）
    public/    capability.ts（CapabilityPack / AgentTool / ToolOutcome）  manifest.ts
               ports.ts（TurnRunner / Transcript / TurnSource / JobSignals / AgentCatalog）
    kernel.routes.ts               会话 CRUD、闸门解决、暂停 / 恢复、预算、列表
    services/  sessions.service.ts  turn-assembler.ts  dispatcher.ts  gates.service.ts
               jobs.service.ts  wake.service.ts  budget.service.ts  compaction.ts
    domain/    session-status.ts  policy.ts（自主度 × 副作用表）  item-budget.ts
               state-message.ts  wake-rules.ts  system-prompt.ts   ← 纯函数，单测主体
    tools/     update-plan.ts  ask-user.ts  set-brief.ts  read-material.ts  load-guide.ts
    repositories/  …repository.ts + drizzle 实现
  modules/agent-capabilities/      （L3：平台能做什么）
    index.ts                       能力包注册表
    production/
      pack.ts                      CapabilityPack：工具、领域说明、事实、工作区、产物、探针
      ports.ts                     ChainInvoker / DocumentReader / AssetCatalog / CanvasActuator /
                                   ShotBoard / ComposeTasks / CostEstimator / WorkspaceStore
      tools/                       一个工具一个文件（说明、前置、产出、估价、执行同处）
      domain-note/{en,zh-Hans}.md  手写部分；依赖关系一节由 requires / produces 生成
      facts.ts                     概览、目录、新鲜度、指纹
  modules/agent-apps/              （L4：谁、怎么协作）
    catalog.ts                     代码注册表 + 系统设置里的上下架
    aigc/
      manifest.ts                  packs: ['production']
      identity/{en,zh-Hans}.md     身份与协作标准
      guides/{en,zh-Hans}/*.md     按片子类型的做法指南
  modules/tasks/
    models/mina/compose.spec.ts    api-formats/local-ffmpeg/
  modules/series/ 或 workflows/
    asset-plan-canvas-persistence.ts   服务端写入资产图节点
  modules/storage/runtime-retention.service.ts   + agentProcess 类别

apps/web/src/
  routes/  agents.index.tsx  agents.$agentKey.tsx  agents_.s.$sessionId.tsx
  features/agent-plaza/  features/agent-session/  features/agent-capabilities/production/   （05 §5）
  app/admin-navigation.tsx          导航项
packages/i18n/messages/*.json       文案
```

## 2. 里程碑

每个里程碑结束时系统可运行、可验证。M0 是决定后面形态的探测，先做。

| # | 内容 | 验证 |
|---|---|---|
| **M0 探测** | ① 逐「模型 × 渠道」的工具调用探测脚本与目录标记；② 用现有的真实镜头产物验证拼接复用是否成立（片段编码参数是否一致） | 探测报告；决定默认编排模型与合成的默认路径。**需要真实请求与真实产物，开工前确认** |
| **M0b 意图评测集** | 评测用例格式与运行器（给定现场与一句话，取模型的一步输出，对照期望动作）；首批手写用例覆盖 07 §6 的类别 | 可对任意候选编排模型出一份对比报告。M4 起每次改系统提示词、工具说明或 state 形状都跑。**发真实模型请求，先确认** |
| **M1 chat 泛化** | `ConversationDomains`、`ChatRunObserver`、`startSystemRun`；free-chat 改为注册一项 | free-chat 既有测试全绿；边界测试 |
| **M2 内核骨架** | 三方契约与端口（08 §3）、表、会话 CRUD、条目日志、装配、`streamChainStep`、链 `agent.turn`、分发（仅 instant）、四个通用工具、提问闸门 | 一个只带通用工具的「空 Agent」：能对话、能提问、能更新待办、刷新后恢复、重试不重做 |
| **M3 作业与唤醒** | 作业、目标索引、观察者接入、合并唤醒、调度器对账、批准与审阅闸门、自主度策略、预算信封 | 用开发用的假任务模型：启动作业 → 等待 → 唤醒；杀进程后恢复；两副本并发唤醒只成功一次 |
| **M4 `production` 能力包（写作段）+ AIGC Agent** | 能力包骨架与端口适配、工作区创建、概览与指纹、`write_script` `set_style` `extract_assets` `revise_assets` `write_storyboard` `read_*`、系统提示词 | 从一段文案到分镜定稿，全程夹具模型；三档自主度各走一遍 |
| **M5 `production` 能力包（生成段）** | 计划转换挪到 contracts、服务端写入资产图节点、批量运行入口、`generate_asset_images` `compile_shots` `generate_shot_videos` `revise_shot` | 假任务模型下从分镜到全部镜头完成；单镜失败后单独重试；用户中途改分镜被感知 |
| **M6 成片** | `video_compose` 任务与 ffmpeg 调用器、`render_final_cut`、成片分页 | 本地短片段合成；并发槽、超时、取消；产物进 `media_objects` 并计入存储 |
| **M7 界面** | 广场、起始页、会话页、工作区面板、窄屏、暗色 | Playwright 套件（夹具）；两套主题 |
| **M8 运营与收尾** | 留存类别、每账户并发、管理端上下架与默认模型、会话级指标、账单的按会话聚合、文档（architecture / setup-and-operations） | 留存在一次性库上演练；`bun run check` |

M7 可以在 M2 之后与 M3–M6 并行（界面只依赖 contracts 与事件形状）。

## 3. 验证方式

- **单元**：内核的纯函数（策略表、状态推导、唤醒规则、条目预算、state 消息）
  是测试的主体，不需要数据库。
- **数据库集成**：`scripts/test-offline.py apps/api/src/modules/agent-kernel`
  （一次性库）。覆盖幂等落点、条件唤醒、对账认领、完成事务内的条目写入。
- **边界**：`check:boundaries` 增加 08 §2 的依赖规则表（平台模块不得 import 三个
  新模块；内核不得 import 任何业务模块；能力包之间、Agent 之间互不 import）。
- **端到端**：夹具模型 + 开发用任务模型，不产生费用。
- **真实模型与真实生成**只在 M0 与最终验收时进行，且每次先确认。

## 4. 风险

| 风险 | 影响 | 应对 |
|---|---|---|
| 中转对原生工具调用的支持不一致 | 编排不稳定 | 双形态协议（02 §8）；M0 探测；默认模型只选探测通过的 |
| 镜头片段编码参数不一致，拼接复用不成立 | 合成变成重编码，CPU 与耗时上升 | M0 用真实产物验证；重编码路径 + 并发槽；量大后把调用器挪到 worker |
| 链的 `run_confirmation` 等交互式结果种类多 | 适配器漏掉某种情况，作业停在中间 | 适配器对未知结果一律当作「需要用户」并开提问闸门，绝不静默继续；逐链补齐 |
| 编排者做出不合理的顺序或反复重试 | 浪费费用 | 提示词标准 + 步数预算 + 同一项的重试预算 + 预算信封；批准闸门在默认档位下挡住所有花费 |
| `chat.service.ts` 继续膨胀 | 可维护性 | M1 只做泛化（把分支换成表），不加 Agent 专属逻辑；Agent 的逻辑全部在内核 |
| 工作区组件复用牵动制片工作台 | 回归 | 复用前先把剧集页专属假设提成 props，并跑制片工作台的 Playwright 套件 |
| 长会话上下文增长 | 成本、质量 | 句柄化、先清工具结果再压缩、state 末尾注入（02 §7） |
