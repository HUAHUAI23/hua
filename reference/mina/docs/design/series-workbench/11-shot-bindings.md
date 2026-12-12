# 11 · 镜头绑定（shot bindings）

> 取代 04/09 篇里「节点上的 `shotRef`」作为镜头 ↔ 视频节点关联的做法。

## 问题

「第 N 镜的视频是哪个节点」是镜头与节点之间的**一对一**关系，过去却作为属性
`config.shotRef` 存在节点上。节点可以有任意多个，每个都能声称自己是第 N 镜，
于是服务端编译写入与浏览器「创建视频节点」并发时，Yjs 按不同 key 合并出两个
绑定节点（E1 第 2 镜事故）。此后分镜对照、同步、编译都只能「发现并拒绝」，
无法防止，也没有修复入口。

## 模型

把关系放回「一」的一侧，并把两种语义拆开：

| 概念 | 存储 | 基数 | 用途 |
|---|---|---|---|
| **绑定**：本镜的视频是哪个节点 | Yjs 顶层 Map `shotBindings`，key `documentId:shotId`，值 `{ video, group? }` | 一镜一值 | 分镜对照、同步、编译、修订 |
| **来源** `origin`：节点为哪一镜创建 | 视频节点 / 流程组 `config.origin = { kind: 'shot', documentId, shotId }`，创建时写入，之后不改 | 多对一 | 候选节点列表、判断「镜头分组」 |

- 顶层 Map 不会因并发创建而丢内容；同一 key 并发写入时 Yjs 收敛到一个值，
  输掉的节点完整保留，以**候选节点**出现在镜头行上，可一键「改用此节点」。
- 节点 id 每次创建都是新的（`shot_video_<doc>_<shot>_<随机>`）：并发创建得到
  两个节点，而不是一个被覆盖的节点。

## 三条规则

1. **悬空即未绑定**：绑定指向的节点不存在时，读取方视为「尚无节点」；导出快照
   时过滤（`resolveShotBindings`）。
2. **绑定不在撤销范围**：`UndoManager` 只跟踪 `nodes/nodeFrames/nodeOrder/edges/
   edgeOrder`。撤销创建 → 绑定悬空 → 显示未规划；重做 → 自动恢复绑定。删除节点后
   若别处已重新绑定，再撤销删除只恢复节点，不恢复绑定。
3. **只在镜头删除或显式改绑时删除 key**：删除节点、快照压缩都不清理绑定。

## 写入

- 所有写入只写变化的 key（`diffShotBindings` / `writeShotBindings`）；普通节点
  编辑从不碰绑定，撤销无关编辑也不会恢复旧绑定。
- 前端：`ensureShotVideoNode`（已绑定则返回现有节点）、`bindShotVideoNode`（改绑）、
  `insertPlanSubgraph` 的 `shotBindings`（镜头计划落到已绑定节点上，否则新建并绑定）。
- 服务端：`synchronizeStoryboardSnapshot` 输入/输出都带 `shotBindings`；
  `persistStoryboardCanvas` 写差异，并删除已不在文档中的镜头的 key。
- `origin` 只在创建时写入；没有 `origin` 的写入不会擦除它。

## 读取

`@mina/contracts/modules/canvas/shot-bindings`：`boundShotVideoNode`、
`shotRefOfNode`、`documentShotBindings`、`shotCandidateNodes`、`isShotFlowGroup`。
画布快照（`WorkflowYjsExportSnapshot`、前端 store、`Workflow.shotBindings`、
agent 的 `WorkflowCanvasView`）都携带绑定。

## 删除的东西

分镜对照的 `bindingConflict`、服务端同步的「多个绑定视频节点」冲突、编译链的
重复绑定检查、「解除重复绑定」文案——重复绑定在结构上已不可能。

## 旧画布升级

`bun run db:upgrade:shot-bindings`（`apps/api/src/db/upgrade-shot-bindings.ts`）把旧节点上的 `shotRef` 搬进 `shotBindings`，并补上 `origin`：

- 只增不删：`shotRef` 保留，旧版本在线时也能跑，不需要停机；新代码不读 `shotRef`。
- 已在 `shotBindings` 里的镜头（包括悬空绑定）一律不覆盖；可重复执行。
- 同一镜头有多个旧视频节点时不自动选，报告为未解决；用 `--choices=<file>`（`{workflowId: {"documentId:shotId": nodeId}}`）指定，其余节点保留为候选。
- 每个画布在快照行锁下追加一条 Yjs 增量，打开的房间按普通持久化增量合并。`--dry-run` 只出报告，`--report=<file>` 写出 JSON。
- 部署顺序：上线前跑一次，新版本上线后再跑一次，补上旧版本在两次之间新建的节点。
