# 15 · 开发环境与协同方式

> 适用于当前的开发机：一台共用的 Linux 服务器，工作区 `~/pro/hua-mina/`，其中 `hua/` 由 B0 使用，`E1/hua` … `E4/hua` 分别是四位工程师的克隆。
> 本文回答三个问题：开发需要哪些条件；多人共用一台机器时如何互不干扰；B0 如何与四位工程师协同。

---

## 1. 开发条件

### 1.1 现在（M0–M3）就需要

桌面端是本地优先的：**M0–M3 不需要 PostgreSQL、Redis 或任何云端资源**，本地数据全部在 SQLite 与本地文件中。

| 条件 | 现状 | 谁来做 |
|---|---|---|
| Node `^24.22.3` | ✅ E1 已用 nvm 安装 24.22.3 并设为全机默认（F1）；新开的 shell 生效 | — |
| pnpm 11.28.5 | ✅ 已有 | — |
| ffmpeg / ffprobe | ✅ 已有（`/usr/bin`） | — |
| 无显示器环境下运行 Electron | ✅ 有 `xvfb-run`；端到端测试与截图用 Playwright + xvfb | E1 在 F1 中验证 |
| 模型 | **开发阶段一律用 mock**，不需要 key（§1.3） | — |
| GitHub CLI `gh`（创建 PR、评论 `/approve`、查看检查结果） | ✅ 已安装在 `~/.local/bin/gh` 并登录 `HUAHUAI23`（复用 git 的凭据，权限 repo、workflow） | — |
| GitHub Actions | ✅ 已启用。macOS、Windows 验证用 GitHub 托管的 runner（`macos-latest`、`windows-latest`），见 §1.4 | — |
| 能看界面的电脑（macOS 或 Windows） | 服务器没有显示器；交互与视觉验收需要一台桌面电脑，或者给服务器配 VNC | 产品负责人 |

### 1.4 macOS 与 Windows 的验证（F1 起）

- 没有专用的 macOS、Windows 测试机；安装包的构建与冒烟测试用 **GitHub 托管的 runner**（`macos-latest`、`windows-latest`）。
- 所有 PR 都运行 Linux 检查。macOS、Windows 的打包和冒烟在手动触发、每晚定时以及桌面或打包配置相关的 PR 上运行。CI 使用独立的 CI 角色。详情见 [Hua CI 检查](ci-gates.md)。
- 人工的交互与视觉验收：由产品负责人在自己的电脑上安装每晚的构建产物（开发阶段不签名，按 D4 手动信任）。

### 1.2 第 9–11 周起（M4 云端）需要

| 资源 | 规格 | 用途 |
|---|---|---|
| PostgreSQL 16+ | **开发阶段一个实例即可**，每人一个数据库（见 §3）；staging 上线前另备一个 | 云端账号、会员、计费、网关、云空间 |
| Redis 7 | **开发阶段一个实例即可**，每人用不同的 db 编号；staging 另备 | 限流、并发准入、锁 |
| S3 兼容对象存储 | 开发阶段一个桶（已备好），每人一个前缀；staging 前另备一个桶 | 网关临时桶、发布文件、云空间 |
| 短信、支付宝的测试账号 | 沙箱 | 登录与支付联调 |

在此之前，E2 本地开发云端时可以用 docker compose 起 PG、Redis、MinIO；云端连接串在 **staging 部署前（约第 11 周）** 提供即可。到时按 §3 的方式交付，不要发在聊天里。

### 1.3 模型：开发阶段只用 mock

产品负责人决定（2026-12-12）：**开发阶段不调用真实模型，全部用 mock**；工程完成、灰度发布时由产品负责人用真实 key 测试。因此：

- 对话（LLM）、生图、生视频的 Provider 都必须有 mock 实现：确定性的、可录制回放的假响应（流式输出、工具调用、错误、超时、取消都要能模拟），在 `HUA_MODEL_MODE=mock`（默认值）时启用；
- 测试、CI、演示脚本、评测用例全部基于 mock 与录制回放；B6、B7 中「每周真实模型评测」推迟到灰度阶段；
- 需要真实 key 的 harness 端到端测试（读取 `DEEPSEEK_API_KEY`）在没有 key 时跳过，这是预期行为；
- 灰度时产品负责人在环境文件中加入 key 并设 `HUA_MODEL_MODE=real`，届时再定 key 的种类与消费上限。

## 2. 多人共用一台机器：隔离规则

四个人在同一台机器、同一个系统用户下开发，下面这些**必须按人隔离**，否则会互相覆盖数据、抢端口：

| 项 | 规则 | 例子（E2） |
|---|---|---|
| 代码 | 每人一个独立克隆，只在自己的克隆里工作 | `~/pro/hua-mina/E2/hua` |
| git 身份 | 每个克隆单独配置（不用全局配置，全局配置是产品负责人的个人邮箱） | `E2-<名字>` + noreply 邮箱 |
| 签名密钥 | 每人一把 SSH 密钥（[12 §2](12-github-conventions.md#2-身份工程师-id)） | `~/.ssh/hua_e2` |
| 运行数据目录 | `DSH_HOME` / `HUA_HOME` 指向自己的目录，**绝不共用** `~/.dsh` | `~/.hua-dev/E2` |
| 端口 | 每人一个端口段 | E1 31xx、E2 32xx、E3 33xx、E4 34xx；B0 30xx |
| 密钥与连接串 | 每人一份环境文件，放在仓库之外，权限 600 | `~/.config/hua/E2.env` |
| 构建资源 | 机器 16 核、约 25 GB 内存；全量构建很重，**同一时间最多两人跑全量构建**，平时用增量构建与聚焦测试 | — |
| 临时工作目录 | 审查或试验用的 worktree、临时数据放在**自己的目录下**，用完即删；不放在 `~/pro/hua-mina/` 根目录或 `/tmp` | `~/pro/hua-mina/E2/review-38` |

### 2.1 自己产生的垃圾自己清理

共用机器的磁盘与内存有限，每个人对自己产生的东西负责。**PR 合并或关闭后、每次收工前**检查一遍：

| 东西 | 清理方式 |
|---|---|
| 审查或试验用的 worktree | `git worktree remove --force <目录>`，再 `git worktree prune`。不要直接 `rm -rf`，那样会在仓库里留下失效的 worktree 记录 |
| 已合并的本地分支 | `git fetch --prune && git branch -D <分支>`。远程分支由 GitHub 在合并时自动删除（仓库已开启 `delete_branch_on_merge`） |
| 自己启动的后台进程 | dev server、Electron、mock 模型服务、测试残留进程，用完就停（`pkill -f <自己的目录>` 只杀自己目录下的） |
| 临时测试数据与构建产物 | `~/.hua-dev/<角色>/` 下的试验数据、自己目录下不再需要的输出；`/tmp` 中自己创建的目录 |

只清理自己的东西，不删除别人的目录与进程。发现别人遗留的，在 Issue 中提醒对方。

**AI 编程会话**：每条命令都在新的 shell 中执行，`source` 加载的变量不会保留。**通用做法**：构建、测试、启动应用的命令都以 `source hua/scripts/engineer-env.sh <角色> >/dev/null &&` 开头（`hua/AGENTS.md` 中的规则，Codex 与 Claude Code 都会读取）。对 Claude Code，每个克隆里另有一份 `.claude/settings.local.json`（已被全局 gitignore 忽略），其中的 `env` 让 `HUA_ROLE`、`HUA_HOME`、`DSH_HOME`、端口段、`HUA_ENV_DIR`、`HUA_MODEL_MODE` 对每条命令自动生效；需要密钥（云端连接）的命令仍要在同一条命令里先 `source hua/scripts/engineer-env.sh <角色> >/dev/null &&`。修改这份设置后需要重启会话。

真人在终端中工作时，每次打开终端先加载自己的环境（脚本见 `hua/scripts/engineer-env.sh`）：

```bash
cd ~/pro/hua-mina/E2/hua
source hua/scripts/engineer-env.sh E2
```

脚本会设置 `DSH_HOME`、`HUA_HOME`、端口段，并加载 `~/.config/hua/E2.env`（如果存在）；同时检查当前克隆的 git 身份是否以 `E2-` 开头。

## 3. 密钥与连接串的交付方式

- **不要把 key 或连接串发在聊天、Issue、PR、提交信息里**，也不要写进仓库中的任何文件。
- 环境文件放在共用开发机的工作区 `~/pro/hua-mina/.hua-env/`（目录权限 700，文件 600）。工作区本身不是 git 仓库，这里的文件不会被提交；`engineer-env.sh` 会从仓库向上找到这个目录。不在这台机器上开发时，用 `~/.config/hua/`。

  | 文件 | 内容 | 谁加载 |
  |---|---|---|
  | `cloud-dev.env` | 云端开发资源：PG 管理员连接、Redis、对象存储 | 角色文件中写了 `HUA_ENV_INCLUDE="cloud-dev"` 的人（B0、E2） |
  | `<角色>.env` | 个人配置，例如 `HUA_CLOUD_DATABASE_URL`（指向自己的库）、`HUA_ENV_INCLUDE` | 本人 |

  做云端实现的工程师不加载 `cloud-dev.env`：由 B0 用管理员连接为他建一个只拥有自己开发库的应用角色（如 E1 的 `hua_e1_app` / `hua_dev_e1`），把应用连接、Redis 库号（按角色 B0=0 … E4=4）、JWT 密钥等写进他的 `<角色>.env`。服务与迁移都用应用角色运行。

- 仓库里只放变量**名字**的清单（`hua/docs/env.example`，F1 时由 E1 建立）。
- B0 不需要看到任何值；检查与测试只读取环境变量。
- 云端多人共用一个开发实例时，按人区分：
  - PostgreSQL：每人一个**数据库**（`hua_dev_b0`、`hua_dev_e2` …）。不能按 schema 区分，因为云端服务本身就用 schema 划分领域（`identity`、`billing` …，见 [10](10-cloud-architecture.md)）；
  - Redis：每人一个 db 编号（B0 → 0、E1 → 1 … E4 → 4），键再加前缀 `hua:`；
  - 对象存储：每人一个前缀（`dev/e2/`）。
- 只有做云端的人需要连接串：M4 起是 E2 与 B0，其他人的环境文件里只有模型 key。

## 4. B0 如何与四位工程师协同

### 4.1 事实来源：GitHub

| 内容 | 位置 |
|---|---|
| 要做什么、谁在做 | GitHub Issues + Projects 看板（任务 ID 来自 [07](07-backlog.md)） |
| 做完的代码 | 工程师把分支推到 `origin`，开 PR |
| 审查结论 | PR 评论 `/approve <ID>` 或 `/changes <ID>`（[12 §7](12-github-conventions.md#7-审查)） |
| 项目状态 | `hua/docs/STATUS.md`（B0 每周一更新） |

### 4.2 一次巡检做什么

B0 每 30 分钟自动巡检一次（启动方式见 [13 §1.3](13-team-and-handover.md#13-b0-如何工作)）。B0 在自己的克隆 `~/pro/hua-mina/hua` 中工作，从不修改工程师的克隆：

B0 只负责方向、工程走向与验收，不写实现代码、不合并 PR、不审查代码细节（2026-12-13 产品负责人决定）。代码审查与合并由工程师互审完成，见 [12 §3](12-github-conventions.md)。

1. `git fetch origin --prune`，`gh pr list` 查看打开的 PR，`gh issue list --label b0` 查看待回复的 Issue；
2. **只审需要 B0 的非草稿 PR**：`review-gate` 提示需要 B0 的 `/approve`（修改了 `.github/review-rules.yml` 中的方向性路径：ADR、共享契约、核心层基线、云端 API、`.github`）。只看方向、架构边界、与已有决定是否一致、验收标准是否可检验；合格评论 `/approve B0-claude`，不合格写方向性意见并 `/changes B0-claude`。批准后由审查人合并；
3. 处理带 `b0` 标签的 Issue（方向问题、需要拍板的事、阻塞、接口变更请求）；
4. **看进度**：对照 [03](03-m0-foundation.md)、[07](07-backlog.md) 检查里程碑进度，找出卡住的工作（长时间没人审查的 PR、检查失败的 PR、已批准但未合并的 PR、阻塞的 Issue），在对应的 PR 或 Issue 中督促；
5. 定期在自己的克隆里拉取最新 `main`，验收已合并的功能是否真正可用（构建、端到端演示）；发现问题开 Issue 并指派；
6. **督促空闲的工程师**：运行 `hua/scripts/notify-engineer.sh status`。会话空闲、而手上还有待办（要修改的 PR、请他审查的 PR、已分配的 Issue）时，发一条消息写明下一步；没有待办时，按 07 指派下一个任务；
7. 更新 `STATUS.md`，为每个人确认下一个任务。

### 4.3 避免互相冲突

- **每个模块只有一个负责人**；改别人的模块要先在 Issue 中说明，由负责人审查。
- **共享文件归 E1 维护**：`pnpm-workspace.yaml`、`tsconfig.base.json`、`tsdown.config.ts`、`.oxlintrc.json`、bundle 与 profile 配置。其他人需要修改时提 Issue，或者在 PR 中只改自己那一行并请 E1 审查。
- **接口先行**：跨块调用先合入 Service Definition + fake，消费方基于 fake 开发，不等实现。
- 分支以当天合并为目标；开工前 `git fetch && git rebase origin/main`。

### 4.4 工程师是 AI 编程会话时

> 派活脚本上线后改为「一个任务一个会话」，见 [16](16-task-dispatch.md)；本节的 keepalive 与 `notify-engineer.sh` 只在过渡期使用。

当前 E1–E4 是运行在本机 tmux 中、各自目录（`~/pro/hua-mina/E?/hua`）下的 Codex 会话。**事项与结论都记在 GitHub 的 PR 与 Issue 中**。Codex 会话做完一轮就停下等待输入，所以 B0 用 `hua/scripts/notify-engineer.sh` 直接往会话里发消息：发通知、在会话空闲时督促继续。产品负责人不需要传话：

| 工程师要做的 | 方式 |
|---|---|
| 请人审查 | 把 PR 从 Draft 转为 Ready for review，在评论中请 `Reviewed-by:` 指定的审查人审查；修改方向性路径时 B0 也会审查 |
| 看审查结果、审查别人 | 每次继续工作前查看自己 PR 的评论，并查看请自己审查的 PR；审查通过且检查全部通过后由审查人 squash 合并 |
| 提问、请求拍板、报告阻塞 | 开 Issue 或给 Issue 加 `b0` 标签，下一次巡检时回复 |
| 等待合并时 | 不要等，继续做不依赖该 PR 的下一个任务；依赖时基于对方分支叠加开发 |
| 合并 | 由审查人合并；作者不合并自己的 PR，不推送 `main` |

另外：

- 每个会话启动时先读 `hua/AGENTS.md`、`hua/docs/STATUS.md`、自己的入职提示词（[14](14-onboarding-prompts.md)）和分配给自己的 Issue；会话只在启动时读取 AGENTS.md，规则更新后需要提醒正在运行的会话 `git rebase origin/main` 并重新读取；
- 每个会话只在自己的克隆里写文件，不进入其他人的目录；
- 只有需要产品负责人决定的事，B0 才汇总给产品负责人；产品负责人发给工程师的通知，以 B0 写好的文本为准。
- **B0 给工程师会话发消息**：`hua/scripts/notify-engineer.sh status` 查看四个会话是否空闲；`hua/scripts/notify-engineer.sh <E1…E4|all> "消息"` 发送。脚本按窗格目录找会话：空闲的会话直接发送；正在工作的会话按 Tab 排队（Codex 的 queued follow-up），当前回合结束后才处理，不打断（产品负责人 12-14 允许）。keepalive 的通用督促只发给空闲会话。消息以「【B0 通知】」开头，写一行：要做什么，并指向对应的 PR 或 Issue（细节写在 PR/Issue 中，不只写在消息里）。规则变更后，用它提醒会话 `git rebase origin/main` 并重新读取 AGENTS.md。
- **自动督促（常驻）**：`mkdir -p ~/pro/hua-mina/.hua-logs && tmux new-session -d -s hua-keepalive 'hua/scripts/notify-engineer.sh keepalive 2>&1 | tee -a ~/pro/hua-mina/.hua-logs/keepalive.log'`（日志放在仓库外，不放会话临时目录）。每 5 分钟检查一次，会话连续两次都空闲时发一条通用的「继续推进」（先看最新通知 Issue、处理评论与审查请求，再做下一个任务），同一会话 15 分钟内最多一次。E1–E4 共用一个 Codex 账号额度：额度用尽的会话（`limited`）每 30 分钟最多试一次、每轮最多试一个，额度恢复后逐个唤醒。请求过快被拒（429 Too Many Requests）而停下的会话（`throttled`）每轮最多唤醒一个、同一会话 10 分钟内最多一次；四个会话都是 `throttled` 时说明是账号或代理层面的限流，改为每 15 分钟只试探一个。找到多个匹配窗格（`ambiguous`）或界面无法识别（`unknown`）时不发送；只有确认文字仍在输入框中才补按回车，不会重复提交。它不依赖 B0 会话，B0 重启后用 `tmux has-session -t hua-keepalive` 确认它还在。B0 巡检时的督促仍按第 6 步写明具体的下一步。
- **计划暂停与恢复**：关掉 B0 会话不会停掉 keepalive。暂停时，B0 删除巡检定时任务、停掉待办提醒的 Monitor，再运行 `tmux kill-session -t hua-keepalive`（工程师会话保留，做完当前回合后自己停下），并在 STATUS 记下暂停时间、开放 PR、进行中的任务。恢复时先确认额度和 429 限流已解除，用上面的命令启动 keepalive，再按 13 §1.3 重启 B0，并给空闲的工程师发下一步。
- **B0 待办提醒**：keepalive 每轮运行 `hua/scripts/b0-pending.sh`（带 b0 标签的 Issue、需要 B0 批准且 B0 尚未对最新提交表态的 PR、main 的 `hua-full-checks` 失败），把新出现的事项追加到 `~/pro/hua-mina/.hua-logs/b0-alerts.log`（PR 的判断与 review-gate 一致：最后一次 `/changes` 之后没有 B0 的 `/approve` 就提醒）。B0 会话用 Monitor 监视这个文件（`tail -n0 -F`，最长 30 分钟，每次巡检重新挂上），收到提醒立即答复，工程师等 B0 的时间不超过约 5 分钟。不向 B0 的窗格模拟按键，避免和产品负责人正在输入的内容混在一起。
