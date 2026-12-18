# PLY-0 分集推进与依据失效表驱动样本

本目录交付 [Issue #353](https://github.com/HUAHUAI23/hua/issues/353)（PLY-0）的纯数据样本、引用完整性校验器与单元测试，供后续 `PLY-2b`（推进引擎）与 `PLY-2c`（检查点与依据追溯）直接读取和复用，不依赖尚未落地的 `@hua/playbooks` 运行时包。

## 文件清单

| 文件 | 作用 |
|---|---|
| `progression.fixtures.json` | 独立可读的 JSON 样本：方法校验、首末批推进、同集等待、承接 0/5、缺口阻断与显式重写 |
| `staleness.fixtures.json` | 独立可读的 JSON 样本：PLY §3.2 三集改稿示例、无关集不失效、跨阶段传播、承接 5 窗口与邻集隔离、未确认草稿/缺失/循环/菱形去重 |
| `schema.ts` | 样本 TypeScript 类型定义 |
| `validate.ts` | 样本结构与内部引用完整性校验器（阶段/步骤/集号/文档/检查点/父指针/版本路径） |
| `fixtures.spec.ts` | Vitest 校验套件，验证独立加载、引用完整、必测场景覆盖及负例拒绝 |

## mina 移植对照

| mina 参考文件 | 移植与适配内容 | 未照搬项 |
|---|---|---|
| `reference/mina/apps/api/src/modules/screenwriting/engine/stage-machine.test.ts` | 分批末批不足截断、拒绝/失败候选不推进、阶段完成判定、重写保留已采纳版本 | mina 的单集游标与 `needs_rebase` 写态、服务端运行状态存储；改按 `PLY.md` §3.1 的 `batchSize`（1–20）、`resumeStep`、`follows` 同集就绪与读时推导过期表达 |
| `reference/mina/apps/api/src/modules/screenwriting/revision-basis.test.ts` | 跨阶段间接依据继承、`continuity: 0` 与连续窗口边界、同批邻集不误入依据、无关集不失效 | mina 的内容哈希忽略变版逻辑与服务端文档仓储；改按 `PLY.md` §3.2 的 DOC 版本号比较、历史检查点只读保留、循环与缺失文档阻断交接 |

## 验收覆盖对照（PLY.md §3.1、§3.2、§10）

- **三集改稿示例**：`staleness.fixtures.json` → `three-episode-outline-amend-and-ep2-redo`（两阶段：第 2 集大纲 `v1 → v2` 使第 2、3 集过期而第 1 集可交接；重做第 2 集采纳 `v4` 后第 2 集恢复有效，第 3 集仍需基于 `doc-script-2` `v3 → v4` 重做，且旧检查点 `cp-s2-3` 依据保持不变）。
- **首批准备与末批不足**：`progression.fixtures.json` → `first-batch-series-prep-and-episodic`、`tail-batch-truncated`。
- **同集等待**：`progression.fixtures.json` → `same-episode-follows-wait-and-ready`。
- **承接 0 和 5**：`progression.fixtures.json` → `continuity-zero-no-predecessor-required`、`continuity-five-window-and-gap-block`；`staleness.fixtures.json` → `unrelated-episode-isolation-and-continuity-zero`、`continuity-five-boundary-and-batch-neighbour-exclusion`。
- **无关集不失效**：`staleness.fixtures.json` → `three-episode-outline-amend-and-ep2-redo`（第 1 集）、`unrelated-episode-isolation-and-continuity-zero`（第 1、3 集）、`continuity-five-boundary-and-batch-neighbour-exclusion`（第 6 集）。
- **方法发布校验与安全边界**：`progression.fixtures.json` → `methodValidationCases`（改名重排、删掉被引用阶段、前向依赖、超限承接）；`staleness.fixtures.json` → `unconfirmed-draft-missing-doc-cycle-and-diamond-dedup`。

## 聚焦验证命令

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm vitest run hua/packages/content/playbooks/tests/fixtures/fixtures.spec.ts
```
