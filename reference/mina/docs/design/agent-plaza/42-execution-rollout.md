# 42 · Mina Agent 执行授权与交付核验的实施记录

> 2026-12-14 · [41 号方案](41-agent-execution-and-delivery.md) · 基线 `8eba5577e1a9` 加当前工作区改动
>
> **本地实现和离线验证范围为 PR00–PR12。** 灰度部署、真实凭证、真实扣费、供应商延迟与线上容量均留给发布阶段。下文的账号与会话编号使用占位符。

## 1. 上线前先读

- **升级会让部分旧审批失效。** 没有目标快照的镜头、图片、改图、合成旧审批会提示重新报价。已开始的任务保留原有回执。
- **生产和测试环境默认关闭新计划。** [43 号修复](43-production-reviews.md)起，开发模式在未配置开关时启用三项工具。Docker 镜像默认使用生产模式。生产模式下未配置 `MINA_AGENT_EXECUTION_ROLLOUT` 时，这三类新操作无法提交。灰度外账号也适用，发布前应预留相应的不可用窗口。不会走旧接口重新按整张画布下单。
- **先统一进程版本，再开启写入。** 部署时停止旧版的写入和领取，覆盖 API、调度、Agent、工作流、任务执行进程和 Web。旧二进制无法识别新约束，不能与已启用新计划的进程混跑。
- **保留作业暂停以 run 的受理为界。** 已受理 run 中仍在等待的节点可以启动。要求一并取消时会按已登记引用发出请求，实际结果取决于平台回执。恢复后未受理部分需要重新计划。
- **报价当前有效 15 分钟。** 用户确认的是列出的目标、费用来源和逐项上限。有新镜头时需另行报价。协作者已补齐缺失前镜时可跳过，普通媒体固定来源，符合接续规则的尾帧可按第 38 号规则晚取。

## 2. 13 项落点和验收

下表沿用原方案的工作项编号。PR 是验收单元，代码在同一工作区。业务实现继续通过静态组合根装配。内核只依赖能力契约，制片适配层负责连接工作流和资产服务。

| 工作项 | 可检查的结果 | 主要入口 | 场景 |
|---|---|---|---|
| PR00 | 固定统计窗口的读取时钟，验证窗口外归零。临时库可注入故障、切换副本、控制时钟 | [升级夹具](../../../apps/api/src/db/upgrade-agent-protocol.integration.test.ts)、[内核集成夹具](../../../apps/api/src/app/agent-execution.integration.test.ts) | A07、A11、A14、B13 |
| PR01 | 每步固定可见工具和提示摘要，宿主生成调用 ID，执行前再检查当前权限。回退协议和恢复不扩大工具集 | [回合](../../../apps/api/src/modules/agent-kernel/services/turns.service.ts)、[分派](../../../apps/api/src/modules/agent-kernel/services/dispatcher.ts) | A01–A04 |
| PR02 | 按会话、主体和请求键去重，分离计划与实际受理。旧行可读，旧审批不补造授权 | [契约](../../../packages/contracts/src/modules/agent-kernel/index.ts)、[升级](../../../apps/api/src/db/upgrade-agent-execution.ts) | A05、A06、A19 |
| PR03 | 固定镜头、自动带入依赖、组内所有计费节点及输入。可做只读报价对照 | [选镜](../../../apps/api/src/modules/agent-capabilities/production/tools/shot-selection.ts)、[运行准备](../../../apps/api/src/modules/workflows/prepared-run.ts) | A07–A10 |
| PR04 | 面板、审批和模型统一决策。T1 在同一事务写决定、意图、必要补差、预留及通知 | [执行服务](../../../apps/api/src/modules/agent-kernel/services/execution.service.ts)、[授权版本](../../../apps/api/src/modules/agent-kernel/domain/authority.ts) | A05、A06、A11–A13 |
| PR05 | T2 逐项写入运行和回执。T3 在任务创建时复核价格及来源，按实际持有、结算和退回核账。支持租约恢复 | [受理](../../../apps/api/src/modules/agent-kernel/services/admission.service.ts)、[平台集成夹具](../../../apps/api/src/app/agent-adapters/production-execution.integration.test.ts) | A08–A19 |
| PR06 | 确认卡展示明细、分页、补差和在途状态。重复点击、丢回复及刷新复用请求键。真人模式切换后重新估价 | [直接操作](../../../apps/web/src/features/agent-session/components/DirectAction.tsx)、[界面用例](../../../tests/agent-plaza-ui.spec.ts) | A19–A22 |
| PR07 | 标题及设置不重开目标。清空和修订分开处理，普通消息使旧审批失效。按有效事实累计进展 | [会话控制](../../../apps/api/src/modules/agent-kernel/services/sessions.service.ts) | B01–B05 |
| PR08 | 用户决定绑定原问题、版本和消费键。保留原话与推断的区别。未知结果按原键查询 | [决定](../../../apps/api/src/modules/agent-kernel/services/decision-scope.ts)、[适配](../../../apps/api/src/app/agent-adapters/production.ts) | B06–B09 |
| PR09 | 统一解析产物并核验引用版本。T4 同时提交终态、结果、通知和 outbox。尾随动作不能继续写入 | [终态事务](../../../apps/api/src/modules/agent-kernel/terminal-settlement.ts)、[交付核验](../../../apps/api/src/app/agent-adapters/production-delivery.ts) | B10–B14 |
| PR10 | 图片计划选定后禁止替换。改图规划只产出候选。按原键查询合成和链，旧版本保留结算处理器 | [图片](../../../apps/api/src/app/agent-adapters/production-images.ts)、[注册表](../../../apps/api/src/modules/agent-apps/catalog.ts) | B15–B18 |
| PR11 | 请求准备、每次尝试计量、受托链凭据、按原线程和版本收敛迟到用量。自备密钥只记用量 | [请求](../../../apps/api/src/lib/ai/prepared-model-request.ts)、[模型账](../../../apps/api/src/modules/agent-kernel/objective-model-budget.ts) | C01–C04 |
| PR12 | 阶段内共用读取，提交前重验。可重放合成场景，按账号查脱敏证据，导出样本分位数 | [诊断](../../../apps/api/src/modules/agent-kernel/execution-diagnostics.ts)、[测量](../../../apps/api/src/modules/agent-kernel/execution-observations.ts) | C05–C08 |

### 2.1 工具覆盖边界

| 工具或入口 | 受理与结果 |
|---|---|
| `generate_shot_videos` | 每镜一个持久化 run，逐节点受限。缺价、变更计费来源或超单项上限时拒绝新收费。降价按实结算 |
| `generate_asset_images` | 固定计划、风格、状态、覆盖策略和组内节点。画布放置与受理同事务，等待已存在的绑定 |
| `edit_asset_image` | 仅发起改图规划。生成须再次走 `generate_asset_images` 的计划与授权。已有旧图保留，审批前可放弃候选 |
| `render_final_cut` | 固定当前剪辑和选中素材，按键查询合成。沿用零积分规则，仍核验当前交付版本 |
| `watch`、`review_shots`、其他受托链 | 先写意图，按服务器生成的关联键查回执。查询不创建重试消息，模型成本进入对应模型账 |
| 本地修改与用户专属操作 | 个人剪辑覆盖、真人模式、采用图片等敏感写入受版本及决定保护。工具对模型可见性与用户面板资格分开校验 |

普通画布运行保持既有路径。请求准备优先接入 Agent 及共用链的模型流。帮助助手、剧本工作台、知识库的独立请求仍由各自入口处理。平台生成费用约束与模型输入估算各有独立凭据，后者属于启发式估计。

## 3. 发布和回退

### 3.1 迁移

在目标环境确认数据库连接、备份和可回退的兼容构建。先排空旧进程的写入与领取。以下命令在仓库根执行，选一条适合当前数据库基线的路径。

| 数据库现状 | 命令 |
|---|---|
| 已经具备上一版 Agent 广场、目标、工具账和作业表 | `bun --filter @mina/api db:upgrade:agent-execution` |
| 需要整套 Agent 广场升级 | `bun --filter @mina/api db:upgrade:agent-plaza`，已包含上方升级 |
| 新建空库 | 按 [建库流程](../../setup-and-operations.md) 使用 `db:push` |

[升级脚本](../../../apps/api/src/db/upgrade-agent-execution.ts) 建立执行计划、目标和剪辑素材索引，给作业增加 `room_sync_at` 待同步时间及部分索引。已有剪辑室会从交付记录恢复历史素材和待发回执。同时扩展会话、工具调用、闸门、模型账、聊天运行、工作流和任务表。在已有大库预留 DDL 锁等待时间。执行中断时先检查失败语句和连接指向，排除原因后可重新执行。新表的唯一索引不会自动修复不一致的历史手工写入。

从旧版本升级时，还需在同一停写窗口执行两条资产迁移。已有执行计划表的环境也要重新执行上方的执行升级。先确认媒体表已就绪，确保历史附件参与回填。不要附加删除旧表的选项。

```sh
bun --filter @mina/api db:upgrade:story-asset-image-sync
bun --filter @mina/api db:upgrade:image-plan-purpose
```

迁移后检查剪辑素材、同步队列和图片回执。若库中有已交付房间，抽查其中一间的历史素材和聊天音频是否可用。正常情况下，到期任务会在调度后逐渐减少。出现错误会延后一分钟重试，检查服务端的同步错误日志。

```sql
SELECT to_regclass('editroom_materials'), to_regclass('agent_session_jobs_room_idx'),
       to_regclass('story_asset_image_receipts'), to_regclass('agent_execution_plans_compact_idx');
SELECT count(*) AS due, min(room_sync_at) AS oldest_due
FROM agent_session_jobs WHERE room_sync_at <= now();
SELECT count(*) AS archived FROM editroom_materials;
```

### 数据保留与读取

- 交付和补拍回传建立素材索引，任务结算按工作流运行 ID 增量归档。素材每页 48 条，事件每页 40 条。素材使用不可变文件 ID，复用文件的片段各自保留裁剪和增益。来源正文按需读取，清理父会话之前为仍保留的子会话保存引用的原文。
- 同步任务保留期默认 7 天。过期终态按批次归档为每个计划、条目、节点的最新回执。保留当前主图的排序依据、未处理候选和可重试错误。移除候选只作用于该张候选图，保留任务历史和原文件。
- 执行计划超过过程记录保留期（默认 30 天）后，仅在受理结束、所有扣费完成且没有待处理目标时精简执行参数。保留请求与计划哈希、计费条目、决策、依赖和结算记录。精简后的记录可查看、可识别重试，无法仅凭该记录还原原始执行参数。

迁移后、放量前，在只读连接核对新表和待重报审批。第二条查询正常应为 0。若仍有结果，检查旧进程是否仍在发起无计划的审批。

```sql
SELECT to_regclass('agent_execution_plans'), to_regclass('agent_execution_targets');

SELECT count(*) AS unplanned_open_approvals
FROM agent_session_gates
WHERE status = 'open' AND kind = 'approval' AND plan_id IS NULL
  AND tool IN ('generate_shot_videos', 'generate_asset_images', 'edit_asset_image', 'render_final_cut');
```

### 3.2 按工具和账号切换

[组合根](../../../apps/api/src/app/dependencies.ts) 在启动时解析[规则](../../../apps/api/src/app/agent-execution-rollout.ts)。[环境变量示例](../../../.env.example)提供了默认注释的试点配置。所有参与进程使用同一份 `MINA_AGENT_EXECUTION_ROLLOUT`，配置更改后滚动替换并确认旧副本已退出。执行资格由服务端判断，客户端不能指定模式。

| 模式 | 新请求 | 已存在的计划、作业 |
|---|---|---|
| 生产和测试模式缺省、显式配置中未列出或 `compatible` | 暂停签发新计划 | 已签发且仍有效的提议可以继续，已受理工作可结算 |
| `compare` | 只读计算候选和旧估算，记录差异后返回。无新审批、预留、任务或额外模型调用 | 已签发计划按原处理版本继续 |
| `active` | 命中范围的账号可在对应工具上签发和确认计划 | 同键重试读取原记录 |
| `suspended` | 拦截新计划和 T1 确认，未受理目标在 T2 关闭 | 保留查询、取消、已受理引用和结算。未受理项恢复后要重新报价 |

先将下面示例的账号换成实际内部账号，值整体作为环境变量的 JSON 字符串传入。仅切镜头时，图片和成片合成仍关闭。首次对照将 `mode` 改为 `compare`，核对完再用 `active`。

```json
{
  "generate_shot_videos": {
    "mode": "active",
    "accounts": ["ACCOUNT_ID"],
    "percent": 0
  }
}
```

- 关闭或只读模式下，新计划请求返回 `AGENT_EXECUTION_UNAVAILABLE`。缺报价引用返回 `AGENT_PLAN_REQUIRED`，报价过期返回 `AGENT_PLAN_EXPIRED`。前一种情况下应检查试点配置，重复报价不能改变资格。
- `accounts` 与 `percent` 取并集。仅填名单时默认百分比为 0。**两者都省略时规则面向所有账号**。按账号 ID 稳定分桶，整数百分比限定为 0–100。非法 JSON、未知工具键或无效模式会使启动失败。
- `generate_asset_images`、`render_final_cut` 使用同样结构，分别启用。`edit_asset_image` 没有独立开关，规划可能消耗模型用量，渲染由 `generate_asset_images` 控制。完整成片链路需要三个工具均对试点账号启用。
- `compatible` 和 `suspended` 对该工具全局生效。紧急停提交流程使用 `suspended`，不要只移除账号。保留其他工具现有配置，替换需要停用的工具项。配置分发期间仍按各进程已加载的规则执行。

### 3.3 试点、停止与核账

1. 只读对照时查日志 `Agent read-only quote comparison.`，重点检查 `difference`、计费节点数、自动带入、组节点、BYOK 和金额。相同金额不能证明目标集合完全一致，仍需抽查明细。
2. 在试点账号按第 5 节演练一轮。确认受理、计费、结算、事件送达全部完成。按第 41 号方案建议的 5%、25%、100% 逐步放量，每级至少观察一个完整结算周期。
3. 发现重复扣款、越权受理、超过单节点上限、撤销后又新增受理或确认后没有意图时，将对应项设为 `{"mode":"suspended"}`。核实所有副本都已切换，记录停止生效时间，保留已受理作业与后台对账。配置回退只可使用能读写当前约束的版本。保留表、列和索引。
4. 在具有受控只读权限的环境使用下面命令。仅查询调用方有权查看的账号和会话。输出含内部标识，按运维数据管理。删除后的会话对报告不可见，后台仍可按原引用对账。

```bash
bun --filter @mina/api agent:execution-report ACCOUNT_ID SESSION_ID
```

需要机器读取原始 JSON 时，在仓库根执行 `(cd apps/api && bun run --silent agent:execution-report ACCOUNT_ID SESSION_ID)`。已在临时库跑通完整升级、两次增量升级、旧审批失效、跨账号拒绝及 JSON 解析。

[报告](../../../apps/api/src/modules/agent-kernel/execution-diagnostics.ts) 使用同一只读快照。每个明细区最多 200 行，健康统计覆盖整场会话。报告按白名单读取执行元数据，不导出提示、用户正文、媒体地址或凭证。

| 关注项 | 判读与处理 |
|---|---|
| `reserveDifference` | 会话预留扣除计划、模型和旧调用估算后的差值。预期为 0，旧任务估算差异需对照实际账本 |
| `orphanApprovals`、`missingIntents`、`invalidReceipts`、`invalidCharges`、`duplicateReferences`、`incompleteTerminals` | 非零须按会话、调用、计划、目标、run、task、hold 顺序追踪。核对是否存在历史数据缺口或已清理的消息 |
| `expiredLeases`、`admissionOverdueSeconds`、`pendingEvents` | 持续超过两次正常维护周期时检查调度、租约接管和通知发送 |
| `waitingForReceipt`、`oldestReceiptSeconds`、`unknownActions` | 运行中可能正常存在。失联时保留预留，按原键核对平台。核实前不能标成未执行或再下单 |
| `replay.complete` | 运维报告始终标记为 false。元数据用于追踪，载荷过期时返回 `request_unavailable`。完整回放仅使用合成夹具 |

按入口和工具查看 `agent.execution.duration`。单个进程内同一组标签每满 100 条输出一次样本数、P50、P95。短时间没有日志不足以判定系统健康。超过两个观察窗口持续恶化时先停止扩量，阈值由灰度基线确定。

## 4. 可重复的本地验证

### 4.1 运行条件和命令

从仓库根目录使用项目锁定的依赖。测试入口需要 Linux 网络命名空间、Bubblewrap、Bun、PostgreSQL 与向量扩展。媒体测试需要 FFmpeg。浏览器夹具需要 Node.js 与本地 Playwright Chromium。隔离脚本清空环境并隐藏本地环境文件，建立只有回环网络的临时数据库。无需配置真实凭证。

```bash
bun run typecheck:contracts
bun run typecheck:web
python3 scripts/test-offline.py --typecheck-api
python3 scripts/test-offline.py --script scripts/check-api-boundaries.ts
python3 scripts/test-offline.py --script scripts/check-theme-tokens.ts
```

第 41 号方案第 15.1 节的四组回归分别覆盖 Agent、工作流与计费、模型请求、迁移与媒体。可直接运行下列命令。为减少峰值内存，先完成构建和类型检查，再顺序跑各组。

```bash
python3 scripts/test-offline.py apps/api/src/modules/agent-kernel/ apps/api/src/modules/agent-capabilities/ apps/api/src/modules/agent-apps/ apps/api/src/app/agent-*
python3 scripts/test-offline.py apps/api/src/modules/workflows/ apps/api/src/modules/tasks/ apps/api/src/modules/billing/ apps/api/src/modules/growth/quota.integration.test.ts
python3 scripts/test-offline.py apps/api/src/modules/agent/chains/agent/turn/ apps/api/src/modules/agent/core/runtime/ apps/api/src/modules/agent/services/llm-trace.service.test.ts apps/api/src/lib/ai/
python3 scripts/test-offline.py apps/api/src/db/upgrade-agent-*.integration.test.ts apps/api/src/modules/media-compose/ apps/api/src/modules/media-viewing/
```

补充回归覆盖受托链、素材、编辑、留存、界面请求身份和翻译。主题演练使用模拟接口。浏览器截图位于 `temp/agent-41-e2e/`，不进入业务库。

```bash
python3 scripts/test-offline.py apps/api/src/modules/chat/ apps/api/src/modules/growth/ apps/api/src/modules/media-review/ apps/api/src/modules/story-assets/ apps/api/src/modules/production-editing/ apps/api/src/modules/storage/runtime-retention.integration.test.ts apps/web/src/features/agent-session/domain/action-requests.test.ts
python3 scripts/test-offline.py apps/api/src/modules/agent/ apps/api/src/modules/ai-routing/ apps/web/src/features/agent-session/ apps/web/src/features/agent-capabilities/ packages/i18n/src/
python3 scripts/test-offline.py --agent-ui light
python3 scripts/test-offline.py --agent-ui dark -g 'A19|A20|A21|A22'
```

### 4.2 结果口径

非浏览器测试按上面六组共执行 2,603 个通过项次、0 失败、1 跳过。按组计数，模型运行时、配额、Web 请求身份等文件存在重复。真实分镜模型用例要求显式启用 `MINA_STORYBOARD_LIVE`，离线测试按原条件跳过。契约、Web 和 API 类型检查、API 分层检查及主题检查均通过。

浏览器验证使用固定接口响应。浅色主题共 53 项，与 API 类型检查并行时通过 50 项，另有 3 项达到 120 秒超时。类型检查结束后用单个浏览器工作进程复跑这 3 项和相邻的确认分支，4 项均通过。深色主题 A19–A22 的 12 项全部通过。

| 离线范围 | 通过 | 跳过 |
|---|---:|---:|
| Agent 内核、能力、应用、平台适配 | 369 | 0 |
| 工作流、任务、计费、配额 | 466 | 0 |
| 模型请求、协议、调用跟踪 | 377 | 0 |
| 升级、合成、观看 | 34 | 0 |
| 聊天、增长、审阅、资产、剪辑、留存、面板请求 | 368 | 0 |
| 全部 Agent 链、模型路由、Web 会话与能力、国际化 | 989 | 1 |

逐项核对通过日志，A01–A22、B01–B18、C01–C08 全部有对应记录。48 个验收编号是场景类别，包括同一场景下的多个拒绝和恢复分支。测试中使用了真实临时数据库事务、Yjs 画布、平台适配器、本地生成模型替身和模拟的模型协议。两副本演练在隔离库内创建两份运行时，混合版本验证覆盖迁移、旧记录、旧请求、关闭开关和旧处理器。生产进程编排及供应商行为仍需灰度验证。

### 4.3 C08 单镜样本

从第一组日志的 `agent.execution.offline` 行记录。也可单独执行 `python3 scripts/test-offline.py apps/api/src/app/agent-execution.integration.test.ts -t C08`。以同种夹具、环境负载和样本组比较。会话锁时长包含数据库往返，不能解释为纯锁等待。报价与模拟实耗的差值由夹具给定。输入长度为构造请求的序列化字节数。真实供应商的 token、缓存命中和实际费用需另行观察。

| 指标 | 样本数 | P50 | P95 |
|---|---:|---:|---:|
| 每步 SQL 条数 | 20 | 11 | 11 |
| 每次报价概览读取次数 | 20 | 1 | 1 |
| 会话加锁含往返，毫秒 | 279 | 1.429 | 2.293 |
| 每步读取，毫秒 | 20 | 9.612 | 19.176 |
| 报价，毫秒 | 20 | 12.192 | 19.842 |
| 提交，毫秒 | 20 | 48.351 | 67.108 |
| 受理成功，毫秒 | 10 | 30.883 | 37.522 |
| 故障注入后恢复，毫秒 | 10 | 25.627 | 34.760 |
| native 输入字节 | 20 | 58,132 | 58,132 |
| envelope 输入字节 | 20 | 61,953 | 61,953 |
| native 估算输入 token | 20 | 18,516 | 18,516 |
| envelope 估算输入 token | 20 | 18,864 | 18,864 |
| 报价减模拟实耗，积分 | 20 | 1 | 2 |

上表来自最后一次 Agent 组回归，同机也在跑 Web 检查。前一轮相同夹具的报价和提交 P95 分别为 13.530 和 50.390 毫秒。两次结果说明本机负载会影响绝对延迟，不能据此设定生产服务等级或判定优化幅度。

## 5. 灰度真实测试清单

建议从一个内部账号和一个可丢弃的项目开始。先设定可接受的试点预算。每次记录版本、账号、会话、计划、运行、任务和账单 ID，用第 3 节报告核对。涉及真实收费的同一操作应先查原记录再决定是否重做。

| 顺序 | 实际操作 | 验收要点 |
|---|---|---|
| 1 | 用旧会话、旧客户端和未命中试点的账号访问，再用已更新客户端和试点账号访问 | 旧未决审批提示重报。关闭状态无绕行提交。试点能获取明细，其他账号不可读取该计划 |
| 2 | 只开镜头生成。分别在面板、模型自动执行、需人审批三种入口选一条短镜头 | 一个调用对应一份决定和一组受理记录。费用、来源、自动带入项和用户看到的一致 |
| 3 | 报价后追加另一镜，再修改原镜提示词。分别试刷新、连点、提交后暂时断网 | 新增镜头不混入。原镜语义变化要求重报。重试保留原键，同一目标无重复 run、hold 或提额 |
| 4 | 两镜接续。在首项受理后暂停，分别演练保留作业和取消。待回调、重启一个新版本副本后查看会话 | 保留已受理引用。未受理项不再启动，恢复不补购。每项有费用回执或明确待核对。取消不等于退款已成功 |
| 5 | 用试点允许的计费来源核对一笔平台积分与一笔自备密钥调用。若无第二种连接，标为未测 | 平台按回执实扣。自备密钥不预留平台积分，核对调用量和适用配额。断线后查明用途，未核实前不释放未知费用 |
| 6 | 用有权使用的素材开启真人模式，先取消渲染，再单独确认新报价。试点图片时改变计划或主图 | 模式开关和购买分别确认。取消后保留开关。旧候选不得代替新素材购买。已知图片绑定可以继续等待 |
| 7 | 试点合成并验证成片，再修改剪辑后尝试提交旧成片。另测纯文字交付和阻塞后补充输入 | 当前版本有证据。过期成片不标为已核验，纯文字可完成。每个终态通知只出现一次 |
| 8 | 在试点窗口切到 `suspended`，查看在途工作与后台核账，再用同一兼容版本恢复 | 新确认受阻，原回执仍可查。未受理项须重报。健康统计和实际账户账本一致后再扩量 |
| 9 | 找到因模型服务不可用而停在“出错停下了”的旧任务，记录目标、预算和已受理作业。恢复连接后在两个标签页点击“继续” | 原目标 ID 和内容版本不变，控制版本只增加一次。仅启动一轮恢复，旧页面冲突后自动刷新。已受理作业不重复提交，新模型调用按实际用量记账 |

真实测试的结果在灰度时另记。若某项未执行，保留“未测”以及原因，避免把离线通过当成真实供应商通过。
