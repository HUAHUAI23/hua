# 16 · 任务派发：一个任务一个会话

> 状态：2026-12-15 产品负责人确定；2026-12-16 19:30 起由 `dispatch.sh` 派活（运行在 `~/pro/hua-mina/P4/hua`，tmux `hua-dispatch:0`），旧 keepalive 已停用。

## 1. 为什么改

长时间运行的交互会话会累积上下文：每一轮都要重新发送全部历史，后半程更贵，压缩后又丢细节；交接依赖会话记忆，换额度或换工具时必须专门收尾。改为：

- **一个任务一个会话**：派活脚本带着任务启动 CLI（非交互模式），会话做完一个 Issue 就退出。
- **Issue 就是上下文**：每个任务 Issue 写清要读的规格章节、要改的文件、验收标准、依赖与估时。新会话只读 `hua/AGENTS.md`、14 §1 通用部分和这个 Issue。
- **任务粒度半天到一天**：一个会话装得下，不需要压缩。
- **审查也是独立的短会话**，审查人与作者来自不同的额度池。

## 2. 额度池、槽位与身份

**额度池**（工具 + 账号，额度互相独立）：

| 池 | 启动命令（非交互） | 模型 |
|---|---|---|
| `codex` | `codex exec --yolo -c model_reasoning_effort=<强度> "<提示词>"` | GPT-6.3-Astra |
| `aiproxy` | `cxp aiproxy exec --yolo -c model_reasoning_effort=<强度> "<提示词>"` | GPT-6.3-Astra（独立 API 额度） |
| `agy` | `agy -p "<提示词>" --model <模型> --dangerously-skip-permissions --output-format stream-json` | Gemini Helium（low、medium 任务）、Gemini 4 Carbon（high、xhigh 任务） |
| `claude` | `claude -p "<提示词>" --model <模型> --effort <思考强度> --dangerously-skip-permissions --output-format stream-json --verbose` | Sonnet 5.6（low、medium 任务）、Opus 5.6（high、xhigh 任务） |

`--yolo` 与 `--dangerously-skip-permissions` 让工程师不经确认执行命令；隔离靠槽位目录与 15 §2 的规则。

**槽位**：一个槽位是一个工作目录 `~/pro/hua-mina/E<n>/hua`，带自己的签名密钥、git 身份、`engineer-env.sh E<n>` 环境与数据库权限（例如 E1 不拿管理员连接串）。**实现和修复的工程师 ID 跟着槽位走**（E1…E7 沿用 `.github/engineers.yml` 与 `allowed_signers`），提交与 PR 另写 `Agent: <池>`。一个槽位同时只跑一个任务；接手前确认旧进程已退出、工作树干净。

**并发**：每个池同时运行的任务数，配置在 `~/pro/hua-mina/.hua-dispatch/pools.conf`（不进仓库），派活脚本每轮重新读取，改完即生效。产品负责人随时可以让 B0 调整。2026-12-23 起：agy 2、claude 1，codex 与 aiproxy 为 0。槽位不够时脚本按 15 §1 新建槽位。

**分支归属**：PR 的后续提交（修复审查意见、rebase）一律在拥有该分支的槽位中进行（分支前缀 `e1/` → 槽位 E1），不论派给哪个池；commit-check 要求作者、Engineer trailer、签名人与分支角色一致。续做（含 B0 解除阻塞后重新就绪）按 Issue 最新评论中与任务 ID 匹配的分支派发，评论无记录时查正文。所属槽位忙时，续做和修复任务排队等待。无法识别分支前缀时，调度器暂停任务并通知 B0。

**交叉审查**：派活脚本为新任务按已登记的 E 槽位顺序轮转审查人 ID，跳过作者。上次分配的 ID 保存在 `~/pro/hua-mina/.hua-dispatch/last-reviewer.json`，跨轮次和重启继续轮转。审查使用与作者不同的池。PR 的 `Reviewed-by` 决定审查评论署名，同一 ID 可以并行审查多个 PR。

**审查目录**：派发顺序是修复、审查与续做、新任务，名额少时先让写好的 PR 合并。审查与续做之间按 Issue 优先级排序。审查只使用空闲的 E 槽位，优先选择作者以外的槽位。没有空闲 E 槽位时排队等待。P1–P3、P5 尚无强制写保护，暂停用于审查。P4 供调度器使用。重试时优先在原槽位续接，换槽位时开新会话。

**分级审查**（2026-12-17 产品负责人决定）：B0 拆任务时按风险打 `review/self` 或 `review/cross` 标签，没有标签按 `review/cross` 处理。

| 等级 | 适用 | 流程 |
|---|---|---|
| `review/self` | 只改文档或测试、小的界面改动、强度 low 或 medium，且不碰共享契约、核心层、数据库或存储、`.github`，不跨模块 | 作者会话在开 PR 前自审并在 PR 写自审结论，CI 通过后自动合并，不派审查会话 |
| `review/cross` | 共享契约、核心层、数据库或存储、跨模块、强度 high 或 xhigh、main 修复，以及需要 B0 批准方向的改动 | 照常派另一个池的审查会话 |

自审的 PR 实际改到高风险路径时（review-gate 判定需要 B0 的路径或数据库迁移），自动升级为交叉审查。B0 巡检时抽查已合并的自审 PR，发现问题开修复任务并把同类任务改为 `review/cross`。

**临时目录**：工程师会话为验证创建的临时目录（`~/pro/hua-mina/` 下自建的目录、`/tmp/hua-*` 等）在验证结束、会话退出前删除；槽位 E1–E7 与只读克隆 P1–P5 不属于临时目录。B0 巡检时清理超过 6 小时且无进程占用的遗留临时目录。

## 3. 任务 Issue

| 字段 | 内容 |
|---|---|
| 标题 | `[<任务ID>] <一句话>`，任务 ID 取自 [07](07-backlog.md) |
| 目标与验收标准 | 可检查的条目 |
| 读哪些 | 规格与 ADR 的具体章节（不写「通读」） |
| 改哪些 | 包与文件 |
| 依赖 | `Depends on #N`；依赖全部合并后才会被派发 |
| 估时 | 小时，指从开工到合并的历时，含审查、返工和检查等待，按 [00 §4](00-master-plan.md) 的实测值填写；超过 3 小时的拆开 |
| 标签 | 状态 `ready` / `in-progress` / `in-review` / `blocked`；强度 `effort/low|medium|high|xhigh`；池 `pool/codex|aiproxy|agy|claude|any`；里程碑用 GitHub Milestone |

**强度**由 B0 拆任务时按任务定，派活脚本按 `effort/` 标签传给 CLI（codex 与 aiproxy 用 `model_reasoning_effort`，agy 的强度写在模型标识里：例如 `gemini-helium-high`，与 `--effort` 同时指定会报错）。agy 实测（2026-12-15）：非交互模式能执行命令与提交；`stream-json` 依次输出 `init`（含 `conversation_id` 与模型）、`step_update`（含工具名与命令，可转成可读进度）、`result`（含 `status` 与 token 用量）；出错时退出码非 0；`agy usage` 可查剩余额度。并发运行时续接必须用 `--conversation <conversation_id>`，不能用 `-c`（`-c` 续接的是最近一次会话）。分配：ADR、核心层、共享契约、跨包设计用 xhigh（少用）；一般功能用 high；界面、补测试、文档用 medium；修 CI、rebase、小修用 low；审查用 high。agy 优先派界面类任务与审查，核心层先派 GPT-6.3-Astra，按实际表现调整。

B0 只拆到下一个里程碑；进入下一阶段前再拆。就绪队列（`ready` 且依赖已满足）保持不少于总并发数的两倍。

## 4. 派活脚本做什么

在 Linux 的管理克隆运行，需要 Python 3.11+、tmux、jq、已登录的 gh（含 project 权限）和相应池的 CLI。常驻在 tmux 会话 `hua-dispatch` 的 0 号窗口。不要让任务槽位切换管理克隆的分支。

创建 `~/pro/hua-mina/.hua-dispatch/pools.conf`。每行一个池和非负整数上限，空行和 `#` 后的注释会被忽略。缺省池和上限为 0 的池不派新任务，降低上限不会中断已启动的进程。当前配置如下。

```text
codex 0
aiproxy 0
agy 2
claude 1
```

agy 与 claude 按任务强度选模型，并保留一部分额度，配置在同目录的 `models.conf`，同样每轮重新读取。模型行为「池 任务强度 模型 [思考强度]」，思考强度只有 claude 填写；未配置的强度使用 `common.py` 中的 `DEFAULT_MODELS`。`reserve 池 5小时窗口百分比 每周百分比` 是停派线：派发前用 `agy usage` 或 `claude -p /usage` 查询，任一窗口的剩余额度不高于对应的值，或读不到额度时，该池暂停派发 30 分钟后再查。已在运行的会话不中断，所以停派线要高于产品负责人要求的下限。一次会话消耗的 5 小时额度远多于每周额度，两个值分开设。claude 池与 B0 会话共用同一账号的额度。 codex 也可以设停派线，用 `codex_quota.py` 查询；没有设时不查询。

```text
agy medium gemini-helium-high
agy high gemini-4-carbon-high
claude medium claude-sonnet-5-6 high
claude high claude-opus-5-6 high
reserve agy 55 45
reserve claude 25 15
reserve codex 0 35
```

claude 会话只带读写文件与运行命令的工具，不加载技能清单和外部 MCP（开场上下文由约 3.2 万降到 1.5 万 token）。派活说明要求先定位再按行段读、测试只看失败部分。界面与大任务按一个页面或一项能力拆分，做完换新会话，避免上下文越积越长。

**拆分与返工**（2026-12-28，依据最近 110 个 PR）：改动 300 行以内的 PR 平均退回 0.2 次，300–800 行 0.9 次，800–2000 行 1.7 次。返工用量约七成来自审查退回。因此：

- 单个任务估时不超过 3 小时，预计改动不超过 800 行（不含生成文件、快照和文案）。超出时按「服务与数据、界面、打包、端到端」或按一项能力拆开。拆开就无法验证的可到 4 小时。
- 作者推送前自查同类位置、异常值、重启与并发、共享样式的影响，并在本机跑通受影响的桌面用例。返工会话先列全问题再改，一次推送。
- 审查首轮一次列全，同类问题合并成一条规则；复审以上轮意见和新增差异为主。涉及数据丢失、误扣费、泄密的问题任何一轮都要退回。
- 同一 PR 第 3 次被退回时提醒 B0，由 B0 决定改做法、定规则或重拆。
- 进度总表每天列出最近 24 小时的实现、返工、审查用量，以及返工 4 次以上和单次会话超过 20M token 的任务。

每轮结束 60 秒后开始下一轮。配置错误时停止派新任务并在窗口报错。任务和池状态保存在配置目录，文件锁保证只有一个调度进程。


1. 读 `pools.conf`；对每个有空位、未暂停的池，取优先级最高的就绪 Issue（按里程碑、关键路径、`pool/` 标签），分配空闲槽位，在 `hua-dispatch` 中新开窗口 `#<N>-<池>` 启动任务提示词（[14 §8](14-onboarding-prompts.md#8-派活模式的提示词)），输出同时写入 `~/pro/hua-mina/.hua-logs/tasks/`。
2. PR 开出后按 §2 分级。自审时作者以 `/approve self` 开头评论，列出检查项和运行过的检查。等待合并时每轮重读 Issue 标签，升级为交叉审查后派另一个池开审查会话。审查要求修改或检查失败，派原池开修复会话。重试时以最近一次有效退回后是否有新提交判断修复是否已推送。`hua/scripts/auto-merge.sh` 每轮最多合并一个 PR，签名与审查门禁通过后，落后于当前 main 的分支即使旧 CI 失败也先自动同步 main。同步后 24 小时内，若文件树与上次同步结果一致、未被退回且仍能无冲突合入 main，可跳过重复同步。main 多出的提交只涉及进度文档（STATUS、07-backlog、DECISIONS、plan-overview、本文件）和 `hua/scripts/dispatch/` 时，不同步，沿用已通过的检查。遇到冲突或自动更新失败时，同一提交只给分支所属槽位派一次低强度变基，交叉审查由原审查人低强度确认变基结果。自审与交叉审查在有效的自动同步后均保留批准。自审还要核对 GitHub 验签的 web-flow 合并提交，其父提交须与派活脚本记录的分支和 main 提交一致，文件树须与预期相同。变基、重签或修复后作者须重新自审。重新自审不会延长 24 小时同步窗口。同步超时后先重查远端提交，确认未更新才提醒作者，结果未知时暂停合并并在下一轮重查。交叉审查只有文件树与已审查版本合入 main 的结果一致才保留批准，新提交仍须通过签名检查、审查门禁和本轮分片测试的 `ci` 汇总。
   PR 触发桌面打包时，三个目标都要有结果。任何目标执行后失败都退回作者修复。执行机未接单就结束、启动失败或被取消时，同一提交的该目标自动重跑一次，仍未成功则暂停合并，不派作者修复。运行中的任务继续等，`Unsigned win-x64` 必须成功。仅 `Unsigned mac-arm64`、`Unsigned mac-x64` 排队超过 60 分钟仍未接单时可跳过等待，合并评论列出对应目标。Mac 目标因 GitHub 没有空闲执行机而被取消、另一种 Mac 已通过时同样跳过。交付安装包前，主干打包仍须三个目标全部通过。

3. 记录每个任务的开始与结束时间、尝试次数、token 用量（codex `--json` 与 agy `stream-json` 输出中都有），写入日志。
4. 运行 `hua/scripts/b0-pending.sh`，B0 待办照旧追加到 `b0-alerts.log`。
5. 每小时更新计划表简介和 README，运行 `hua/scripts/progress-report.sh --project --preview` 可预览。总览与日报共用 GitHub 统计、各池并发配置和 B0 维护的 [整体进度、里程碑名称及预计完成时间](plan-overview.json)。北京时间每天 09:00 起首次维护时发布项目状态，失败后下轮重试，当天已有更新则跳过。B0 在同一配置中维护 `status`（`ON_TRACK`、`AT_RISK` 或 `OFF_TRACK`）。风险列出带 `blocked` 的打开 Issue，预览用 `hua/scripts/progress-report.sh --status --preview`。按 UTC 每天更新一次置顶的[进度总表](https://github.com/HUAHUAI23/hua/issues/116)并执行 `hua/scripts/sync-plan.py`。同步保留手工排期，首次用里程碑起止日期填充。计划表缺少「审查等级」单选字段时自动创建，按 Issue 标签同步为 `self` 或 `cross`，未标或同时标两级按 `cross`。手动预览总表用 `hua/scripts/progress-report.sh --preview`。

优先级按 M0–M5、关键路径（`critical-path`、`critical` 或 `关键路径`）、指定池优先于 any、Issue 编号升序排列。`Depends on #N` 可指 PR 或由合并 PR 关闭的 Issue，多个编号用逗号分隔。实现和修复由同一槽位处理，审查按 §2 分配空闲目录，优先使用 agy 池。仅接管脚本已派发的任务。任务从 `ready` 转为 `in-progress`，有可审查 PR 且在 Issue 回报了 PR 编号或链接后转为 `in-review`，退回改为 `in-progress`。合并后移除状态标签。处理完阻塞后 B0 移除 `blocked` 与 `b0` 并重新加 `ready`。

**会话停下时**：

| 情况 | 判断 | 处理 |
|---|---|---|
| 正常完成 | 退出码 0 且 PR 已开出或 Issue 已回报 | 释放槽位，按等级派审查或等待合并，再派下一个 |
| 工具执行器启动失败 | 日志含 `failed to spawn code-mode host` 等 | 至少等 60 秒后按原 ID 续接，不占两次失败重试 |
| 429 限流 | 日志中有 `429` | 该池暂停 12 分钟后续接原会话；期间新活派给其他池 |
| 额度用尽 | 日志中有 usage limit 等 | 停用该池，30 分钟后用一个待派任务试探，agy 先查 usage。未完成的任务改派其他池，跨池从原分支和 Issue 恢复 |
| 卡死 | 日志 40 分钟无增长（含排队等整仓构建的时间） | 杀掉后续接一次 |
| 空转 | 1 小时无新提交，或用时超过估时两倍 | 停掉后续接，要求先提交进度并说明卡点 |
| 提前退出未完成 | 没有 PR、没有推送或 Issue 无回报 | 续接并指出未完成的验收条目 |
| 登录过期、CLI 损坏 | 同一池连续两次启动失败 | 停用该池，通知 B0 转告产品负责人 |

续接：codex 与 aiproxy 用 `exec resume <会话 ID>`，agy 用 `--conversation <conversation_id>`；脚本同时记录会话 ID 和所属 CLI。只有槽位和 CLI 均相同时才复用 ID，codex 与 aiproxy 可互相续接。跨 CLI、来源未知或恢复时会话不存在，均开新会话，提示词附上 Issue、已有 PR 和最新审查意见。会话不存在不占用重试次数。同一任务自动重试不超过 2 次，之后加 `blocked` 与 `b0` 标签交给 B0（重拆或改方向）。工程师每完成一个能编译的小步就提交并推送，进程被杀也不丢活。

**估时与日志**：按 [00 §4](00-master-plan.md) 的上限将每人日折算为 2 小时，`common.estimate` 同时识别「小时」和旧的「人日」。未标估时仍检查进程、日志增长和提交。每次尝试在 `~/pro/hua-mina/.hua-logs/tasks/` 写独立的 `.log`，首行显示会话 ID。启动前没有分配 ID 时显示 pending。结束后把时间、次数、退出码、池和 token 用量追加至同目录的 `tasks.csv`，中途被杀时只能记录已收到的用量。agy 窗口显示步骤状态、工具名和命令或路径，用量统计取最终 `result.usage.total_tokens`，不重复累加步骤用量。CLI 启动前即失败且没有会话 ID 时重新启动，绝不续接最近会话。工作树有未提交改动时保留现场交 B0 处理。

**窗口**：成功的任务窗口保留 30 分钟后关闭；失败或卡住的窗口保留到处理完。日志永久保留。

## 5. 产品负责人怎么看

- **计划表**：[GitHub Projects 时间线](https://github.com/users/HUAHUAI23/projects/1/views/4)，按里程碑分组，卡片显示状态、池、估时与计划日期。
- **里程碑**：GitHub Milestones M1–M5，带截止日期与完成百分比。
- **进度总表**：置顶 Issue，中文，每天更新：各里程碑完成率与预计完成日、当天合并、卡住与待拍板事项、各池 token 消耗与最费的任务。
- **查槽位占用**：调度器跳过运行中和人工接管的槽位。其余目录（含子目录）有进程占用时暂停分配，进程运行超过 6 小时后向 `~/pro/hua-mina/.hua-logs/b0-alerts.log` 写入槽位、PID 和运行时长。同一槽位、PID 和启动时间只提醒一次。请 B0 核实进程用途，调度器不会终止该进程。
- **看工作过程**：`tmux attach -t hua-dispatch`，`Ctrl-b w` 选窗口，`Ctrl-b d` 离开。要插手：在该窗口 `Ctrl-c`（脚本记为人工停止，不自动重试），再在 `hua/scripts/dispatch.sh status` 所示的实际运行目录（审查时按 PR 署名查找目录可能有误）用 `codex resume <会话 ID>` / `cxp aiproxy resume <会话 ID>` / `agy --conversation <ID>` 进入交互会话（会话 ID 写在任务日志开头）；说完后让它继续，PR 开出后脚本照常接管。

## 6. B0 的工作方式

未合并的 PR 达到 7 个，或有 PR 正在等审查名额时，只派 M0 新任务，名额优先用于修复和审查。跨池审查 2 分钟内没有名额，或其他池都还要冷却 2 分钟以上时，由同池的另一名工程师审查。自动合并先处理最早开的 PR。需要让某个 PR 先合时，B0 把 PR 号写入 `~/pro/hua-mina/.hua-dispatch/merge-first`，它打开期间其他 PR 不合并，关闭后自动失效。

B0 保持每 30 分钟一次巡检（[13 §1.3](13-team-and-handover.md#13-b0-如何工作)）：方向性 PR、`b0` 与 `blocked` Issue、补足就绪队列、按产品负责人要求改 `pools.conf`、更新 STATUS。B0 不写实现代码、不合并 PR。

常用命令：`hua/scripts/dispatch.sh status`（各池并发、运行中任务、暂停的池、卡住的任务），`dispatch.sh pause|resume [池]`，启动：`tmux new-session -d -s hua-dispatch 'hua/scripts/dispatch.sh run 2>&1 | tee -a ~/pro/hua-mina/.hua-logs/dispatch.log'`。

首次部署自更新功能时，B0 需在 P4 管理克隆（`~/pro/hua-mina/P4/hua`）快进到最新 main 并手动重启一次控制器。此后每轮派发前，控制器执行 `git fetch origin main`。如果新增提交涉及 `hua/scripts/dispatch/`（含 `report.py` 和 `prompts/`）、`hua/scripts/auto-merge.sh` 或 `hua/scripts/b0-pending.sh`，且 P4 在 main 上、工作树干净，就用 `git merge --ff-only` 快进到本轮获取的版本，再用 `os.execv` 保留原启动参数重启自身。运行中的 worker 继续执行，控制器从文件恢复任务状态。仅有其他文件变更时不更新检出。

P4 不在 main、存在本地改动（含未跟踪文件）或更新失败时，控制器在 `~{{CONNSTR_offyvfnt}}.log` 提醒 B0，继续本轮调度并在下一轮复查。B0 可查看 `dispatch.log` 和 P4 的 `git status`，处理本地改动、分支分叉或网络故障。

全局暂停与单池暂停独立生效。运行 `resume <池>` 同时清除该池的启动失败或冷却记录。运行 `pause` 只停止新派发，仍监视进程、处理合并和 B0 待办。日志目录应预先用 `mkdir -p ~/pro/hua-mina/.hua-logs` 创建。

单任务验收时，确认调度器没有其他活动任务，在 `hua-dispatch` 中新开窗口，从管理克隆运行 `hua/scripts/dispatch.sh run --only 128`。脚本等到两个槽位空闲才分配实现与审查，启动前再次检查工作树及其子目录中是否有进程。请 B0 在验收期间保留这两个槽位。只派指定 Issue，自动合并也限于对应 PR，跳过全局待办、总表和计划表同步，完成或阻塞后退出。故障演练可在独立环境运行 `python3 -B -m unittest discover -s hua/scripts/dispatch`，测试使用临时 HOME、独立 tmux、模拟模型和 GitHub，不会改动真实任务。

## 7. 实施步骤

1. B0：把 M1 剩余与 M2 拆成任务表（按 §3），写 Issue 模板与派活规则。
2. 一个 codex 工程师：批量建 Issue、Milestones 与 Projects 看板；写 `dispatch.sh` 与进度总表脚本；槽位 E5–E7 的密钥、`engineers.yml` 与 `allowed_signers`；agy 输出转可读文本。由 agy 审查。
3. B0 验收后开跑：首批 TSK-1（#108）、FCT-1（#109）、补齐 LOOP-0（#70）、GEN-OAI、MED-2。旧的 E1–E4 交互会话退出，keepalive 停用。
