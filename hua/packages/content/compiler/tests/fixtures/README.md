# `@hua/compiler` 引用与槽位回归样本（CHN-4f）

本目录仅存放编译器确定性编译阶段的**数据夹具、逐镜预期与独立读取校验测试**，供后续 `CHN-4a`、`CHN-4b`、`CHN-4c` 实现复用，不引入任何运行时依赖或服务端逻辑。

## 目录结构

| 文件 | 用途 |
|---|---|
| `types.ts` | 回归样本的纯 TypeScript 数据结构定义，对齐 `CHN.md §3.2`、AST-1b 资产引用与 GEN-ARKa 模型能力 |
| `references.fixtures.json` | 同名角色、变体优先级、上传授权清单、声音绑定、首帧与接续（含重镜号/缺前驱/接续环校验）样本 |
| `slots-and-capabilities.fixtures.json` | 双语（`zh-Hans` / `en`）槽位顺序与去重、超限阻塞、时长回退与源分镜时长优先、模式回退样本 |
| `loader.ts` | 无外部依赖的独立读取与交叉不变量校验器 |
| `fixtures.spec.ts` | Vitest 独立验收测试，验证全部 JSON 样本可读、结构合法、双语令牌与能力边界自洽 |

## 样本覆盖与 mina 对照

对照源文件：
- `reference/mina/apps/api/src/modules/agent/compiler/compiler.test.ts`
- `reference/mina/apps/api/src/modules/agent/compiler/shot-fidelity.test.ts`

关键场景映射与 hua 规格差异：

1. **同名角色**（`same-name-characters-distinct-refs`）：两个同名角色「林岚」拥有独立 `refKey`（`@char_linlan`、`@char_linlan-2`），纯姓名与对白标签不隐式绑定媒体（对照 `compiler.test.ts#L989-L1001`）。
2. **变体选图优先级**（`variant-priority-resolution`）：覆盖显式图片键 > 显式变体键 > 分集绑定 > 默认变体，包含 `state_substituted` 告警（对照 `compiler.test.ts#L403-L558`、`shot-fidelity.test.ts#L43-L63`）与未知变体阻塞。
3. **上传引用**（`uploads-authorized-and-unauthorized`）：授权清单内的图片与参考视频分别进入 `referenceImages` / `referenceVideos`；未授权或不在清单内的 `@upload_*` 写入 `blockedRefs`（对照 `compiler.test.ts#L869-L900` 与 `CHN.md §3.2`）。
4. **声音引用**（`voice-binding-and-missing-voice`）：显式 `@voice_*` 绑定 `referenceAudios`，无声音资产角色不自动注入音频槽（对照 `compiler.test.ts#L748-L782`、`#L965-L987`）。
5. **接续与首帧**（`continuation-keyframe-and-graph-validation`）：`@keyframe` 生成首帧节点与边；`@prev` 固定占用 `firstFrame` 并按该模式选择时长，无法保留的附加素材阻塞插入；无接续时忽略孤立 `@prev`；图级拒绝重复镜号、缺失前驱与接续环（对照 `compiler.test.ts#L1315-L1375`、`#L1690-L1724` 与 `CHN.md §3.2`）。
6. **双语槽位顺序与去重**（`bilingual-slot-order-zh-hans`、`bilingual-slot-order-en`）：按首次出现顺序分配 `图1`/`image1`、`音频1`/`audio1`、`视频1`/`video1`；同图多引用去重合并并记录 `duplicate_reference_merged`；无图资产不挤占后续编号（对照 `compiler.test.ts#L748-L802`、`#L1093-L1103`、`#L1463-L1473`）。
7. **超限阻塞**（`slot-overflow-blocking`）：依据 `CHN.md §3.2`「无法容纳的必要素材写入 `blockedRefs` 或 `issues`，禁止静默截断」，相对 mina 的 `reference_cap_truncated` 调整为超限阻塞整图插入（以 Seedance 2.0 的 9 图 / 3 音上限为基准）。
8. **时长回退与源分镜优先**（`duration-fallback-and-precedence`）：Seedance 2.0（4–15s）超上限与低下限写入 `duration_clamped` 前后值，`default` 回退模型默认时长，源分镜确认时长优先于草稿时长（对照 `compiler.test.ts#L381-L401`、`#L1517-L1555`、`shot-fidelity.test.ts#L65-L75`、`#L100-L112`）。
9. **模式回退与不支持能力阻塞**（`mode-fallback-and-unsupported-seedance-15-pro`）：Seedance 1.5 Pro（仅支持首尾帧、4–12s）单图回退 `first_frame` 并钳制时长；多图与参考视频写入 `blockedRefs` 阻塞插入（对照 `compiler.test.ts#L1475-L1515`）。

## 聚焦验证命令

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm exec vitest run hua/packages/content/compiler/tests/fixtures/fixtures.spec.ts
```
