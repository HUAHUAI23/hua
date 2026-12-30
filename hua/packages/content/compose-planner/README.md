# @hua/compose-planner

[成片合成规格](../../../docs/modules/CMP.md)中 B7 的成片规划服务。工作台和合成工具通过 `ctx.composePlanner.plan` 按分镜顺序从 `flows.effectiveOutput` 解析已选视频版本，核对接续接缝，输出固定媒体 ID 且通过 `EditListSchema` 校验的 EDL v1 快照。

## 选版、缺镜与歧义规则

- **选版优先**：通过 `flows.effectiveOutput(canvasId, nodeId)` 取每个镜头的有效输出。节点存在显式选版时只取选定版本，未选版时跟随最新成功版本的唯一视频；最新成功版本含多个视频且未选版时以 `HUA_COMPOSE_PLANNER_AMBIGUOUS` 停下，返回候选项列表。
- **缺镜定位**：缺少画布节点、节点尚未产出视频、媒体不可读或指定了不存在的 `shotId` 时，以 `HUA_COMPOSE_PLANNER_MISSING_SHOTS` 或 `HUA_COMPOSE_PLANNER_MEDIA_UNAVAILABLE` 失败，保留从 0 开始的清单位置 `itemIndex`、分镜序号与镜号，禁止自动生成、替换或跳过素材。
- **歧义停下**：作用域下存在多份分镜或多张画布且未指定 ID、单镜匹配到多个视频节点、分镜接续声明与画布接续边指向不同节点、或存在无法解析的接续写法时，一律以 `HUA_COMPOSE_PLANNER_AMBIGUOUS` 拒绝猜测。
- **接缝对齐**：沿用 mina 设计稿 37 §8（`computeJunctionTrims`）。相邻且确认以前驱当前版本尾帧开场的接续镜头，前驱剪至接缝帧（偏移为 0 时保留完整时长），接续镜头从第二帧 `max(1, floor(1000 / fps))` 开始；不相邻、前驱已换版或未确认时按原样拼接并在 `plan.seams` 中标明状态，显式传入 `requireConfirmedSeams: true` 时拒绝继续。
- **清单隔离**：返回的 `ComposePlan.edl` 是独立深拷贝快照，只记录固定媒体 ID 和参数。上游随后通过 `flows.selectOutput` 换版或修改分镜文档不会改动已生成或已提交给 `ctx.compose` 的清单。

## 移植说明

- `src/timeline.ts` 的帧对齐裁剪、拆分与时间线映射纯逻辑移植自 `reference/mina/apps/web/src/features/agent-capabilities/production/editing/timeline.ts` 与 `reference/mina/packages/contracts/src/modules/production/edit-protocol.ts`，测试对应 `timeline.test.ts`，并按 hua EDL v1 的向后叠化语义适配。
- `src/seams.ts` 的 `computeJunctionTrims` 移植自 `reference/mina/apps/api/src/modules/agent-capabilities/video-studio/tools/generation.ts` 与 `junction-trims.test.ts`。
- 未移植 mina 的客户端状态 store、HTTP 路由、服务端仓储或多租户逻辑。

`planCut` 供桌面和助手共用。项目默认按分镜规划，指定直接选片或在独立画布上未指定镜号和接缝要求时，先按接续边拓扑顺序、无接续或分叉时按画布坐标从左到右、从上到下及节点 ID 稳定排列节点，列出上传视频与生视频节点的有效输出，并为同名镜头追加递增序号。每个 EDL 片段携带选中的节点 ID 和编号后的标题，同一原件的多个节点可分别选用。跳过不可读、未就绪和无时长的视频。
