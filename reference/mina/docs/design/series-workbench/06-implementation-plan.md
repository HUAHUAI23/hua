# 06 — 实施计划

依赖主线：M1（数据）→ M2（链路）→ M4（工作台主体）；
M3（画布）与 M2 可并行；M5 依赖 M3+M4；M6 收尾可选。

| # | 内容 | 交付物 | 验收 |
|---|---|---|---|
| M1 | 数据与合约地基 | `episodes` / `story_documents` / `story_document_revisions` / `episode_assets` 表 + repository/service/routes（版本替换即追加 revision）；`chat_threads.project_id/purpose`；`chat_assistant_runs.run_intent`；`story_assets.production_recipe`；contracts `series` 模块 + id 感知 storyboard parser 迁入 contracts；权限走 AccessAuthorizer | 路由级 Bun 测试全绿：CRUD、scope 授权 404 语义、文档乐观并发 409、每 scope/docType/episode 唯一性、revision 追加 |
| M2 | 链路集成 | 项目级 thread（授权+计费 owner-pays）；`documentTarget` 全链路（schema→run 列→saveFromRun 同事务→`chat.document.updated`）；`writing.episode_breakdown` 新链（prompt-pack en/zh 两份）+ append-only applyBreakdown（只为新集建空画布，已有集跳过）；`assets.extract` 的 episode_assets 回写 + recipe 写入；storyboard 链稳定 shot id 输出协议（含修复校验与确定性补发）；storyboard/production 链的 documents 上下文与空指令取稿 | 项目 thread 导入剧本时由 AI 结合必填单集时长与可选参考集数规范化并标集号；定稿分集只创建新 episodes+空画布+分集稿，已有集保持不变；细调分镜后 id 保留；集 thread 空指令抽资产/生成分镜/转视频全部取稿成功；现有 agent/chat 测试零回归 |
| M3 | 画布升级 | `shotRef {documentId, shotId}` 合约（node/group/plan 透传）；plan 插入写入 shotRef + 分镜时序布局；`CanvasHost` 拆分（页面行为零变化）；`focusNode` action | `/canvas` 路由行为与性能基线不变（现有 spec 全绿）；storyboard plan 插入后节点/组带 shotRef 且横向时序排布；重复插入按身份 upsert，不覆盖手改节点 |
| M4 | 工作台主体 | `/studio` 两级路由；阶段 1（AI 分集参数+文档面板+项目 thread dock+无参数定稿分集+批次门禁+清除重来）；时间轴（EpisodeWithFacts 推导阶段）；集页面骨架 + 剧本 tab + 聊天 dock（agent-chat 参数化 threadScope） | 从空项目走完：导入剧本并填写必填单集时长/可选参考集数→AI 规范化→直接定稿分集→成功后继续导入下一批→时间轴→进集看分集稿；分集前不能继续导入，清除后回到空态；agent-chat 在画布路由零回归 |
| M5 | 资产与分镜闭环 | 资产 tab（本集/全部 switch、AssetProductionCard、重制=本集画布插节点+运行+auto-binding 回绑+recipe 快照）；分镜 tab（ShotTable join by shotId、空态生成、plan 插入确认、行点击 focusNode + ShotFormPanel、单 shot 运行、缺 id 手动重关联）；画布 tab（CanvasHost 内嵌）；画布头「返回工作台」 | 单集全流程闭环：抽资产→重制某角色（画布出现节点并回绑）→生成分镜表→对话细调分镜（绑定存活）→转视频→分镜行定位表单改词重跑→画布视图与分镜视图一致 |
| M6 | 收尾（可选逐项） | `document_ref` 节点；时间轴封面/进度打磨；revision 查看 UI（复制取回）；i18n 全量核对 | 按项验收 |

## 实施进度（2026-08-26）

M1–M5 已落地并提交（`24dbad3`、`15e549a`）：

| # | 状态 | 落地位置 |
|---|---|---|
| M1 | 已完成 | `packages/contracts/src/modules/series/*`、`apps/api/src/modules/series/*`、schema 四张新表 + 三处列扩展、`FakeSeriesRepository` |
| M2 | 已完成 | 项目级 thread、`documentTarget` 全链路 + `chat.document.updated`、`writing.episode_breakdown` 新链（含 prompt-pack 双语）、extract/storyboard/production 三链增强 |
| M3 | 已完成 | `shotRef` 合约与 plan 透传、分镜时序布局、`CanvasHost` 抽取、`focusCanvasNode` |
| M4 | 已完成 | `/studio/$projectId`、阶段导航、时间轴、`series-studio` feature 目录、agent-chat threadScope 参数化 |
| M5 | 已完成 | 集页面四投影 tab、资产卡（画布节点路径重制）、分镜表 join + ShotFormPanel、画布返回入口 |
| M6 | 未开始 | `document_ref` 节点、revision 查看 UI、时间轴封面打磨 |

验收现状：contracts 10、api series 17 + document-target 2 + breakdown 3、web 208 全绿；
api 全量 469 pass（3 个既有失败与本次无关，为基线 media-upload 用例）。
数据库按仓库约定不提交迁移文件，`bun --filter @mina/api db:push` 同步 schema。

## 已定决策（2026-08-26 第二轮讨论）

1. **shot 稳定 id 进 v1**（01-§5）：`#shot N [sh_xxxx]` 协议、id 感知
   parser、`shotRef = { documentId, shotId }`；id 不面向用户。容忍
   join + 手动重关联降级为缺 id 兜底。
   > 修订：`docs/design/asset-state-and-iteration/03-projection-identity.md` §5 已将
   > `shotRef` 改为 `{ documentId, shotId }`，镜头身份宿主从“集”迁到“文档”。
2. **资产重制走画布节点路径**（04-§4）：本集画布插节点 + assetBinding
   + isolated-node run + 现有 auto-binding 回绑；standalone 任务路径
   删除；无画布挂载的入口 v1 不提供重制。
3. **分集只追加**（2026-08-27 修订，03-§3）：规范化阶段确定集边界；
   定稿分集不再收集参数。已有集号始终跳过且无 force/重排入口，下一批
   仅创建新增集。显式清除可重置规范化稿和分集记录，但保留画布与资产。
4. **documentTarget 粒度**（03-§2）：message 级；thread 级默认值作为
   后续叠加优化。

## 风险与备忘

1. **单例 canvas store**（04-§3）：工作台与画布路由互斥挂载已满足；
   若未来出现双画布并存需求（如对比集），需 store 实例化重构——
   本设计不做。
2. **性能**：集页面常驻 CanvasHost 意味着进集即连 Yjs；集画布节点量
   （数十 shot × 2-3 节点）远低于画布性能基线，不需要新预算；时间轴
   overview 一次查询给足 facts，避免 N+1。
3. **id 语法的模型遵从性**：细调时模型可能漏 id/改 id；修复循环校验
   + 确定性补发（03-§5）把风险压到「个别行降级未绑定」，不会断链。
