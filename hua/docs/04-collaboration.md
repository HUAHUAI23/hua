# 04 · 协作方式

> 适用于负责人 + 3–5 名工程师。目标是：接口先行，减少相互阻塞；`main` 始终可以运行；决策写进文档，而不是只留在聊天记录里。

---

## 1. 角色与职责

| 角色 | 职责 | 决策权 |
|---|---|---|
| 负责人（B0） | 架构、ADR、接口评审、里程碑验收、跨模块集成、关键路径兜底；每周维护计划与风险 | 跨模块接口、Session 事件、数据库 schema 的约定、上游「慎改」级别的修改 |
| 模块负责人（每名工程师负责 1–3 个模块） | 撰写模块规格、实现、测试、README、演示 | 模块内部实现 |
| 产品负责人（你） | 决策项（[11](11-decisions.md)）、交互与体验验收、优先级；GitHub 共用账号与各类密钥的保管 | 范围与优先级 |

当前编制与分工见 [13](13-team-and-handover.md)。

每个模块**只有一名负责人**（列在 [02](02-module-breakdown.md) 中），其他人可以提交 PR，但需要模块负责人 review。

## 2. 一个模块的生命周期

```text
① 规格        负责人从模板（templates/module-spec.md）写 modules/<ID>.md：职责、接口、数据表、事件、工具、UI、测试计划
   ↓          负责人在 1 个工作日内评审；涉及跨模块接口时，相关模块负责人一起评审
② 接口 PR     只包含 Service Definition（类型、ctx 声明、错误码）+ fake 实现 + 契约测试
   ↓          合入后，消费方即可基于 fake 并行开发
③ 实现 PR     provider，按功能切成小 PR（建议 ≤ 400 行，不含测试与快照）
④ 消费者 PR   工具、Remote Controller、UI
⑤ 集成        在周四的集成演示中跑通；补充端到端测试
⑥ 完成        对照模块 DoD（05 §2）自检，负责人确认后，在看板上关闭
```

**接口先行是并行开发的关键**：E3 的画布 UI 不需要等真实的 `genTasks`，E4 的工具也不需要等真实的画布，大家都基于 fake 开发。

## 3. 分支与 PR

> 分支命名、提交信息、PR 标题、审查方式、完成事项登记的**具体规范见 [12 GitHub 协作规范](12-github-conventions.md)**，本节只列原则。

- **基于主干开发**：短期分支 `<角色ID>/<任务ID>-<简述>`，例如 `e3/CNV-2-apply-ops`，最长存活 3 天，超过就拆分。
- **合并方式**：squash merge；提交信息为 `<type>(<scope>): <概要>` + `Task`、`Engineer` trailer。
- **PR 要求**（见[模板](templates/github/pull_request_template.md)）：关联任务 ID；说明变更内容与验证方式；UI 变更附截图或录屏；修改核心层基线代码时附 ADR。
- **审核规则**：

| 改动内容 | 需要谁批准 |
|---|---|
| 模块内部实现 | 1 名 reviewer（优先模块负责人），以 `/approve <工程师ID>` 评论表示 |
| Service Definition、`@hua/contracts`、数据库迁移、Session 事件、工具 schema | 负责人 + 相关模块负责人 |
| 基线「可改」级别的文件 | 负责人 |
| 基线「慎改」级别的文件（cordis、core、session、Session 格式） | 先写 ADR，负责人批准后再开 PR |

- **review 时限**：工作日 24 小时内给出首次反馈。被阻塞超过半天，就在站会上提出来。
- **未完成的功能**通过 profile 配置开关隐藏（`hua-base` 中 `disabled: true`），不长期保留分支。

## 4. 节奏

| 时间 | 活动 | 形式 | 产出 |
|---|---|---|---|
| 每天 10:00 前 | 异步站会 | 群里各写三行：昨天、今天、阻塞 | 负责人当天处理阻塞 |
| 周一 | 周计划（30 分钟） | 会议 | 本周任务从 backlog 拉到看板；更新风险 |
| 周四 | 集成演示（45 分钟） | 每人演示合入 `main` 的成果，要求在夜间构建包上演示 | 发现集成问题；产品负责人给出反馈 |
| 里程碑末 | 验收 + 复盘 | 按演示脚本逐项验收；复盘：保持、改进、尝试 | 验收记录、改进项进入下一阶段 |

## 5. 看板

列：`Backlog → Ready（规格已通过）→ In progress → In review → Done`。

- 卡片编号与 [07 backlog](07-backlog.md) 一致。
- **每人同时进行中的任务不超过 2 个**。
- 只有满足 Ready 条件的卡片才能开始：规格已通过、依赖已就绪（或者已有 fake）、验收标准写清楚。
- 缺陷分级：P0（阻塞演示或导致数据丢失）当天处理；P1 在本周处理；P2 进入 backlog。

## 6. 文档的位置

| 内容 | 位置 | 谁维护 |
|---|---|---|
| 目标、计划、架构、规范 | `hua/docs/00–06` | 负责人 |
| 决策 | `hua/docs/adr/` | 提出人撰写，负责人批准 |
| 模块规格 | `hua/docs/modules/<ID>.md` | 模块负责人 |
| 包的使用说明 | 每个包的 `README.md`（用途、配置、扩展点、Model Experience、已知限制） | 模块负责人 |
| spike 结论 | `hua/docs/spikes/` | spike 负责人 |
| 给 AI 编程助手的规则 | `hua/AGENTS.md` | 负责人 |

规则：**聊天中得出的结论，24 小时内要写进对应的文档**；文档描述当前的状态，历史留给 git 与 ADR。

## 7. 与 AI 编程助手协作

团队成员可以使用 Claude Code 等工具。约定如下：

- `hua/AGENTS.md` 是 AI 编程助手的入口规则；harness 根目录的 `AGENTS.md` 保留，对 `packages/` 下的改动仍然适用。
- AI 生成的代码与人写的代码适用同样的 review 和 DoD，PR 作者对其负责。
- 模块规格写得足够具体（接口、表结构、错误码、测试清单），AI 才能稳定地按规格实现。这也是规格先行的另一个好处。

## 8. 新成员入职（第一天）

1. 阅读：本目录的 13、12、00、01、04、05、06，以及 harness 的 `docs/user/develop/framework/harness-model.md`、`docs/architecture.zh.md`。
2. 按 `hua/docs/dev-setup.md` 配好环境，运行 `pnpm run dev:desktop`，完成一次对话。
3. 阅读样板能力 `@hua/sample-notes` 的代码（M1 结束前保留）。
4. 按 [12 §2](12-github-conventions.md#2-身份工程师-id) 配置工程师 ID 与签名密钥。
5. 从看板领取一张标为 `good-first` 的卡片，3 个工作日内合入第一个 PR。
