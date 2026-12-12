# 03 · 运行时、提交与恢复

## 1. 状态与决策分离

保留 `idle/awaiting_gate/running/repairing/awaiting_checkpoint/needs_rebase/stage_done`。`blocked` 仅用于读取旧数据，不再创建新的终局 blocked 行。

新增持久字段：`executionVersion`、`generationRoundId`、`stateRevision`、`validationConfigRevisionId`、`pauseReason`。`repairBudget` 从生成轮次记录投影返回，不另存一份可变计数。`pauseReason` 取值至少有 `human_checkpoint`、`review_requested`、`required_validation`、`repair_budget_exhausted`、`no_progress`、`configuration_error`、`runtime_error`、`dependency_changed`。

状态机接收归约后的决策，不能遍历 severity 自行猜测：

```ts
type ValidationDecision =
  | { action: 'ready'; validationRunId: string }
  | { action: 'repair'; validationRunId: string; findingIds: string[] }
  | { action: 'review'; validationRunId: string; findingIds: string[] }
  | { action: 'needs_edit'; validationRunId: string; findingIds: string[] }
  | { action: 'configuration_error'; diagnosticIds: string[] }
```

系统返回 `allowedActions`，例如 edit、revalidate、accept_findings、revise、apply_validation_config、rollback、confirm。按钮不再只看 status 推断。生成前配置错误也可进入 `awaiting_checkpoint + configuration_error`；此时允许无 pending proposal，但 confirm 必须不可用，界面显示配置处理而不是空稿件。

## 2. 决策优先级

| 条件 | 动作 | 可以推进吗 |
|---|---|---|
| 规则不存在、参数/选择器非法、算子版本不支持 | configuration_error | 修好配置后重验；不调用模型 |
| 消费者依赖尚不可用或版本改变 | needs_edit / needs_rebase，说明来源 | 先处理依赖，不自动改写上游 |
| required 契约失败，允许修复且预算剩余 | repair | 修复后重验 |
| required 契约失败，预算耗尽/不可自动修复 | needs_edit | 修复数据后才能提交；可保存草稿和回退 |
| review 规则失败，用户启用了修复且预算剩余 | repair | 无进展后转人工 |
| review 规则失败 | review | 编辑解决或明确接受当前问题后可推进 |
| 仅 advisory 失败，或没有问题 | ready | 再按检查点策略判断 |
| 可选规则执行异常 | advisory规则记异常并继续；review规则交人工停用/修规则 | 不伪装成通过，不使用模型修规则代码 |
| AI 评审未完成/有建议 | 不参与本表 | 默认不改变确定性流程 |

`not_applicable` 只说明条件明确不成立，`deferred` 只说明未到时机；最终交付/必要消费不能留下未解析的必需依赖。

### 2.1 三种检查点策略

- `required`：稿件 ready 后仍由用户确认。
- `auto_if_clean`：保留旧语义，存在确定性诊断则等待确认；只用于 legacy 或用户明确选择的严格行为。
- `auto_if_ready`：必需契约通过、review 已处理时自动提交；advisory 不暂停。

新建 v2 方法默认仍保留各步骤现有的人工确认设置；用户选择自动时使用 `auto_if_ready`。不把用户设定的人工检查点称作“卡住”。旧快照不自动替换检查点策略。

## 3. 执行一轮生成

1. 获取阶段执行版本和 stateRevision，解析有效配置，预检依赖与可写目标。
2. 为一个明确的用户生成/修改意图创建 `generationRoundId`；客户端重复提交相同 requestId 返回原轮次。
3. 持久领取该轮次的 attempt，冻结凭据绑定、输入文档与规划产物版本。
4. 注入目标协议、有效约束、已确认依赖，执行一次模型生成。
5. 检查结构化响应和补丁目标；无法构成合法目标的输出仅保存原始 trace，不作为可提交文档。
6. 同一物理文档的多个补丁合成为一个候选稿件，再执行检查。候选内容、检查快照和结果先持久化。
7. 策略选择有限修复、人工处理或 ready；保存本轮预算和暂停原因。
8. 人工模式返回可编辑提案；自动模式走与人工相同的提交服务，不能直接跳过契约。

## 4. 有限修复与无进展判断

初始默认每轮最多两次自动修复，即最多三次创作模型生成。动态模块路由和可选 AI 评审单独记用量，不得偷偷作为额外创作重试。每轮还记录 deadline 和 token/cost budget；预算由服务端限制，账号只能在允许上限内调低或选择档位。

预算存储在轮次记录中；断线、刷新、服务重启和重复请求不归零。用户主动提交新的修改意见才创建新轮次，并显示“将重新生成”，避免后台自动创建新轮次规避预算。

实际用量按已领取的`stepRunId + purpose`保存幂等回执（`generationRound.callUsage`）。创作调用累计到`tokensUsed`，路由调用单独记录。供应商已返回用量时，即使结构化解析、目标检查或后续提案保存失败，也保留该消耗；trace与轮次记账在同一事务内，runner和校验保存可补记而不重复累计。晚到回执只能更新其原step所属轮次，不能推进阶段、改变新owner或续租。未返回的token数不做实际用量估算。平台收费仍沿用既有成功调用与幂等charge策略，用量账本不自行改变收费政策。

无进展判断采用：

- 候选稿件哈希和适用规则/依赖哈希都未变，确定性失败仍相同：直接停止。
- 规则提供可比较的距离指标，例如缺失字段数、字数越界距离、比例偏差时，连续修复无改善：提前停止。
- 仅代码相同但内容发生变化，没有可比较指标：不直接认定无进展，依靠硬预算结束。

保留每次候选稿。优先展示满足系统契约的候选；可量化的方法问题更少时可推荐较好候选，但不能用“更少错误”自动覆盖用户已经编辑的内容。候选选择、编辑均使旧 validation receipt 失效。

修复只接收定位片段、必要上下文和可写目标。依赖在已定稿上游、锁定设定或当前集外时，不自动扩大写入权限；提示编辑正确文档或 reopen 对应阶段。允许修复同阶段其他小节时，必须由阶段声明的 repair targets 授权并在事件中列明。

## 5. 人工编辑与接受问题

检查结果对应当前候选内容，不对应整段会话。人工编辑后可立即运行确定性重验，无需额外 LLM 调用。

接受记录绑定：account、actor、findingId、rule revision、binding/effective params hash、artifact content hash、相关依赖 hash、validation config revision。任一相关输入变化时失效。整篇无关数据不进入某条规则依赖哈希，避免与本问题无关的修改使接受全部失效。

2026-09-06 恢复人工放行：系统与确定性检查的 `required/review`、`status=fail` 结果均支持“忽略本次问题”，无需耗尽生成次数。最多三次生成失败后保留候选，由用户选择修改或忽略，不自动放行。advisory 不需要放行凭证；执行、配置和真实依赖缺失错误继续走恢复流程。详见 [16 · 校验布局与人工放行](16-validation-override.md)。

普通确认仍要求通过校验或已有针对当前输入的明确忽略记录。底部“忽略本次校验并继续”依次重验过期稿件、保存忽略记录、确认同一待审步骤；生成前检查没有候选时，忽略后恢复本步骤生成。历史产物不作批量改写。

## 6. 提交前重验与并发

目前文档应用、step outputs、finalize、状态更新已有事务入口。新增 `prepareCheckpointCommit()` 形成唯一的提交候选：按用户 hunk decisions、手工编辑和当前 base 合并出的确切内容。

提交流程：

1. 服务端计算最终内容、依赖闭包和有效配置，执行 before-consume/before-finalize 及必要的修改后检查。
2. 保存与实际内容哈希绑定的检查记录；校验所有 required 通过、review 已被当前有效接受记录覆盖。
3. 事务内锁定 stage run、相关提案、目标文档和必要依赖版本；按稳定 ID 顺序锁定。
4. 检查 stateRevision、pendingStepRunId、提案 revision、文档版本、依赖版本和配置修订均与准备阶段一致。变化则返回 409，不应用旧结果。
5. 使用准备阶段同一份最终字节内容写新版本，不在另一条路径重新合并出不同内容。
6. 一起更新 outputs、规划产物确认、finalize 状态、checkpoint 版本集合、stage 指针及 durable event。
7. 事务完成后发送事件通知；发送失败可以从 durable events 重放，不重复应用稿件或模型调用。

提交阶段不执行 LLM，不在数据库锁内等待网络。允许纯契约在事务内做短检查；外部已经完成的纯验证必须通过精确哈希与版本比较证明仍然有效。自动确认、手工确认、直接应用与定稿 API 都要共用该边界，避免另一个入口绕过。

草稿保存允许暂时不完整并附诊断；finalize 和依赖消费才要求相应成熟度。已确认数据的身份/引用约束仍按人工编辑与 AI 写入的既有权限区分。

## 7. 当前阶段应用新的检查配置

方法编辑保存只影响未来解析；已有 Playbook snapshot 不原地重写。

“应用到当前待审稿”动作：

1. 展示旧/新规则、参数、处理方式差异，目标是当前稿件。
2. 校验只能修改检查配置，不能顺带换模块正文、步骤和交付协议。
3. 从原方法快照加候选检查配置生成一份完整配置修订，记录 actor、parent revision、fingerprint、采用原因。
4. 使用 CAS 更新 stage run 的 active validation revision，令旧检查结果/接受记录失效。
5. 对当前候选稿重验，生成约束同步采用新配置；不自动重写稿件，不重置修复预算。

进行中的模型调用不允许并发切换配置。请求返回执行中冲突，待当前调用结束后应用。切换方法正文或步骤使用独立的方法升级/阶段重开流程，见 [07](07-method-upgrade.md)。

## 8. 两类回退

### 8.1 恢复单文档并从指定步骤重跑

保留现有 `decision:'rollback', documentId, toStep, toVersion` 兼容入口，界面命名为“恢复此文档并重跑”。补充 expected state/document revisions、requestId，并将恢复文档、reject proposals、supersede step runs、改变状态和记录事件放入事务。

带sourceStepRunId的历史版本必须对应实际step output的appliedVersion，并属于选定阶段/游标；没有生成步骤关联的手工或初始化版本允许独立选择重跑步骤，不声称该版本属于此步骤。后端验证账户、剧本、阶段、当前cursor、版本存在性及后续依赖。按开发阶段允许破坏旧数据/接口的约束，HTTP请求现强制要求并发前置条件，不再接受省略guard的旧请求。

恢复后所有依赖被恢复文档的规划/检查/评审失效。该操作不承诺其他文档回到同一检查点。

已落地的入口在文档版本历史：“仅恢复文档”保留原文档操作语义，“恢复并重跑…”打开独立预览，比较当前稿与选定历史稿，明确选择重跑步骤并确认受影响待审稿。执行携带expectedDocumentVersion、expectedStateRevision、expectedPendingStepRunId和requestId。成功后只返回可继续的步骤，不自动调用模型；409保留选择并允许刷新预览，网络结果不明确时可重放原请求。恢复分集表时同步更新受影响的分集信息。

### 8.2 完整检查点回退

每次成功提交记录 `checkpointId`、当前 stage/cursor、覆盖文档的 before/after version map、规划产物 revision map、原 pending 输出、提交后的 `resumeState` 和输入基线。即使是只写报告的步骤，也产生检查点。每个阶段/批次起点记录基线，以支持从第1步重做。

用户选择的是“回到检查点 K 之后”，恢复位置使用 K 保存的 resumeState，不从文档版本号推断步骤。UI 明确说明将从哪一步继续。

第一版完整回退只支持同一 stage run 当前 cursor 范围，且目标检查点的 resumeState 仍在可恢复范围；跨集/跨批重开沿用 reopen/needs_rebase 并单独预览影响。已完成阶段先 reopen，不能用活动阶段 rollback 冒充跨阶段恢复。

事务范围包含：

- 恢复该游标内从目标检查点到当前所有变更涉及的 stage-owned 文档版本，包括正文、人物状态和实际被修改的 Bible 台账。
- 恢复或标记 superseded 的规划产物；新建版本以表达恢复，保留历史版本链。
- 恢复分集表时同步投影受影响集的标题、梗概、时长、序列和体量；移除的字段清空，未变化集的手工信息保留。
- 拒绝当前待审提案，supersede 目标之后的 step runs，重置本次恢复后的生成轮次与指针。
- 使相应检查、接受与 AI 建议失效；标记已消费被恢复内容的下游为 needs_rebase。
- 持久记录恢复前/后版本映射、用户操作和事件。

如果共享 Bible 等文档在目标之后被其他阶段/游标写入，完整历史版本恢复可能删除无关变化：返回 dependency conflict，要求通过受影响阶段的重开流程处理，不自动覆盖或做隐式合并。恢复前预览必须包含用户手工修改；事务再验证 expected versions，防止预览后新增内容被覆盖。

删除人物等恢复动作还需验证引用闭包；无法保持当前受保护引用时不提交。文档/产物写到一半失败必须全部回滚，不能只更新步骤数字。

### 8.3 已落地的检查点记录与恢复边界

当前实现先完成恢复所需的事实记录：`script_checkpoints.record` 保存 before/after 文档版本引用、确认规划引用、显式阶段写入范围、输入基线和 resumeState；`script_stage_runs.checkpoint_head_id` 指向当前分支，parentId 表达谱系，sequence 仅供排序。正文全文仍由不可变 document versions 保存，不重复复制进每份 checkpoint。

阶段/游标的基线在该范围第一次生成前创建，早于模型调用。重复请求复用同一基线；切换游标时创建新的基线，不把上一集最后一个提交当成下一集起点。已有开发运行首次采用该机制时只记录当前步骤起点，不伪造缺失的历史。提交同时保存版本集合、规划确认、输出状态、阶段指针和 durable event，事务后才通知订阅者。

完整恢复已接入 `rollback/preview` 与 `rollback`。预览保存10分钟有效、绑定账户及操作者的 token，包含真实文档 diff、规划修订、待审稿、分集信息和下游影响。执行在账户请求锁、阶段锁和剧本写锁内重新读取并核对全部相关状态；阶段版本未变化也不能掩盖预览后的手工改稿。执行请求具备幂等回放，同一请求已成功时，即使预览过期或阶段已推进，仍返回原响应。

恢复为文档追加新版本，为规划追加新修订并重绑恢复范围内的文档/规划引用。受影响步骤与待审稿结束，旧生成轮次完成并保留已用次数和用量，阶段清除当前轮次指针、从保存的 resumeState 继续。恢复记录以目标 checkpoint 为 parent，已放弃分支只供历史查看。恢复后新生成会补回已移除的声明文档空槽位。

共享文档被其他阶段/游标写入、上游规划依赖变化、人物引用无法闭合、正在生成或目标不属于当前分支/游标时拒绝恢复。历史早期稿件允许内容不完整；引用检查不借此强制历史基线满足最终稿质量。恢复分集表与分集信息同事务，普通S3确认也将分集投影移入提交事务，防止迟到的提交后同步覆盖回退。

工作台的“检查点历史与回退”显示完整预览，涉及手工修改时要求用户勾选已查看。预览过期或409可刷新；网络响应不明确时可重试同一请求查询结果，不重复恢复。完成后显示继续步骤，不自动调用模型。本实现遵守8.2的当前游标边界；单文档恢复走8.1的独立语义。跨游标reopen已有独立服务端预览：列出重跑游标、将结束的执行记录/待审稿、直接及间接失效的规划、保留内容的文档和需重查的其他阶段。S3最后不足五集的批次按实际集数计算；needs_rebase从第一个受影响游标开始，界面明确说明。预览与执行共用目标校验和依赖失效计算。

重开预览不新增持久表或调用模型。返回的fingerprint绑定读取到的文档、待审稿、规划、分集及阶段状态；HTTP重开请求必须带此指纹。执行在既有账号/阶段/剧本事务中重算，任何相关改动返回409；刷新预览清除旧确认。成功请求仍按原requestId回放，即使后续阶段已改变。普通重开只返回步骤；只有明确点击“重开并按反馈修改”才会继续生成，网络重试不会继续生成。

## 9. 崩溃与重复请求

`DrizzleScriptStageOperations`已把手工confirm/revise/rollback/reopen以及自动确认纳入统一的确定性控制事务。账户请求锁之后依次锁定全部相关阶段和剧本，核对客户端看到的stateRevision及待审稿身份，拒绝存在运行者的变更。所用文档、运行时和方法读取都使用事务内repository，避免在持锁时通过另一个连接执行默认方法初始化。

事务覆盖原确认/恢复操作、修订留言、分集投影、后续步骤/提案与规划失效、被解绑生成轮次的结束、阶段完成后的剧本状态/下游重检、durable event及请求回执；事件通知缓冲到外层事务提交之后。只保存经过公开stageRun schema规范化的响应，首次返回与跨实例回放一致，不把整份方法快照重复塞入请求回执。相同请求不同payload返回409，成功请求在阶段以后已改变时仍可读取原结果。

前端确认/修订/重开携带完整guard，自动续跑采用前一次响应的阶段版本；失去响应的控制请求可以显式重放，重放按钮不会自动启动生成。候选与检查快照同事务保存物化所需的目标、文档基线、规划引用、checkpoint策略和原待审稿身份。提案、规划、消息、阶段状态和候选完成标记在另一个短事务中一起提交；中断后使用保存内容恢复，不重新调用模型。恢复保留原次数、用量与截止时间，强制回到人工审核；旧运行者仍执行时拒绝抢占。修复尝试之间中断则继续使用上次候选和冻结路由。失败模型用量的幂等记账已实现，边界见第4节。

持久 operation/requestId、generationRoundId、stateRevision 是恢复的基础。生成、接受问题、配置切换、commit、rollback 均具备账户内唯一幂等键；相同键不同 payload 返回冲突。

模型响应已持久化而事件发送失败时，从已存产物恢复，不再请求模型。模型是否成功不可确定时标记 interrupted，允许用户明确重试，不假设可以免费重复调用。启动恢复和 lease 过期都不能绕过轮次预算或使用旧配置覆盖新稿件。
