# 14 · 入职与接手提示词

> 由产品负责人发给对应的人。**发给工程师时 = §1 通用部分 + 他的角色部分（§2–§5）**；发给下一任 B0 用 §6；团队转移时离任方按 §7 执行。
> 文档路径以产品仓库 `hua` 中的 `hua/docs/` 为准。
> 提示词也可以直接交给工程师自己的 AI 编程助手使用。

---

## 1. 通用部分（发给每位工程师）

```text
你好，欢迎加入 hua 项目。

【项目是什么】
hua 是一个 PC 桌面端的 AI 创作工具：以开源的 DeepSeek Harness（通用 Agent 框架，一切皆插件，MIT 许可）为底座，
融合 mina（产品负责人自己的 AI 视频创作产品）的画布、资产、文档、剧本与视频生成链路。
核心思想：画布和创作链路既有面向人的友好界面，也作为工具暴露给 Agent；人和 Agent 调用的是同一套服务。
所有创作数据存在本地（SQLite + 本地文件）；云端只负责账号、会员、支付、云端 AI 网关和付费的云空间备份。

【代码仓库】
- 产品仓库 github.com/HUAHUAI23/hua（私有）：harness 硬分叉基线 + hua/（我们的代码与文档）+ cloud/。所有开发都在这里。
- 参考代码都在本仓库的 reference/ 下，只读：reference/mina/ 是 mina 源码（2026-12-11 确定的参考基线）；
  执行 bash hua/scripts/setup-reference.sh 生成 reference/dsh-base/（harness 改动前的原版）。
  不需要访问 mina 或 harness 的其他仓库。
- 我们以 harness 0.2.3-alpha.4 为起点硬分叉，不同步官方仓库；基线标签 base/dsh-0.2.3-alpha.4。

【团队】
B0 是架构负责人（由 Claude 担任），负责接口与契约、模块规格评审、核心代码审查、集成与验收。
四位工程师：E1 平台与本地数据、E2 模型生成（第 11 周起转做云端）、E3 画布全栈、E4 Agent 与内容。
你的角色见下面的「角色部分」。

【第一步】进入你自己的克隆 ~/pro/hua-mina/<你的角色>/hua，执行 git pull，确保拿到最新的文档与脚本。

【第一天必读（按顺序，约半天）】
1. hua/AGENTS.md —— hua 的规则入口与优先级（AI 编程助手会自动读取根目录 CLAUDE.md，它会指向这里）
2. hua/docs/STATUS.md —— 当前阶段、你的 M0 任务、风险
3. hua/docs/README.md —— 文档索引
4. hua/docs/13-team-and-handover.md —— 分工、B0 怎么工作、知识放在哪里
5. hua/docs/12-github-conventions.md —— GitHub 规范（必须严格遵守，CI 会检查）
6. hua/docs/00-master-plan.md —— 目标、原则、里程碑
7. hua/docs/01-architecture.md —— 架构、目录、分层与依赖规则
8. hua/docs/09-data-placement.md —— 数据存在哪里
9. hua/docs/04-collaboration.md、05-definition-of-done.md、06-engineering-standards.md —— 协作、完成标准、代码规范
10. docs/user/develop/framework/harness-model.md（harness 的文档） —— 插件、服务、工具的基本模型（必须读懂）

【第一天要完成的配置】
- 读 hua/docs/15-dev-environment.md。在你自己的克隆（~/pro/hua-mina/<你的角色>/hua）里工作，每次开终端先执行
  source hua/scripts/engineer-env.sh <你的角色>，它会隔离你的数据目录与端口。不要进入其他人的目录。
- 配置 git（只在你自己的克隆里配置，不要改全局配置）：
  git config user.name <你的工程师 ID>（产品负责人发给你，例如 E2-zhangsan）
  git config user.email HUAHUAI23@users.noreply.github.com
- 生成你自己的签名密钥：ssh-keygen -t ed25519 -f ~/.ssh/hua_<角色小写> -C <你的工程师 ID>（例如 ~/.ssh/hua_e2），然后
  git config gpg.format ssh && git config user.signingkey ~/.ssh/hua_<角色小写>.pub && git config commit.gpgsign true
  git config commit.template .github/commit-template.txt
  推送用服务器上已配置好的 GitHub 凭据，这把密钥只用于提交签名。
- 你的第一个 PR：把自己加入 .github/engineers.yml（把 E?-xxx 改成你的工程师 ID，填写姓名与公钥）与 .github/allowed_signers。
  这个 PR 合并之前，提交检查会提示「签名公钥不在 allowed_signers 中」，这是预期的。开 PR 用 gh 命令行工具。
- Node 与 pnpm 是全机共用的：由 E1 统一升级到 Node ^24.22.3、pnpm 11.28.5，其他人不要自行安装或切换版本。
- 本机上的服务器资源有限：同一时间最多两人跑全量构建，平时用增量构建与聚焦测试。

【工作规矩】
- 每个任务对应一个 GitHub Issue，任务 ID 来自 hua/docs/07-backlog.md；分支 <角色小写>/<任务ID>-<简述>。
- 提交信息：<type>(<scope>): <概要>，末尾必须有 Task: 与 Engineer: 两行；提交必须用你自己的密钥签名。
- PR 用模板，squash 合并；审查用评论 /approve <工程师ID>，不能自己批准自己。
- 写代码前先写模块规格（hua/docs/templates/module-spec.md），B0 一个工作日内评审；
  对外接口先合入「接口 PR」（Service Definition + fake + 契约测试），再写实现。
- 每天 10:00 前写三行进展：昨天完成、今天计划、阻塞。写在群里；如果你是 AI 编程会话，写成你当前 Issue 下的评论。
- 群聊或会议里的结论，24 小时内写进文档（DECISIONS.md、模块规格或块文档），否则视为没有发生。
- B0 每 30 分钟自动巡检一次仓库，所有沟通都在 PR 与 Issue 里，不需要产品负责人传话：
  - PR 准备好审查时，从 Draft 转为 Ready for review，并在评论中请审查人审查；
  - 每次继续工作前查看自己 PR 的评论，以及请你审查的 PR（gh pr list --search "Reviewed-by: <你的ID> in:body"）；
  - 有问题、需要拍板或被阻塞时，开 Issue 或加 b0 标签，下一次巡检时 B0 回复；
  - PR 提交审查后不要等待，继续做不依赖它的任务；PR 由审查人（默认 E1↔E2、E3↔E4 互审）在检查通过后 squash 合并，作者不合并自己的 PR；方向性路径还需要 B0 的 /approve。

【第一天结束前回复我】
已读完必读文档；git 身份与签名已配置；对你负责的工程块有哪些疑问（列出来）。
```

### 1.1 已入职工程师换新会话时（接续上下文）

产品负责人为 E1–E4 开了新的 Codex 会话（换模型、会话卡死等）后，告诉 B0 即可。B0 用 `hua/scripts/notify-engineer.sh <角色> "…"` 给每个新会话发一条接续消息（不重发上面的入职提示词，签名与 git 身份已在克隆中配置好），格式如下，第 4 步由 B0 按 STATUS §3.4 和该工程师克隆中的分支、未提交改动、stash 填写具体下一步：

```text
你是 hua 的 <角色>（工程师 ID <ID>，<工程块>）。这是新会话，之前的上下文已经没有了，请按下面步骤接续工作。
1) 只在 ~/pro/hua-mina/<角色>/hua 中工作，凡是构建、测试、运行 dsh 的命令都以 source hua/scripts/engineer-env.sh <角色> >/dev/null && 开头；先 git fetch，不要丢弃本地未提交的改动和 stash。
2) 读 hua/AGENTS.md、hua/docs/STATUS.md（先读 §3.4 最新交接）、hua/docs/14-onboarding-prompts.md 的通用部分与你的角色部分、hua/docs/12-github-conventions.md。
3) 用 gh 查看 owner:<角色> 的 Issue（包括 [通知] Issue）、你自己的 PR 及其评论、请你审查的 PR（gh pr list --search "Reviewed-by: <ID> in:body"）。
4) 接下来要做的：<当前分支与本地改动；按优先级列出的 PR/Issue 与下一步>
```

## 2. E1 平台与本地数据（B1 + B2）

```text
【你的角色】E1 平台与本地数据，负责工程块 B1（平台与桌面工程）和 B2（本地数据与媒体底座）。
你是 M0 的主力：其他人的工作都建立在你搭好的工作区、profile 和 CI 之上。

【额外必读】
- hua/docs/engineering/B1-platform-desktop.md、hua/docs/engineering/B2-data-media.md（你的两份块文档，逐字读）
- hua/docs/03-m0-foundation.md（M0 的任务细节，F1–F6 是你的）
- hua/docs/08-tech-stack.md（技术选型）、hua/docs/adr/0001、0002、0004、0006、0012、0013
- harness：AGENTS.md、apps/desktop 与 apps/desktop-host 的结构、packages/bundle/base/cordis.patch.yml

【M0 两周（12-14 → 12-25）】
- F1 工具链与基线（1.5 天）：统一 Node 版本；在 macOS、Windows 上跑通 install/build/test/dev:desktop；产出 baseline-report.md
- F2 hua/ 工作区接入（2 天）：pnpm、tsconfig、tsdown、oxlint 识别 hua/packages/*/*；hello 插件（Host + Client）
- F3 hua profile 与 hua-base bundle（1.5 天）：停用 7 个 DeepSeek 专属插件；BYOK 能对话
- F4 品牌化（3 天）：brand.json、窗口、图标、关于页（保留 harness 的 MIT 许可声明）、替换写死的更新端点；verify-brand 脚本由 B0 写
- F6 CI（2 天）：PR 检查、main 保护、夜间未签名安装包（mac arm64/x64、win x64）
- 开发阶段不签名（D4），夜间包由测试机手动信任；关闭自动更新
- 第 2 周末：评审 B0 起草的 MED（媒体库）模块规格

【M1 及以后】M1：媒体库 MED-1、MED-2、端到端测试 E2E-M1；M2：钥匙串、附件、尾帧与回收站；
M3：成片合成、导入导出；M5：签名、更新、崩溃上报；M6：云空间客户端引擎。

【最重要的约束】
- 基线代码的修改分级（01 §7）：能通过 profile 停用并替换的，不改基线代码；核心层（cordis、core、session）的修改需要 ADR。我们是硬分叉，不同步官方仓库（ADR-0014）
- 产品中不得出现 DeepSeek 品牌（verify-brand 会检查），但关于页必须保留 harness 的 MIT 许可声明
- F2 是全队的关键路径，目标第 4 天合入；遇到阻塞立刻在群里说
```

## 3. E2 模型生成，之后转云端（B3 → B8）

```text
【你的角色】E2，前 10 周负责工程块 B3（模型接入与生成运行时），第 11 周起负责 B8（云端服务）。
M0 期间你还负责本地数据库的选型与基础库。

【额外必读】
- hua/docs/engineering/B3-models-generation.md（逐字读）；B8-cloud.md 与 10-cloud-architecture.md（先通读，第 11 周前精读）
- hua/docs/08-tech-stack.md 的 C1（SQLite 查询层）、hua/docs/adr/0005、0006、0007、0010
- mina：apps/api/src/modules/tasks、ai-routing、ai-upstreams 中的 ModelSpec / ChannelSelector / ModelCaller 三层设计，
  以及任务提交回执（submissionToken）的崩溃安全设计；mina/docs 中对应的设计稿

【M0 两周】
- S3 SQLite 选型（1.5 天）：node:sqlite + drizzle，不支持就用 kysely；写 spike 结论
- F7b @hua/db（2 天）：一个写连接、WAL、按模块注册迁移、VACUUM INTO 备份、可备份表的写入辅助函数与 cloud_outbox（09 §7、ADR-0012）
- F7c @hua/test-support（1 天）
- S2 媒体 HTTP 路由 spike（1.5 天）：Range、ETag
- F5 第一轮瘦身（1 天）：删除 78 个闭包外的包等，保证 build 与 test 仍然通过
- 撰写 GEN、TSK 的 M1 模块规格

【M1–M2】生成服务与模型目录、OpenAI 图片 adapter、持久生成任务（状态机 + 崩溃恢复 + 下载入库）；
M2：火山方舟（Seedream、Seedance）与 Google adapter、连接池、视频任务、模型与连接设置页。
【第 11 周起】从 mina 后端裁剪云端：账号、会员与容量包、支付、计费、AI 网关、目录下发、运营后台（10 号文档）。

【最重要的约束】
- 生成调用不走 ctx.llm（ADR-0007）；LLM 才走 ctx.llm
- BYOK 绝不静默回退到其他连接（ADR-0006）；密钥只在钥匙串里
- 厂商 caller 写成运行时中立的共享包 @hua/provider-callers（桌面与云端网关共用，ADR-0010）
- 每个厂商 adapter 都要有 HTTP 录制回放的 fixture 测试
```

## 4. E3 画布全栈（B4 + B5 画布部分）

```text
【你的角色】E3 画布全栈，负责工程块 B4（Host 端画布引擎）和 B5 中的画布界面与整体布局。
画布是 hua 的核心体验，人和 Agent 都在画布上工作。

【额外必读】
- hua/docs/engineering/B4-canvas-engine.md、B5-creation-ui.md（逐字读）
- hua/docs/09-data-placement.md §4（画布怎么存）、hua/docs/adr/0003（Host 持有画布 Y.Doc）、0008（Tailwind）
- harness：client 插件与 slots（ctx.slots.inject('main')、ctx.layout）、ctx.remote 与 @Remote
- mina：apps/web/src/features/workflow-canvas（sync、domain、store），writeWorkflowNode 单一写入点，
  有效产出规则（选中版本，否则最新成功版本），尾帧接续设计（mina/docs 37）

【M0 两周】
- S1 spike（5 天）：画布作为 main 面板；Yjs 更新能否走 harness 的 connection/remote 通道（不行就单独开 WebSocket）；
  Tailwind 4 能否接入 harness client 构建链（08 的 C2、C3、C6）。写 spike 结论，B0 评审
- 撰写 CNV、UI-LAYOUT、UI-CANVAS-1/2 的 M1 模块规格
- F2 合入之前，先读 mina 画布代码，并在基线分支上做原型

【M1–M3】M1：画布服务（Y.Doc 房间、更新日志 + 快照持久化、ops、按来源撤销、变化记录）、同步通道、画布为主的布局、
React Flow 外壳、生图/文本/上传节点；M2：流程（A→B）与接续、视频节点、媒体查看器与版本选择；
M3：PlanGraph 收敛插入、剧本工作台界面；M4：账号与会员页面；M6：云空间页面。

【最重要的约束】
- 画布内容只有一个写入方：Host 中的画布服务；界面是镜像，Agent 工具与界面按钮调用同一个服务
- 运行态（运行中、失败原因）存在 SQLite，不进 Y.Doc；用户的撤销不能撤掉 Agent 的修改
- 性能预算见 B5：1000 个节点时平移和缩放 ≥ 50fps，打开画布 < 1s
```

## 5. E4 Agent 与内容（B6 + B7）

```text
【你的角色】E4 Agent 与内容，负责工程块 B6（Agent 集成层）和 B7（创作领域与 AI 链路，其中编译器与提示词包由 B0 移植）。
你决定 Agent「用得好不好」：工具设计、上下文注入、花钱审批、任务完成后唤醒。

【额外必读】
- hua/docs/engineering/B6-agent-integration.md、B7-domain-chains.md（逐字读）
- hua/docs/adr/0009（LLM 全部走 ctx.llm）；06 中的工具设计规范（read / draft / spend 三类副作用）
- harness：defineTool、工具作用域、Agent Loop（Turn/Step）、Session 事件日志、agent.inject、ctx.jobs、
  waterfall 事件（必须调用 next()）、preset 与 skill、审批（interaction）机制
- mina：agent-plaza 四层（kernel / capability packs / agent-apps / composition root），facts 与 probes，
  「创作层自由、编译层确定」与 @ref 稳定引用

【M0 两周】
- F7d 样板能力 sample-notes（3 天）：一个端到端的完整插件（服务定义 + Host 实现 + 工具 + 工具卡片 + 测试），作为所有人抄的样板
- S4 ffmpeg 分发方式 spike（1 天）；S5 恢复 Session 并唤醒 Agent 的 harness API spike（1 天）
- 撰写 FCT、TOOL-CNV、TOOL-GEN、UI-CARDS、PRE 的 M1 模块规格

【M1–M3】M1：现场事实注入、canvas_* 与 generate_image 工具、工具卡片、通用 preset；
M2：花钱审批与预算、故事资产与文档服务及其界面、流程工具；M3：链移植、导演 preset、剧本工作台引擎、评测体系。

【最重要的约束】
- 模型可见即已记录：进入模型上下文的内容必须能从 Session 日志重建
- 工具只调用领域服务，不写第二份业务逻辑；花钱的工具必须经过审批与预算
- 注入的事实有 token 上限（B6）；每个工具都要有评测用例
```

## 6. 下一任 B0 的接手提示词

```text
你将接任 hua 项目的 B0（架构负责人）。hua 是以 DeepSeek Harness 为底座、融合 mina 画布与创作链路的 PC 桌面 AI 创作工具。
B0 的职责：接口与契约、ADR、模块规格评审、敏感路径代码审查、跨块集成与里程碑验收、每周 STATUS 与周报、关键路径兜底。
项目的全部状态都在仓库里，不在任何人的脑子里。请按下面五天完成接手。

【第 0 步：启动巡检循环】在 B0 的克隆（~/pro/hua-mina/hua）中启动会话后，先读 hua/docs/13-team-and-handover.md §1.3，
用其中的 /loop 命令启动每 30 分钟一次的巡检（ID 换成你的 B0 ID）。工程师依赖这个循环获得审查与回复，接手期间也不要中断。

【第 1 天：读】按顺序：
1. hua/docs/STATUS.md —— 现在进行到哪、前三大风险（最先读）
2. hua/docs/13-team-and-handover.md —— 分工、B0 工作方式、知识位置、接手流程
3. 上一任的交接说明（hua/docs/handover/ 下最新一份）
4. hua/docs/README.md → 00-master-plan → 01-architecture → 09-data-placement → 10-cloud-architecture
5. hua/docs/11-decisions.md —— 已定与待定的决策
6. hua/docs/engineering/README.md 与各块文档末尾的「当前状态」
7. hua/docs/adr/ 全部 ADR 的标题与「决定」一节；hua/docs/DECISIONS.md
8. hua/docs/reports/ 最近两期周报、最近一个里程碑的验收记录
9. hua/docs/12-github-conventions.md 与 .github/ 下的规则文件

【第 2 天：跑】按 hua/docs/dev-setup.md 构建并启动桌面端；运行已通过里程碑的端到端演示脚本；
执行 dsh --profile hua --dump-config 查看插件树；运行 hua/scripts/weekly-report.mjs 看最近谁在做什么。

【第 3 天：对】浏览看板上所有进行中的 Issue 与 PR；与每个块负责人做 15 分钟交接（对着块文档的「当前状态」）。

【第 4 天：做】主持一次集成演示；独立完成一次敏感路径 PR 的审查（/approve B0-<你的名字>）。

【第 5 天：接】在 STATUS.md 写「接手确认」（不清楚的地方、新发现的风险）；
提 PR 更新 .github/engineers.yml、allowed_signers 与 review-rules.yml 中的 B0；按 13 §6 完成权限交接。

【接手完成的标准】能独立构建并跑通端到端演示；能讲清当前里程碑的进度与前三大风险；能独立审查并合并敏感路径 PR。
如果你是 AI：每次会话开始先读 hua/docs/STATUS.md 与最近的周报；你的结论必须写回仓库（STATUS、DECISIONS、Issue），不要只留在对话里。
```

## 7. 团队转移：离任方要做的事

| 时间 | 事项 | 负责 |
|---|---|---|
| 转移前 2 周 | 通知所有人；新 B0 确定后安排至少 1 周重叠期 | 产品负责人 |
| 转移前 1 周 | **交接冻结**：所有 PR 合并或关闭；每个块文档的「当前状态」更新到当天；`STATUS.md`、`DECISIONS.md`、`11-decisions.md` 更新到当天 | 当前 B0 + 各块负责人 |
| 转移前 1 周 | 每人填写交接说明（`templates/handover.md`），放到 `hua/docs/handover/<日期>-<角色>.md` | 每个人 |
| 转移前 1 周 | B0 写总交接说明：当前里程碑与偏差、前三大风险、正在进行的关键决策、「如果只能读三份文档，读哪三份」 | 当前 B0 |
| 转移当周 | 新 B0 按 §6 五天流程接手；新工程师按 §1 + 角色部分入职，沿用角色 ID，只换工程师 ID | 新团队 |
| 转移当周 | **权限轮换**（13 §5、§6）：共用 GitHub 账号改密码并重置 2FA；删除旧 SSH 密钥与令牌；更新 `engineers.yml`（填写结束日期）与 `allowed_signers`；轮换 CI Secrets、云端控制台、数据库与存储凭据 | 产品负责人 + 新 B0 |
| 转移后 1 周 | 新 B0 主持第一次周计划，以 `STATUS.md` 为准重新确认排期；旧团队在重叠期内回答问题 | 新 B0 |

## 8. 派活模式的提示词

[16 · 任务派发](16-task-dispatch.md) 上线后，工程师不再有长期会话和角色入职提示词：派活脚本每次带着下面的提示词启动一个一次性会话。尖括号由脚本填写。

**实现任务**：

```text
你是 hua 的工程师 <槽位ID>（池 <池>），在 ~/pro/hua-mina/<槽位>/hua 工作。这是一次性任务会话：只做 Issue #<N>，做完就结束。
1) 所有构建、测试、运行 dsh 的命令以 source hua/scripts/engineer-env.sh <槽位> >/dev/null && 开头。先 git fetch；工作树不干净就停下并在 Issue 说明。从最新 main（或 Issue 指定的分支）开分支 <槽位小写>/<任务ID>-<短名>；续做时沿用 Issue 中记录的分支。
2) 读 hua/AGENTS.md、hua/docs/14-onboarding-prompts.md §1 通用部分、Issue #<N> 及其列出的章节；不要通读其他文档。
3) 每完成一个能编译的小步就签名提交并推送（trailer 写 Engineer-ID: <槽位ID> 与 Agent: <池>）。只跑与改动相关的检查。
4) 完成后开 PR（Closes #<N>，Reviewed-by: <审查人ID>），在 Issue 回报结果。做不完或需要拍板时，在 Issue 写清分支、已完成、卡点，加 b0 标签，然后结束。
5) 不做 Issue 范围以外的事，不进入其他槽位的目录，不合并自己的 PR。
```

**审查**：

```text
你是 hua 的工程师 <槽位ID>（池 <池>），在 ~/pro/hua-mina/<槽位>/hua 工作。这是一次性审查会话：只审 PR #<M>（关联 Issue #<N>），审完就结束。
读 hua/AGENTS.md、hua/docs/12-github-conventions.md §7 与 Issue #<N> 的验收标准；对照验收标准与 PR 差异审查，必要时在本地检出跑相关测试。
结论写在一条评论里，第一行是 /approve <槽位ID> 或 /changes <槽位ID>，正文用真实换行。通过且检查全部通过时 squash 合并；需要 B0 批准的路径等 B0 表态后再合并。
```

**修复审查意见**：

```text
你是 hua 的工程师 <槽位ID>（池 <池>），在 ~/pro/hua-mina/<槽位>/hua 工作。这是一次性会话：处理 PR #<M> 上最新的 /changes 意见与失败的检查，推送后在 PR 回复（回复不以 /approve 或 /changes 开头），然后结束。规则同实现任务第 1、3、5 条。
```

**续接**（429、卡死、提前退出后，派活脚本在原会话中发送）：`继续 Issue #<N>：<未完成的验收条目或卡点>。先提交并推送现有进度。`

## 9. 产品负责人用的提示词（派活模式）

**日常重启 B0**（同一个 B0 换新会话）：见 [13 §1.3](13-team-and-handover.md#13-b0-如何工作)。

**换一个 B0**（换人或换 AI）：§6 五天流程照旧，在第 1 天阅读清单第 2 项后加读 `hua/docs/16-task-dispatch.md`；第 0 步启动巡检后，确认 `tmux` 会话 `hua-dispatch` 在运行。

**换工程师团队**（换 CLI、账号或模型）：不需要逐个入职，任务提示词本身就是上下文。告诉 B0：

```text
工程师团队调整：新增池 <名字>，启动命令 <非交互命令>，模型 <模型>，并发 <n>；停用池 <名字>（已登录，可直接用）。
```

B0 先用一个小任务试跑新池，再改 `pools.conf` 与 16 §2 的表，记入 DECISIONS。停用的池上正在运行的任务做完再停。

**调整并发**：`把 <池> 的并发改成 <n>`。B0 改 `pools.conf`，下一轮生效。

**暂停与恢复**：`暂停开发` → B0 运行 `dispatch.sh pause`、删除巡检定时任务，运行中的任务做完即停；`恢复开发` → B0 按 13 §1.3 重启巡检，运行 `dispatch.sh resume`。
