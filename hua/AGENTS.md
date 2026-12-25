# hua 项目规则入口（给人和 AI 编程助手）

hua 是 PC 桌面端 AI 创作工具：以 DeepSeek Harness 0.2.3-alpha.4 为底座硬分叉（不同步官方仓库），融合 mina 的画布、资产、文档、剧本与视频生成链路。画布与创作链路既有面向人的界面，也作为工具暴露给 Agent，人和 Agent 调用同一套服务。

## 每次开始工作前

1. 读 `hua/docs/STATUS.md`：当前里程碑、进行中的任务、风险。
2. 确认你的角色（B0 / E1–E4）和分配给你的 Issue；只在自己的克隆中工作（`~/pro/hua-mina/<角色>/hua`），不进入其他人的目录。
3. 加载隔离环境：`source hua/scripts/engineer-env.sh <角色>`（数据目录、Electron 用户数据、端口段、Node 版本、mock 模型）。
   **AI 编程会话（Codex、Claude Code 等）每条命令都在新的 shell 中执行，`source` 不会保留**：凡是构建、测试、启动应用、运行 dsh 的命令，都要在同一条命令里以 `source hua/scripts/engineer-env.sh <角色> >/dev/null &&` 开头，否则会写进共用的 `~/.dsh`、抢占别人的端口。
4. `git fetch origin && git rebase origin/main`。

## 文档（按需阅读，入口是 hua/docs/README.md）

| 想知道 | 读 |
|---|---|
| 分工、B0 怎么工作、知识放在哪里 | `hua/docs/13-team-and-handover.md` |
| 提交、分支、PR、审查规范（CI 会检查） | `hua/docs/12-github-conventions.md` |
| 开发环境、隔离规则、协同流程 | `hua/docs/15-dev-environment.md` |
| 架构、目录、分层与依赖规则 | `hua/docs/01-architecture.md` |
| 数据存在哪里 | `hua/docs/09-data-placement.md` |
| 我负责的工程块 | `hua/docs/engineering/B*.md` |
| 完成标准、代码规范 | `hua/docs/05-definition-of-done.md`、`hua/docs/06-engineering-standards.md` |
| 任务清单 | `hua/docs/07-backlog.md` |
| 已定与待定的决策 | `hua/docs/11-decisions.md`、`hua/docs/adr/`、`hua/docs/DECISIONS.md` |

## 规则优先级

1. **流程规则以 hua 为准**：提交信息、分支、PR、审查、Issue 遵守 `hua/docs/12-github-conventions.md`。根目录 `AGENTS.md` 中 harness 自己的流程规则**不适用**：`dsh-pr-description` 的 PR 描述格式、`kind/*` 与 `area/*` 标签、升级指南（upgrade guide）、Agent Notes、双语文档与文档字数预算、`gh stack` 等。
2. **代码规则**：`hua/**` 中的代码遵守 `hua/docs/06-engineering-standards.md`；修改 `packages/`、`apps/`、`vendor/` 中的 harness 基线代码时，继续遵守根目录 `AGENTS.md` 中的编码规范（插件与服务模型、`ctx.effect`、waterfall 必须调用 `next()`、模型可见即已记录、类型安全等）。
3. **核心层**（`vendor/cordis`、`packages/core/*`、`packages/session/*`、Session 格式）的修改需要先写 ADR 并由 B0 批准（`hua/docs/01-architecture.md` §7）。
4. 文档用中文写，放在 `hua/docs/`；不需要英文版。

## 必须遵守

- **一切都是 Agent 的能力**：新功能先做成唯一助手可用的能力，再做人需要的界面；人在界面上能做的操作，同一任务内要有对应的 Agent 工具。例外只有登录、付款、填写密钥、批准花费和系统授权（[00 §2](docs/00-master-plan.md)）。
- **沟通只走 PR 与 Issue**：PR 准备好就转为 Ready for review，并在评论中请审查人审查；继续工作前查看 PR 评论与请你审查的 PR；方向性问题、需要拍板的事与阻塞加 `b0` 标签，B0 每 30 分钟巡检一次（详见 `hua/docs/15-dev-environment.md` §4.4）。
- **由审查人合并 PR**：每个 PR 由一名非作者工程师审查（PR 正文的 `Reviewed-by:`，默认 E1↔E2、E3↔E4 互审）；检查全部通过后由审查人 squash 合并。作者不合并自己的 PR，不推送 `main`。修改 ADR、共享契约、核心层、`.github` 等方向性路径时还需要 B0 的 `/approve`（见 12）。开发阶段审查只做一轮：只有正确性缺陷、与契约或方向不符、安全问题才 `/changes`，其余写成建议并直接 `/approve`；批准后的追加推送不需要重新批准。
- 每个提交末尾有 `Task:` 与 `Engineer:` 两行，用你自己的 SSH 密钥签名；git `user.name` 是你的工程师 ID（如 `E2-zhangsan`）。
- **合并自动执行**：审查人的 `/approve` 就是合并决定。批准晚于最新提交、检查全部通过的 PR，由 `hua/scripts/auto-merge.sh`（keepalive 每 5 分钟运行一次）自动 squash 合并；批准之后又有推送的，由审查人看过新增提交后手动合并。
- **提交 trailer 自动补齐**：`Task:`、`Engineer:` 由提交钩子按分支名（`<角色>/<任务ID>-<简述>`）和 git `user.name` 自动添加，不要手写错。新钩子需要在自己的克隆中执行一次 `pnpm exec lefthook install`。
- **随时看待办**：每次提交后会自动打印「待你审查、待你合并、被退回、检查失败」的 PR；长任务中每完成一个子步骤也运行一次 `hua/scripts/inbox.sh`，有待办先处理（审查优先于自己的任务）。
- **自己产生的垃圾自己清理**：审查或试验用的 worktree 建在自己目录下（如 `E2/review-38`），PR 合并或关闭后用 `git worktree remove` 删除；删掉已合并的本地分支；停掉自己启动的后台进程；不在 `~/pro/hua-mina/` 根目录或 `/tmp` 留东西（见 `hua/docs/15-dev-environment.md` §2.1）。
- `reference/` 是只读参考代码（mina 源码、harness 原版），不要修改；移植时复制到 `hua/` 下改写，并在提交中注明 `Refs: reference/<路径>`。
- **优先移植 mina 已有实现**：任务涉及 mina 已有能力（画布、流程、资产、文档、生成、任务、链与提示词、剧本工作台、成片合成）时，先在 `reference/mina` 找对应实现。移植与框架无关的纯逻辑和测试（如 `workflow-canvas/domain`、`render` 的策略与计算，流程图校验与执行顺序）以及交互细节。整体结构（数据权威、服务接口、撤销、事件、插件）以 hua 规格为准，不照搬 mina 的 zustand store、服务端 Y.Doc、HTTP 路由与仓储、云端多租户。PR 注明移植了哪些文件。
- 不把密钥、连接串写进仓库、聊天、Issue 或 PR；只从环境变量读取（`~/.config/hua/<角色>.env`）。
- 产品中不出现 DeepSeek 品牌；关于页保留 harness 的 MIT 许可声明。
- 有问题找 B0：开 Issue 并加 `b0` 标签（模板 `.github/ISSUE_TEMPLATE/b0.md`）。
- 结论写进仓库（模块规格、`DECISIONS.md`、Issue、PR），不只留在对话里。
