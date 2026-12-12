# 23 · 目标驱动与自我纠错：像人一样工作

状态：已实施（2026-11-26，main）。依据：灰度会话 `agent_session_bac180c0…`（复刻成片只剩一个房间）与
`agent_session_c25e5b66…`（修订资产三次才成功）。原则沿用 [prompt standards over program gates]：
**永远不要强制**——只把事实摆清楚、把标准写成一句话，判断与决定留给 Agent 和用户；不加程序闸门、模板或固定动作。

## 1. 问题：今天看到的四个缺口

现有内核已是目标驱动：目标持续到 `finish_work`，后台作业结束会唤醒 Agent，没推进时提醒，规则写成标准不写步骤，
工具结果写实际发生的事。缺的是人工作时自然会做的四件事：

| 缺口 | 灰度证据 |
|---|---|
| 目标从哪里来没有记清 | Agent 把“场景可以参考图片调整”记成“统一为办公室”、自定 75 秒，写进需求摘要后一路照做 |
| 定下的事会忘 | “85 秒还是 127 秒”被问 3 次；v4/v5 哪版是定稿被搞混 |
| 做完不看自己的作品 | 成片单一房间、头发外翘、表情发平，Agent 直接交付 |
| 交付前不对照要求 | 收尾记录 `verified: false`；修订资产 0 处改动也报“成功” |

## 2. 方案总览

| # | 内容 | 层 | 优先级 |
|---|---|---|---|
| 一 | 需求摘要每条注明出处（用户原话 / Agent 的理解） | 内核 + 面板 | P0 |
| 二 | 用户的决定与文档作者常驻状态 | 内核 + 制片事实 | P0 |
| 三 | 结果写明“要求了什么、没落实什么” | 资产链路 | P0 |
| 四 | 看自己的作品：`review_shots` | 制片能力包 + 新链 `production.review` | P1 |
| 五 | 交付前对照一次需求 | 内核 `finish_work` | P1 |

不在本次范围：跨会话记住模型常犯的失误。已知两类（`}}` 尾巴、下划线状态名）已在代码里修掉；
跨会话学习需要先积累失败分类数据，等有足够样本再做。

## 3. 设计

### 一、需求摘要注明出处

- 契约 `AgentBriefSchema.items[]` 新增可选 `quote`（这一条依据的用户原话）。内核写入时用会话里用户说过的话
  （消息、回答、审阅意见，即 `personWords`）核对：找得到 → `from: 'person'`；没有 quote 或找不到 → `from: 'agent'`。
  核对规则与写作工具的原话归属一致（去空白与引号后包含），放在 `agent-kernel/public/person-words.ts` 共用。
- `set_brief` 说明加一句：每条事实引用它所依据的用户原话；没有原话依据的，是你的理解。
- 状态里每条写成 `label: value — the person: "…"` 或 `— your reading`；假设仍单列。
- 面板：Agent 的理解与假设用次要颜色和“理解”标记，悬停显示原话。用户纠正走现有的对话或面板“让 Agent 改”，不新增编辑界面。
- 不拒绝、不删除任何一条，只如实标注来源。

### 二、决定与作者常驻状态

- 状态新增 `the person decided:`：最近 12 个已处理的提问与审阅（问题 → 选项/文字；审阅通过；审阅不通过 + 意见），
  来自 gates 表，不受对话压缩影响。
- 制片事实的文案、分镜行写上当前版本由谁写（`by the person` / `by the agent`），版本历史用 `read_document` 查（已实施）。
- `ask_user` 已有标准“能用合理假设覆盖的不问”，补半句：状态里已有用户决定的不再问。

### 三、结果写明没落实的部分

- 资产意图分类标准（`asset-intent.ts`）补一句：`plan_images` 只针对已存在的状态；请求同时要新建身份或状态时，结果是改资产库，
  图片由 `planImages` 带上；“暂不出图”说的是花费，本步本来就不出图。
- 走“只补参考图”路径时，请求里要新建、但这次没有建的身份/状态写进 `unresolved`，由现有摘要
  （`… asset changes applied; unresolved: …`）带给 Agent。

### 四、看自己的作品

- 新工具 `review_shots`（制片能力包，后台作业，只读、不花生成积分，只用语言模型额度）：参数 `shots`（镜头 id，或 `all` 表示所有已生成的镜头），
  可选 `request`（用户的原话，比如“头发看起来浮着”）。
- 适配层对每个已生成镜头的视频：落到临时空间、按镜头时长取 3–6 帧拼成一张联系表（复用参考片的 `shotSheet`），
  存成任务级预览图，再以图片消息调用新链 `production.review`。一次最多 16 个镜头，多的分次看（资源上限，不是判断）。
- `production.review` 读当前分镜与参考片（所选层），逐镜写画面里**实际看到的**：场景、人物与服装、动作与表情、
  文字/图形、与分镜和参考镜头不一致处、违反物理的地方（悬浮、穿插、头发硬挺）。只描述、不打分，不下“要重做”的结论。
- 结果作为作业结果的文字回到 Agent；要不要改分镜、重编译、重生成由 Agent 判断，花钱的照旧要用户批准。
- 制片规则补一句：已生成的镜头或成片在交付前值得看一遍，用 `review_shots`。

### 五、交付前对照

- `finish_work` 新增可选 `unmet`：用户要求了、这次交付没做到的内容与原因（没有就是空列表）。
- 一次对照：同一个目标第一次调用 `finish_work` 且没带 `unmet` 时，内核不结束目标，而是把需求摘要（带出处）、
  用户的决定与当前产物事实一起交还给 Agent，请它对照后带上 `unmet` 再调用一次。每个目标只做一次，之后照常结束。
- `unmet` 写进目标完成事件与完成通知；说明里要求交付回复里如实告诉用户。不拦截，不判断“够不够好”。

## 4. 实施记录

| # | 代码位置 | 要点 |
|---|---|---|
| 共用 | `agent-kernel/public/person-words.ts` | `personSaid`：去空白与引号后包含；写作工具的原话归属（`attributeRequest`）也改用它 |
| 一 | `contracts/agent-kernel` `AgentBriefItemSchema`（`quote`、`from`）；`kernel-tools.ts` `set_brief`；`sessions.service.ts`；`state-message.ts`；`DocumentPanels.tsx` + i18n `agent_production_brief_reading/quote` | `from` 只由平台写；Agent 传的参数里没有 `from`；用户自己改的摘要整条记为 `person`；工具结果点名哪些是“你的理解” |
| 二 | `state-message.ts` `decisionLines` + `turns.service.ts`；`facts.ts` 文档行 `by the person/agent`（`ports.ts` `DocumentAuthor`，适配层 `authorOf`）；`ask_user` 说明 | 最近 12 条：问答、审阅通过（是否先改过）、审阅不通过及意见；取自 gates 表 |
| 三 | `asset-intent.ts` 分类标准；`assets/extract/chain.ts` `requestedButMissing` 并入 `unresolved` | 只在“只补参考图”路径（fill_gaps）上报；已有的状态与图片请求不报 |
| 四 | 契约 `ChainKey` `production.review`、RunIntent `review_shots`（≤16 镜）；`chains/production/review/{chain,prompt}.ts`、提示词包 `production.review.md`（中英）；`ReferenceVideoService.stillsOf`；`tools/review.ts` `review_shots`；适配层 `CHAINS.review`；画布链选择器隐藏该链；目录/市场 i18n | 静帧在链内（后台）生成、不入库；一镜读不了只说明这一镜；工具只读、`reads: shots, storyboard, reference`，因果检查会等渲染结束 |
| 五 | `kernel-tools.ts` `finish_work.unmet`；`dispatcher.ts` `finishCheck` + `finishCheckCount`（契约、仓库类型、默认值、测试替身）；`turns.service.ts` 回看不结束本段 | 回看以 `ok` + `completed: false` 返回，不计失败；摘要和决定都为空时不回看；`unmet` 进完成事件与完成通知 |

验证：`bun run typecheck`、`check:boundaries`、API 离线全量、web 单测 817；新增测试见各模块 `*.test.ts`
（kernel 三条、production-pack 两条、适配层一条、extract 一条、review 链一条）。
`stillsOf` 用真实 ffmpeg 跑过灰度成片的 12 秒片段：1.7 秒得到 3×2 静帧拼图（1.0–11.1 秒六帧，71 KB），即 review 链发给模型的图。
链本身已用模拟模型测过标签、时间与读不了的镜头。

**真实模型验证（2026-11-26，用户同意付费测试）**：用灰度账号自己的连接（sub2api 中转、`gpt-6.1-sol`）跑真实的 `production.review` 执行器，
取成片 #1、#3 两镜、会话 bac180c0 的分镜 v2 与参考片拆解，请求“女生的头发看起来像悬浮着”。共 4 次调用、每次 13–45 秒：
- 中转确实把图片送到了模型（描述与静帧一致），不像 11-25 那样悄悄丢掉视频。
- 前两次是探针的问题：桩的提示词模块为空，模型没收到标准，只回答了头发。生产环境无启用包时由服务补内置模块，修正探针后第三次即按标准逐镜描述并对照分镜。
- 第三次仍未对照参考镜头：分镜和拆解都在请求开头的长文里，离图片远。改为在每镜静帧前放这一镜的分镜段落与它复刻的参考镜头（`storyboardBlock`、`followedReferenceShots`）。
- 第四次：先回答头发（发束外张、定型僵硬，静帧不足以断言整片悬浮），再逐镜对照分镜（电脑朝向、斜俯角、多出的手机、屏幕有细小文字）、对照 R2–R4 / R5–R9（户外、演示用户、转写气泡未出现，且说明这是复刻取舍里删去的），并指出两镜之间背景与电脑朝向不连续。
- 标准微调一句：请求指出要看的地方时“先回答那一点，再照常写其余观察与对照”。

未做（可选）：调用前查模型目录是否能看图、优先用视频理解模型；以及“没收到图片”的显式检测。本次实测中转能传图，暂不影响使用。

## 5. 上线

无数据库结构变更：`brief`、完成事件都在 jsonb 里，新字段可选；新链不需要建表。新链的提示词包含在内置提示词包里，
灰度没有对应的平台覆盖。
