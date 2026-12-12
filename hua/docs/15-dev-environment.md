# 15 · 开发环境与协同方式

> 适用于当前的开发机：一台共用的 Linux 服务器，工作区 `~/pro/hua-mina/`，其中 `hua/` 由 B0 使用，`E1/hua` … `E4/hua` 分别是四位工程师的克隆。
> 本文回答三个问题：开发需要哪些条件；多人共用一台机器时如何互不干扰；B0 如何与四位工程师协同。

---

## 1. 开发条件

### 1.1 现在（M0–M3）就需要

桌面端是本地优先的：**M0–M3 不需要 PostgreSQL、Redis 或任何云端资源**，本地数据全部在 SQLite 与本地文件中。

| 条件 | 现状 | 谁来做 |
|---|---|---|
| Node `^24.22.3` | 机器上是 v24.13.0，**不满足**（F1） | E1 升级（全机共用一份） |
| pnpm 11.28.5 | ✅ 已有 | — |
| ffmpeg / ffprobe | ✅ 已有（`/usr/bin`） | — |
| 无显示器环境下运行 Electron | ✅ 有 `xvfb-run`；端到端测试与截图用 Playwright + xvfb | E1 在 F1 中验证 |
| 模型 | **开发阶段一律用 mock**，不需要 key（§1.3） | — |
| GitHub CLI `gh`（创建 PR、评论 `/approve`、查看检查结果） | ✅ 已安装在 `~/.local/bin/gh` 并登录 `HUAHUAI23`（复用 git 的凭据，权限 repo、workflow） | — |
| GitHub Actions | ✅ 已启用。macOS、Windows 验证用 GitHub 托管的 runner（`macos-latest`、`windows-latest`），见 §1.4 | — |
| 能看界面的电脑（macOS 或 Windows） | 服务器没有显示器；交互与视觉验收需要一台桌面电脑，或者给服务器配 VNC | 产品负责人 |

### 1.4 macOS 与 Windows 的验证（F1 起）

- 没有专用的 macOS、Windows 测试机；安装包的构建与冒烟测试用 **GitHub 托管的 runner**（`macos-latest`、`windows-latest`）。
- 私有仓库的 Actions 分钟数有限，且 macOS 分钟按 10 倍、Windows 按 2 倍计费，因此：**每个 PR 只跑 Linux**（类型检查、lint、单元测试、xvfb 下的 Electron 冒烟测试）；macOS、Windows 的打包与冒烟测试只在**手动触发（workflow_dispatch）与每晚定时**运行，以及改动 `apps/desktop`、打包配置的 PR 上运行。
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

### 4.2 一次 B0 会话做什么

B0 在自己的克隆 `~/pro/hua-mina/hua` 中工作，从不修改工程师的克隆：

1. `git fetch origin`，查看所有进行中的分支与 PR；
2. 逐个审查：`git diff origin/main...origin/<分支>`，对照模块规格与 DoD；必要时在本地检出运行聚焦测试；
3. 在 PR 上留下 `/approve` 或具体的修改意见；涉及接口与契约的 PR 必须由 B0 批准；
4. 合并通过检查的 PR（squash）；
5. 在自己的克隆里拉取最新 `main`，跑集成构建与已有的端到端演示；发现的问题开 Issue 并指派；
6. 处理带 `b0` 标签的 Issue（问题、阻塞、接口变更请求）；
7. 更新 `STATUS.md`，为每个人确认下一个任务。

### 4.3 避免互相冲突

- **每个模块只有一个负责人**；改别人的模块要先在 Issue 中说明，由负责人审查。
- **共享文件归 E1 维护**：`pnpm-workspace.yaml`、`tsconfig.base.json`、`tsdown.config.ts`、`.oxlintrc.json`、bundle 与 profile 配置。其他人需要修改时提 Issue，或者在 PR 中只改自己那一行并请 E1 审查。
- **接口先行**：跨块调用先合入 Service Definition + fake，消费方基于 fake 开发，不等实现。
- 分支最长 3 天；每天开工前 `git fetch && git rebase origin/main`。

### 4.4 如果工程师是本机上的 AI 编程会话

如果 E1–E4 由运行在本机各自目录中的 AI 编程会话担任，规则不变（GitHub 仍是事实来源），另外：

- 每个会话启动时先读 `hua/docs/STATUS.md`、自己的入职提示词（[14](14-onboarding-prompts.md)）和分配给自己的 Issue；
- B0 可以通过本机的会话间消息通知对方（例如「PR #12 需要修改」「接口 PR 已合并，可以开始实现」），但**结论仍然写在 PR 与 Issue 中**；
- 每个会话只在自己的克隆里写文件，不进入其他人的目录。
