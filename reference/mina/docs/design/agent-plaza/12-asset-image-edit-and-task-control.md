# 12 — 资产改图、参考片段进视频任务、任务的停止与用量

> 状态：已实施（2026-11-23，分支 `feat/agent-reference-video`，未提交）。真实服务商端到端验证由用户完成。
> 四条工作线：A 资产改图（图改图 / 图生图）；B 参考片段进入视频任务；C 停止、可见性与用量；D 上一轮遗留。

## 1. 诊断（灰度库只读查询）

| 会话 | 现象 | 原因 |
|---|---|---|
| `agent_session_af7e…` | 用户给了图、要求在图上改，计划 `agent_plan_edc9e98a…` 里没有任何输入图；生成 5 张只挂上 1 张，再生成 4 张挂上 0 张；最后以 `wake_queue_rejected`（`AI_CREDENTIAL_MISSING`）失败，界面只显示「失败」 | ① 写作工具调用链时消息只有文字，附件到不了链；② 没有「依据这张图改」的操作，`use_attached_image` 只能把图原样设为参考图；③ 资产出图只接受一张输入图；④ 用户手选过主图后，`manual_selection` 锁让后来的结果一律不挂，生成出来的图滞留在画布上，Agent 还被告知「再生成一次」；⑤ 写提示词的模型看不到底图 |
| `agent_session_edcb…` | 4 张上传图都绑定了，但新增资产都是纯文生图；Agent 仍在指定镜头数 | 同 ①②；镜头数问题是灰度仍在跑旧代码（第 11 篇已修） |
| 同上两例 | 任务卡住时没有地方能停；不知道模型调用了多少次 | 停止只在回复生成中出现在输入框；「暂停」藏在页头「…」里；调用上限 500 次/24 小时，界面不显示 |

## 2. A — 资产改图

### 2.1 运行意图与执行器

- 新运行意图 `edit_asset_image`（`chat.schemas.ts`）：`target`（资产 / 状态 / 图片 ref）、`renderKey`（默认锚点视图）、`sources[]`（`media` / `current` / `asset_image`，各带 `role: base | reference` 与 `note`）、`replace`。
- `assets.extract` / `assets.curation` 收到它时不走分类，直接进 `chains/assets/edit/edit-image.ts`：
  - 图片按「底图在前、参考在后」排序、去重，标号「图1：底图，在它上面修改」「图2：参考（取用什么）」。
  - 输入数取 `min(6, 图像模型的 maxImageInputs)`，超出的给 `image_inputs_truncated` 警告；模型不收输入图时直接说明换模型。
  - 写提示词的模型同时看到每张图（`labeledImagesToUserContent`）和标准：有底图时写成对图1的修改，其余保持图1原样，参考图只取说明里的部分，用「图1」「图2」指代；没有底图时按资产描述画，参考图只取说明里的部分。
  - `compileAssetImagePlan` 新增 `inputs`（第一个节点的 `inputImages` 槽，按顺序）与 `replacePrimary`。
- 工作台的「基于当前图修改」（remake，`basis=current_image`）同样把底图给写提示词的模型看，并带 `replacePrimary`。

### 2.2 替换主图与候选

- 绑定新增 `replacePrimary`，落到 `story_asset_image_sync_jobs.replace_primary`（只对锚点视图的主图生效）。
- 同步时 `replacePrimary` 越过手选锁：旧主图降为普通图片保留，新图成为自动管理的主图，状态的选择方式回到 `auto`（之后的普通补图会照常更新它）。任务记为 `done / replaced`。
- 没有替换权的结果仍按手选锁跳过（`manual_selection`），但不再丢失：`candidates()` 列出这些已成功、文件仍在、尚未挂到资产上的结果；`adopt()` 把其中一张设为主图（手选、版本号递增），任务记为 `done / adopted`。
- 路由：`GET /api/story-assets/:id/candidates`、`POST /api/story-assets/:id/candidates/:candidateId/adopt`（只采用本资产状态下的候选；不存在时 404 `STORY_ASSET_CANDIDATE_NOT_FOUND`）。
- 默认：有底图的改图替换主图；只有参考图时作为候选。工作台的重画（`AssetProductionCard`）在状态已有主图时替换。

### 2.3 Agent 工具

- `edit_asset_image`（job、spend、direct）：一次调用完成规划 → 生成 → 挂到资产。图片来源 `attachment`（对话附件 handle）、`current`、`asset_image`、`media`（面板上传的文件）。执行时调用 `assets_revise` 链的 `edit_image` 意图；链跑完后 `complete` 放置并启动出图，用内核的 **作业续接** 把出图运行加入同一个作业；出图结束后按参考图的读法汇报（挂上 / 挂接中 / 候选）。估价用当前图像模型一次改图的价格（`canvas.estimateImageEdit`）。
- `adopt_asset_image`（instant、personOnly、direct）：采用候选，只由人发起。
- `use_attached_image` 的说明收窄为「这张图就是它的样子」。
- 能力包说明（中英）加三条标准：用户说「就是它」→ 绑定；说「照着 / 基于 / 在上面改 / 组合几张」→ 改图；两种都说得通时问一次。用户自己的主图只在用户要求的改图里被替换，其余结果作为候选，重复出同一计划不会改变这一点。写作工具只有把附件 handle 放进 `attachments` 才能看到文件。
- 事实：状态行写明主图来源与锁定（「主图是用户自己的图」= 人物主图是上传的照片；「主图由用户选定」= 用户挑选、上传或采用过，`keptChoices` 与同步时的手选锁同一规则）以及「N 张生成图等待采用」；候选增加会出现在变化描述里。`generate_asset_images` 的结果对被保留的图说明「作为候选等待采用，重新生成不会改变」，不再建议重跑。

### 2.4 内核：作业续接

- `JobResult.continueWith = { targets, timeoutMs? }`：`jobs.service.finish()` 读到它（且结果不是失败）时调用 `repository.extendJob`，把新目标加入同一作业、`totalTargets` 增加、截止时间顺延，作业保持运行，不结算、不唤醒模型。
- `extendJob` 只在作业仍在运行且已全部结算时生效，两个副本同时读到同一前半段时只有一个能续接；另一个重新读作业，发现后半段未完成就直接返回，不会把作业提前结束。

### 2.5 写作工具携带附件

- `write_script`、`extract_assets`、`revise_assets`、`write_storyboard` 新增 `attachments`（附件 handle）。适配层把它们作为链消息自己的 `image` / `file` 部件发送；链因瞬时故障自动重发时，原消息的图片与文件部件一并带上。

### 2.6 界面

- 资产对话框的状态区新增「用图片修改」：当前图（默认底图）、上传多张图、每张选底图 / 参考（参考可填「取用什么」）、要改什么、替换主图开关（有底图默认开）；点「生成」走 `edit_asset_image` 的估价与确认。只用 tooltip 说明，不加解释文字。
- 状态图片右下角标出来源（你提供的图 / AI 生成），由图片是否带生成档案判断。
- 状态下方列出候选，悬停「采用」。候选区在共享的 `StoryAssetStateEditor` 里，制片工作台与 Agent 工作区都有。

## 3. B — 参考片段进入视频任务

- 计划图：`plan-graph-builder` 为 `packed.videos` 中有文件的片段生成 `referenceVideos` 槽（`slot-video-N`），排在图片槽之后、音频槽之前。
- 提示词：`token-renderer` 把 `@upload_ref-r…` 换成「（参考视频N）」/「(reference videoN)」，并登记对应的 mention；没有槽位的视频引用（模型不收视频、超出上限）从提示词中删除。
- 测试 `compiler.test.ts`：绑定片段 → `referenceVideos` 槽 + 中英文 token；模型不收视频时槽和引用都不出现。

## 4. C — 停止、可见性与用量

- 页头在任务进行中（回复生成中、有后台作业、或目标处于 active / waiting）显示「停止」：暂停（后台任务继续，默认）、停止并取消后台任务（有后台作业时）。均走已有的 `sessions.stop(cancelJobs)`。
- 一次性重试倒计时：目标 `stopReason = provider_retry` 时会话视图给出 `objective.retryAt`（会话的 `checkAt`），输入框上方显示「模型服务暂时出错，N 秒后重试」，「取消」即暂停任务。
- 失败原因：会话视图给出 `objective.stopDetail.code`（唤醒被拒、预算停止等写入的代码）；失败横幅按 API 错误码显示可读文案，连接类错误附「前往连接设置」（`/account/ai-credentials`）。
- 用量：`objective.usage = { calls, maxCalls, inputTokens, outputTokens }`，来自 `agent_objective_model_calls`；页头显示「调用 37/200」，悬停看 token。
- 每个任务的模型调用上限默认 500 → 200（`runtime-tuning` 的 `chat.agentModelCallsPerObjective`，管理员可调）。

## 5. D — 遗留项

| 项 | 处理 |
|---|---|
| D1 按渠道学习视频拒绝 | 某个渠道拒绝视频输入时只给该渠道记 `video_input=false`，同一调用换下一个渠道；带视频的调用跳过已拒绝的渠道（全部拒绝时仍发出，由错误触发回退）；`videoInputRefused` 改为「所有渠道都拒绝」才为真，路径 A 只有这时才退回 B |
| D2 删除单集 | `deleteEpisode` 事务里删除该集的参考片记录，并把 `metadata.referenceId` 指向它们的派生媒体移入回收站；用户自己的源视频不动 |
| D3 拆解编辑 | 编辑器覆盖结构段落、逐镜全部文字字段（动作、转场、画面文字、声音）、出场名称与外观、叙事节拍、钩子、行动号召、声音三项、未观察到的内容 |
| D4 风格过期镜头数 | overview 的 `style.staleShots`；风格面板与事实行读取它 |
| D5 静音段 | 拆解时把静音段存进 `probe.silence`，再次准备时直接读取 |
| D6 镜头数措辞 | `shot-count-phrasing.test.ts` 扫描指南、manifest、能力包说明、工具与提示词包，断言旧的「按时长数镜头」措辞不再出现 |

## 6. 上线

- 各环境部署前跑 `bun run db:upgrade:asset-image-edit`（仅给 `story_asset_image_sync_jobs` 加 `replace_primary boolean default false not null`，常量默认值，不重写行）。
- 仍需先跑第 11 篇的 `db:upgrade:reference-video`（如未跑过）。

## 7. 代码位置

- 契约：`chat.schemas.ts`（`edit_asset_image`）、`story-asset.schemas.ts`（`replacePrimary`、候选）、`agent-kernel/index.ts`（`stopDetail`、`retryAt`、`usage`）、`reference-video/index.ts`（`probe.silence`）。
- 资产：`story-asset-image-sync.store.ts`（替换、候选、采用）、`story-assets.routes.ts`、`compile-asset-image-plan.ts`、`chains/assets/edit/edit-image.ts`、`agent-responder.ts`（直达执行器）。
- Agent：`agent-capabilities/production/tools/asset-edit.ts`、`tools/generation.ts`（`assetImageRunResult`）、`tools/shared.ts`（`attachmentsField`）、`facts.ts`、`pack.ts`；`app/agent-adapters/production.ts`（意图映射、附件部件、候选、估价、`staleShots`）。
- 内核：`public/capability.ts`（`continueWith`）、`services/jobs.service.ts`、`agent-kernel.drizzle-repository.ts`（`extendJob`）、`objective-model-budget.ts`（`objectiveUsage`）、`services/sessions.service.ts`。
- 路由：`ai-routing/llm-pool.ts`、`lib/ai/routed-language-model.ts`（`plan(options)`）、`lib/ai/video-parts.ts`（`promptHasVideo`）。
- 界面：`panels/AssetImageEdit.tsx`、`story-asset-candidates.tsx`、`story-asset-state-editor.tsx`、`SessionHeader.tsx`、`SessionPage.tsx`、`ReferencePanel.tsx`、`StylePanel.tsx`、`series-studio/domain/asset-remake.ts`。

## 8. 验证

- 单元：能力包（改图两段、候选说明、附件、事实）、内核续接、编译器参考视频槽、渠道视频拒绝、静音段保存、镜头数措辞。
- 离线 PostgreSQL：同步任务的替换 / 候选 / 采用、`extendJob`、删除单集回收参考片。
- Playwright（夹具）：改图表单的参数与估价确认、候选采用、页头停止菜单、用量、重试倒计时、连接缺失的失败原因。
- 未验证：真实图像模型的多图改图效果、真实中转的视频拒绝措辞；归用户的真实测试。
