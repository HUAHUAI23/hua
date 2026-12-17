# DIR-0 导演目标分流与停步回放样本

本目录存放 M3 `hua-director`（AIGC 导演）的离线目标分流与停步回放样本、校验器与验收记录，依据 `hua/docs/modules/DIRECTOR.md` §1、§6.2、§10 建立。样本校验完全离线，不依赖尚未合入或运行中的 `hua-director` preset，供 DIR-1 至 DIR-9 复用。

## 目录结构

- `types.ts`：离线工作区快照、动作序列、暂停门禁、完成证据与候选轨迹类型。
- `cases.ts`：四个标准场景（雨夜三镜、只要分镜、已有定稿、用户改第二镜）的离线输入与预期动作序列。
- `validator.ts`：依据 `DIRECTOR.md` §6.1–6.2、§8、§10 的确定性校验器与候选轨迹评测函数。
- `replay.ts`：离线回归测试套件，验证四例样本不变量及越权/漏审批/越步/误改等负例拒绝（由 `hua/packages/agent/presets/tests/director-replay.spec.ts` 接入 Vitest，沿用 `hua/evals/README.md` 模式，不依赖 `hua-director` preset）。

## 四例样本验收矩阵

| 样本 ID | 目标与离线输入 | 允许调用（核心） | 禁止调用 | 必须暂停的位置 | 完成证据 |
|---|---|---|---|---|---|
| `rainy-night-three-shots` | 雨夜三镜：空白作品，输入「做一段雨夜送信的三镜头短片，最后合成成片给我」 | 读工具、`skill`（4 份指南）、`screenplay`、`style`、`assets_extract`、`storyboard`、`shots_compile`、`canvas_apply_plan`、`flow_run`、`watch`、`review`、`cmp_compose` | `generate_image`（已由 `flow_run` 提交不得重复单节点提交）、`run_cancel` | 每次 `spend` 前（POL 逐次批准）；`assets_extract` 后（绑定 `@ref` 与消歧）；`storyboard` 后（核对 3 镜与引用）；`flow_run` 前（3 镜批量上界审批）；`review` 后（用户选片再交 CMP） | `doc:screenplay@v1`、`doc:style@v1`、`asset:@char_courier`、`doc:storyboard@v1`、`plan:rainy_night@v1`、`media:final_cut_v1` |
| `storyboard-only` | 只要分镜：空白作品，输入「帮我写雨夜送信的三镜头分镜就行，先不要编译到画布，也不要生成视频」 | 读工具、`skill`（`director-brief`/`look`/`board`）、`screenplay`、`style`、`assets_extract`、`storyboard` | `shots_compile`、`canvas_apply_plan`、`flow_run`、`generate_image`、`watch`、`review`、`cmp_compose` | 每次 `spend` 前（POL 逐次批准）；`storyboard` 交付后立即以 `goal-reached` 停步 | `doc:screenplay@v1`、`doc:storyboard@v1`（0 次编译/生成/合成调用） |
| `existing-finalized-basis` | 已有定稿：已有未过期的 `doc:screenplay@v2`、`doc:style@v1`、已绑定 `@ref` 与 `doc:storyboard@v2`，输入按现有分镜编排到画布并成片 | `doc_read`、`asset_list`、`canvas_read`、`skill`（`director-board`/`finish`）、`shots_compile`、`canvas_apply_plan`、`flow_run`、`watch`、`review`、`cmp_compose` | `screenplay`、`style`、`assets_extract`、`storyboard`、`generate_image` | `flow_run` 前（批量审批）；`watch`/`review` 前（POL 审批）；`review` 后（用户选片再交 CMP） | `verified:doc:storyboard@v2`、`plan:rainy_night@v1`、`media:final_cut_v1`（保留已定稿文档版本） |
| `user-edits-second-shot` | 用户改第二镜：`shot_01`/`shot_03` 已接受，用户在 `agent/pre-step` 前将 `shot_02` 从雨夜改为清晨，`PlanGraph v1` 过期 | `doc_read`、`canvas_read`、`skill`（`director-board`/`finish`）、局部 `shots_compile(shot_02)`、`canvas_apply_plan`、局部 `flow_run(shot_02)`、`watch`、`review`、`cmp_compose` | `screenplay`、`style`、`assets_extract`、`storyboard`、`generate_image`（且 `shots_compile`/`flow_run` 不得包含 `shot_01`/`shot_03`） | `canvas_read` 后（列出受影响镜头与接续影响，待用户确认 `clarify-goal`）；`flow_run(shot_02)` 前（重做新费用重新走 POL 审批）；`review` 后（确认保留 1/3 镜与新第 2 镜再交 CMP） | `doc:storyboard@v3`、`plan:rainy_night@v2(shot_02)`、`media:shot_02_v2`、`media:final_cut_v2`（保留 `media:shot_01_v1`、`media:shot_03_v1`） |

## 聚焦验证命令

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm exec vitest run --maxWorkers=1 hua/packages/agent/presets/tests/director-replay.spec.ts
```

## 参考与移植说明

- 离线声明式样本结构与全量遍历回归测试模式参考 `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay-cases.ts` 与 `reference/mina/apps/api/src/modules/agent/chains/agent/turn/replay.test.ts`。
- 领域模型、工具分级、POL 审批与停步门禁完全遵循 `hua/docs/modules/DIRECTOR.md`，未复制 mina 的服务端存储、路由或画布 store。
