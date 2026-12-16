# 16 · 任务派发：一个任务一个会话

> 状态：2026-12-15 产品负责人确定，实施中。派活脚本上线前仍按 [15 §4.4](15-dev-environment.md#44-工程师是-ai-编程会话时) 的 keepalive 方式工作；上线后以本文为准，keepalive 停用。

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
| `agy` | `agy -p "<提示词>" --model gemini-4-neon-<强度> --dangerously-skip-permissions --output-format stream-json` | Gemini 4 Neon（默认 High） |

`--yolo` 与 `--dangerously-skip-permissions` 让工程师不经确认执行命令；隔离靠槽位目录与 15 §2 的规则。

**槽位**：一个槽位是一个工作目录 `~/pro/hua-mina/E<n>/hua`，带自己的签名密钥、git 身份、`engineer-env.sh E<n>` 环境与数据库权限（例如 E1 不拿管理员连接串）。**工程师 ID 跟着槽位走**（E1…E6 沿用 `.github/engineers.yml` 与 `allowed_signers`），提交与 PR 另写 `Agent: <池>`。一个槽位同时只跑一个任务；接手前确认旧进程已退出、工作树干净。

**并发**：每个池同时运行的任务数，配置在 `~/pro/hua-mina/.hua-dispatch/pools.conf`（不进仓库），派活脚本每轮重新读取，改完即生效。产品负责人随时可以让 B0 调整。当前：codex 2、aiproxy 3、agy 2（共 7，需要槽位 E1–E7）。槽位不够时脚本按 15 §1 新建槽位。

**分支归属**：PR 的后续提交（修复审查意见、rebase）一律在拥有该分支的槽位中进行（分支前缀 `e1/` → 槽位 E1），不论派给哪个池；commit-check 要求作者、Engineer trailer、签名人与分支角色一致。

**交叉审查**：审查人必须来自另一个池和另一个槽位；review-gate 只要求「非作者」，跨池由派活脚本保证。

## 3. 任务 Issue

| 字段 | 内容 |
|---|---|
| 标题 | `[<任务ID>] <一句话>`，任务 ID 取自 [07](07-backlog.md) |
| 目标与验收标准 | 可检查的条目 |
| 读哪些 | 规格与 ADR 的具体章节（不写「通读」） |
| 改哪些 | 包与文件 |
| 依赖 | `Depends on #N`；依赖全部合并后才会被派发 |
| 估时 | 人日；超过 1 天的拆开 |
| 标签 | 状态 `ready` / `in-progress` / `in-review` / `blocked`；强度 `effort/low|medium|high|xhigh`；池 `pool/codex|aiproxy|agy|any`；里程碑用 GitHub Milestone |

**强度**由 B0 拆任务时按任务定，派活脚本按 `effort/` 标签传给 CLI（codex 与 aiproxy 用 `model_reasoning_effort`，agy 的强度写在模型标识里：`gemini-4-neon-low|medium|high|xhigh`，与 `--effort` 同时指定会报错）。agy 实测（2026-12-15）：非交互模式能执行命令与提交；`stream-json` 依次输出 `init`（含 `conversation_id` 与模型）、`step_update`（含工具名与命令，可转成可读进度）、`result`（含 `status` 与 token 用量）；出错时退出码非 0；`agy usage` 可查剩余额度。并发运行时续接必须用 `--conversation <conversation_id>`，不能用 `-c`（`-c` 续接的是最近一次会话）。分配：ADR、核心层、共享契约、跨包设计用 xhigh（少用）；一般功能用 high；界面、补测试、文档用 medium；修 CI、rebase、小修用 low；审查用 high。agy 优先派界面类任务与审查，核心层先派 GPT-6.3-Astra，按实际表现调整。

B0 只拆到下一个里程碑；进入下一阶段前再拆。就绪队列（`ready` 且依赖已满足）保持不少于总并发数的两倍。

## 4. 派活脚本做什么

常驻在 tmux 会话 `hua-dispatch` 的 0 号窗口，每轮（几分钟）：

1. 读 `pools.conf`；对每个有空位、未暂停的池，取优先级最高的就绪 Issue（按里程碑、关键路径、`pool/` 标签），分配空闲槽位，在 `hua-dispatch` 中新开窗口 `#<N>-<池>` 启动任务提示词（[14 §8](14-onboarding-prompts.md#8-派活模式的提示词)），输出同时写入 `~/pro/hua-mina/.hua-logs/tasks/`。
2. PR 开出后，派另一个池开审查会话；审查要求修改，派原池开修复会话。合并沿用 `hua/scripts/auto-merge.sh`。
3. 记录每个任务的开始与结束时间、尝试次数、token 用量（codex `--json` 与 agy `stream-json` 输出中都有），写入日志。
4. 运行 `hua/scripts/b0-pending.sh`，B0 待办照旧追加到 `b0-alerts.log`。
5. 每天更新一次置顶的「进度总表」Issue。

**会话停下时**：

| 情况 | 判断 | 处理 |
|---|---|---|
| 正常完成 | 退出码 0 且 PR 已开出或 Issue 已回报 | 释放槽位，派审查，再派下一个 |
| 429 限流 | 日志中有 `429` | 该池暂停 10–15 分钟后续接原会话；期间新活派给其他池 |
| 额度用尽 | 日志中有 usage limit 等 | 停用该池，每 30 分钟试一次；未完成的任务改派其他池 |
| 卡死 | 日志 20 分钟无增长 | 杀掉后续接一次 |
| 空转 | 1 小时无新提交，或用时超过估时两倍 | 停掉后续接，要求先提交进度并说明卡点 |
| 提前退出未完成 | 没有 PR、没有推送或 Issue 无回报 | 续接并指出未完成的验收条目 |
| 登录过期、CLI 损坏 | 同一池连续启动失败 | 停用该池，通知 B0 转告产品负责人 |

续接：codex 与 aiproxy 用 `exec resume <会话 ID>`，agy 用 `--conversation <conversation_id>`；会话 ID 由脚本从启动输出中记录，不用「最近一次」，避免并发时接错会话。同一任务自动重试不超过 2 次，之后加 `blocked` 与 `b0` 标签交给 B0（重拆或改方向）。工程师每完成一个能编译的小步就提交并推送，进程被杀也不丢活。

**窗口**：成功的任务窗口保留 30 分钟后关闭；失败或卡住的窗口保留到处理完。日志永久保留。

## 5. 产品负责人怎么看

- **计划表**：GitHub Projects 看板的时间线视图，按里程碑分组，卡片显示状态、池、估时与计划日期。
- **里程碑**：GitHub Milestones M1–M5，带截止日期与完成百分比。
- **进度总表**：置顶 Issue，中文，每天更新：各里程碑完成率与预计完成日、当天合并、卡住与待拍板事项、各池 token 消耗与最费的任务。
- **看工作过程**：`tmux attach -t hua-dispatch`，`Ctrl-b w` 选窗口，`Ctrl-b d` 离开。要插手：在该窗口 `Ctrl-c`（脚本记为人工停止，不自动重试），再在槽位目录用 `codex resume <会话 ID>` / `cxp aiproxy resume <会话 ID>` / `agy --conversation <ID>` 进入交互会话（会话 ID 写在任务日志开头）；说完后让它继续，PR 开出后脚本照常接管。

## 6. B0 的工作方式

B0 保持每 30 分钟一次巡检（[13 §1.3](13-team-and-handover.md#13-b0-如何工作)）：方向性 PR、`b0` 与 `blocked` Issue、补足就绪队列、按产品负责人要求改 `pools.conf`、更新 STATUS。B0 不写实现代码、不合并 PR。

常用命令（脚本上线后）：`hua/scripts/dispatch.sh status`（各池并发、运行中任务、暂停的池、卡住的任务），`dispatch.sh pause|resume [池]`，启动：`tmux new-session -d -s hua-dispatch 'hua/scripts/dispatch.sh run 2>&1 | tee -a ~/pro/hua-mina/.hua-logs/dispatch.log'`。

## 7. 实施步骤

1. B0：把 M1 剩余与 M2 拆成任务表（按 §3），写 Issue 模板与派活规则。
2. 一个 codex 工程师：批量建 Issue、Milestones 与 Projects 看板；写 `dispatch.sh` 与进度总表脚本；槽位 E5、E6 的密钥、`engineers.yml` 与 `allowed_signers`；agy 输出转可读文本。由 agy 审查。
3. B0 验收后开跑：首批 TSK-1（#108）、FCT-1（#109）、补齐 LOOP-0（#70）、GEN-OAI、MED-2。旧的 E1–E4 交互会话退出，keepalive 停用。
