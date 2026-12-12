# 36 · 镜头接续；编译后的提示词不被分镜覆盖；镜头视频不进资产区

来源：灰度会话 `agent_session_90a46471…`。

- 第 2 镜的视频节点落进了资产区。运行资产区时把这个视频一起带上了。
- 改分镜时，已编译的提示词被分镜原文覆盖，之后被误判成"手改过"。
- 用户的实拍经验：分别生成的两段首尾直接拼接，接缝处的站位、机位运动、动作与声音都会断开。

依据的核心原则：

1. 用户把经验交给 AI，AI 按事实标准自己判断。
2. 事实写成"条件 → 结果"，不举例，不写"应该／优先"，不设程序门槛。
3. 用户的话与开关优先。
4. 不截断事实。

状态：已实施于分支 `feat/shot-continuity`。

- B、C 已提交 `fac31423`。
- A（镜头接续）在其后的提交里。
- 上线前跑 `bun --filter @mina/api db:upgrade:shot-continuity`。

## 1. 镜头接续（A）

### 1.1 能力

一个分镜单元可以接续它之前的单元，两者是同一个不间断的镜头。

- 渲染时，被接续单元视频的最后一帧作为本单元参考图的**图1**（`@prev`）。资产参考图照常保留，排在其后。
- 走参考模式，不走首尾帧模式。
- 模型不支持参考图时，回退为首帧槽。

### 1.2 开关：生成设置里的「镜头接续」

| 位置 | 说明 |
|---|---|
| 存储 | `generation_profiles.shot_continuity`（canvas → project → account 逐层覆盖；`null` = 跟随）。没有任何一层设置时默认**开** |
| 工作台 | 项目、画布「生成设置」（`GenerationLayerEditor`），可选跟随／开／关 |
| Agent | 开始前的设置弹窗，以及页头设置按钮（标签显示「接续开／关」）。两处都写入画布层 |

关闭时：

- 任何链都收不到接续的格式与事实，编译器忽略接续行。
- Agent 状态里写明 `shot continuity: off`。
- 已按接续编译的镜头被判为过期（`continuity_changed`）。

### 1.3 分镜协议

头部设置在 `---` 之上：

```
#shot 2 [sh_c3d4]
duration: 8s
接续: sh_a1b2｜同一条走廊，镜头一直跟着她
---
正文
```

- 也接受 `continues:`，以及 `continue`、`continuation`、`承接` 这几个键。
- 方括号可写可不写；`｜`、`|`、`:`、`—` 都可以作分隔。
- 只能接续**更早**的单元。接续自己、接续之后的单元：带警告 `invalid_continuation`，按剪辑点处理。
- 工作台改镜头时，接续行默认保留（`replaceStoryboardShot` 的 `continues: undefined`）。传 `null` 则改为剪辑点。

### 1.4 谁收到哪些事实

全部事实在 `packages/contracts/src/modules/series/shot-continuity-facts.ts`，中英两份。

| 组 | 内容 | 收到的链 |
|---|---|---|
| 1 接缝 | 两段分别生成、首尾相接时会发生什么 | 写分镜、审核 |
| 2 接续 | 以尾帧作图1时会发生什么：不是像素锁定；无速度与方向、无声音；眨眼、模糊带入；漂移累积；首尾重复帧 | 编译（逐镜） |
| 3 剪辑点 | 机位、时空、正反打已经改变时还接续，会带入什么 | 写分镜 |
| 4 生产 | 串行、失败阻断、上一镜换版本后下游要重生成、问题向下传 | 写分镜、Agent 状态 |
| 5 单元 | 单段上限、超长时的最少段数、单元内部的切换说法 | 写分镜 |
| 6 参考片 | 「接上一镜，无剪辑点」的边界；分析时间窗不等于剪辑点 | 写分镜（有参考片时） |
| 剪辑 | 重复帧、接缝处声音是否连续 | `list_takes`（剪辑师模式） |
| 画布助手 | 图1 = 上一镜视频的最后一帧 | `node_form_revise` 的图片标签 |

哪些单元该接续，由写分镜的模型按这些事实自己决定，程序不替它选。

### 1.5 编译

- `compile-shot.ts`：有 `continuation` 时，引用顺序是 `@prev` → 关键帧 → 资产。
  - 正文没写 `@prev` 时，补一句角色说明（"@prev 是上一镜的最后一帧，本视频从这一画面开始"）。
  - 没有接续时，正文里的 `@prev` 被去掉。
  - 结果记录在 `compileInputs.continues`。
- `storyboard-to-video` 链：开关开且分镜写了接续时，逐镜传入 `continuation`，并给这一镜的上下文附上第 2 组事实和"关键帧也是开场画面"一条。
- 计划槽来源是 `shot_output {shotId, role:'last_frame'}`，由 `storyboard-canvas-sync` 在所有绑定写完后落地：
  - 落成 `node_output { resolve:'current_media', selector:{ image, last_frame, 0 } }`，指向被接续镜头当前绑定的视频节点；
  - 同时连一条 media 边。
  - 资产计划同步与网页端计划投影会跳过这种来源。

### 1.6 解析：用的是「画布上当前显示的那个版本」的尾帧

`findCurrentOutput(output, mediaView, selector)`：先按 mediaView 找到显示中的视频，再取它派生的那张尾帧。

- 派生帧的元数据 `sourceLastFrameVideoResourceId` 或 `sourceVideoResourceId` 必须指向这个视频。
- 输出里只有一个视频时，未标来源的尾帧也算它的。有多个视频时，不猜。

用在三处：

- 运行解析（`workflow-media-resolver`）；
- 单节点运行的预检（`preflightIsolatedNode`）；
- 画布助手的上下文（`node-form-context-resolver`）。

### 1.7 生成顺序

`generate_shot_videos` 用 `continuationWaves` 把选中的镜头分成三类：

- 可以开始：不接续，或接续的镜头已经有视频；
- 等待：接续的镜头也在本次任务里，或正在生成；
- 阻断：接续的镜头失败或没有视频。

只先启动可以开始的那一波。作业完成时（`complete`）重新读状态：

- 按幂等前缀确认哪些已经启动；
- 启动下一波，用 `continueWith` 把作业延长到新的运行。
- 最后的摘要点名被阻断的镜头和原因。

### 1.8 过期与版本

- `shotCompileStaleness` 收到 `continuity`。期望值（开关开时为分镜里的接续）与 `compileInputs.continues` 不一致时，判过期，原因 `continuity_changed`。不知道开关状态的调用方不判这一项。
- 工作区事实里，镜头带 `continues`。上一镜的显示版本与本镜渲染时读到的任务不同时，标 `continuedFromEarlierVersion`。
- 页面上：
  - 工作台镜头表显示「接 NN」，悬停看依据；
  - Agent 镜头面板显示「接第 N 镜」，以及"接的是那一镜的旧版本"；
  - 两处都有过期原因文案。

### 1.9 审核

- `production.review`：被审核的镜头接续了别的镜头时，附上接缝事实（`seamReviewText`）。
- 并说明它接续哪一镜，以及那一镜的画面在不在本次查看里。

## 2. 编译后的提示词不被分镜覆盖（C，`fac31423`）

- `storyboard-canvas-sync`：节点已有 `planItemRef.compileInputs` 时，分镜文字的改动不再覆盖它的提示词。镜头因此被判为"分镜已改、待重新编译"，不再被误判成"手改过"。
- `compile_shots` 的摘要在保留了手改时写明 "N shots in scope; none compiled. Kept…"。

## 3. 镜头视频不进资产区（B，`fac31423`）

- 新增 `shot-parent-invariant`：`config.origin.kind==='shot'` 的视频与镜头组，父级永远不是资产区。
- 三处写画布的地方都执行这条修复：服务端写画布、Yjs 房间、资产计划同步。
- 运行资产区时只跑图片节点（`flowGroupExecutableNodeIds` 排除视频；Agent 的 `runAssetImages` 只传本区节点）。
- 网页拖放时，镜头视频不能挂进资产区。

## 4. 上线

1. 部署前：`bun --filter @mina/api db:upgrade:shot-continuity`（`ALTER TABLE generation_profiles ADD COLUMN IF NOT EXISTS shot_continuity boolean`，可重复执行）。
2. 行尘包等提示词包不需要同步：接续事实由程序按开关注入，不写进包里。
3. 旧数据：没有任何一层设置时默认开。已有分镜里没有接续行，行为不变，直到重新写分镜。

## 5. 真实测试要看的

- 尾帧保真：开场与上一镜结尾的构图、站位、光线是否一致。
- 身份漂移：资产参考图与尾帧相互拉扯时，接缝前后脸是否变化；连续接续多段时是否累积。
- 接缝声音：两段的环境声与台词在接缝处是否断开。
- 剪辑：首尾重复帧在剪辑师模式里是否被处理；简单模式直接拼接时有一次停顿（已作为事实写给模型）。
- 关闭开关：已按接续编译的镜头显示"接续已改"，重新编译后图1不再是尾帧。
- 上一镜换版本：下游镜头显示"接的是那一镜的旧版本"。
