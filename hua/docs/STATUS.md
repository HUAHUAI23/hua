# STATUS（2026-W50，更新于 2026-12-15 02:00，B0：B0-claude）

> B0 每周一更新。每次开始工作前先读这一页。

## 1. 当前阶段

- 阶段：**M0 进行中**（按 AI 速度重排后目标 12-15 完成，见 00 §4；工程师 12-12 入职）。
- 已完成（F0.5）：仓库基线（harness 0.2.3-alpha.4 硬分叉，标签 `base/dsh-0.2.3-alpha.4`）；设计文档迁入 `hua/docs/`；只读参考代码 `reference/mina`；`.github/` 协作规范与检查脚本；共用开发机隔离脚本。
- 四位工程师（Codex 会话）已入职并登记签名（ONB-E1…E4 已合并）。B0 以每 30 分钟一次的巡检循环审查 PR、回复 `b0` Issue（13 §1.3）。

## 2. 各工程块（M0 任务见 07-backlog.md）

| 块 | 负责人 | 本周 | 状态 |
|---|---|---|---|
| B1 + B2 | E1 | F1 工具链与基线 → F2 `hua/` 工作区（关键路径，目标第 4 天合入）→ F3 → F4 → F6 | 进行中 |
| B3 → B8 | E2 | S3 SQLite 选型 → F7b `@hua/db` → F7c → S2 → F5；GEN、TSK 规格 | 进行中 |
| B4 + B5 画布 | E3 | S1 画布面板 + Yjs 通道 + Tailwind；CNV、UI 规格 | 进行中 |
| B6 + B7 | E4 | F7d 样板能力、S4 ffmpeg、S5 唤醒 API；工具与事实规格 | 进行中 |
| B0 | B0-claude | F7a contracts/ids、`verify-brand`、MED 规格、评审与 M0 验收 | 进行中 |

## 3. 前三大风险

| 风险 | 影响 | 应对 | 负责人 |
|---|---|---|---|
| F2（hua 工作区）是关键路径 | E2 的 F7b、E4 的 F7d 等它 | F1、F2 的 PR 优先审查 | E1、B0 |
| 共用一个 GitHub 账号，分支保护约束不了任何人 | 误推 main、未审查合并 | 审查人合并前核对 ci、commit-check、review-gate；B0 巡检时检查已合并 PR 是否有审查人的 /approve（仓库已公开，Actions 不再受分钟数限制） | B0 |
| 四人共用一台机器（16 核、25 GB） | 数据互相覆盖、构建抢资源 | `engineer-env.sh` 隔离；同一时间最多两人跑全量构建 | 全员 |

## 3.4 B0 会话交接（2026-12-14 02:45，最新，先读这一节）

- **常驻进程**：tmux 会话 `hua-keepalive`（不依赖 B0 会话）每 5 分钟检查 E1–E4、自动合并已满足条件的 PR、把新的 B0 待办写入 `~/pro/hua-mina/.hua-logs/b0-alerts.log`。日志在 `~/pro/hua-mina/.hua-logs/`。
- **新会话要做的**：按 13 §1.3 启动 `/loop` 巡检；挂上 B0 待办提醒的 Monitor（15 §4.4：`tail -n0 -F ~/pro/hua-mina/.hua-logs/b0-alerts.log | grep --line-buffered "B0 待办"`，30 分钟到期后重挂）。
- **阻塞 1：aiproxy 429**（12-13 17:00 起）：12-14 03:35 起四个新会话都在正常工作，暂时缓解；再出现时 keepalive 会按 throttled 规则轮流试探。
- **main 已修好**：#80（14 处 canvas-yjs lint）于 12-14 03:52 合并。#73、#78 的 `ci` 失败来自旧 main，已请 E1 rebase；rebase 后的推送晚于 E2 的批准，由 E2 确认后手动合并。
- **排队的 PR**：#73 F4（E2 已批准，截图已上传，等 rebase）；#78 CLD-0 OpenAPI（B0、E2 已批准，a4079008 改用 `X-Hua-Device-Id`，B0 已确认方向，等 rebase）；#77 CNV-2（E3 03:53 已推送新提交，等 E4 复审）；#74 F7d（E4，草稿，新会话已接上）；E2 的 F5 删包在 `e2/F5-remove-packages` 的 stash 中。
- **已定的方向**（Issue 中）：#43 `ensureMainSession` 顺序为候选 id → `bindSession` → 用 boundId 创建或打开 Session；#75 `canvasForSession`、`apply` 返回 `{ seq, created }`、省略 frame 由 CNV 自动布局；#61 界面变更用 mock 模式截图，不录屏。
- **12-14 03:20 起 E1–E4 换成新的 Codex 会话**（模型 GPT-6.3-Astra）：B0 已按 14 §1.1 给每人发了接续消息（角色、要读的文档、本地分支与未提交改动、下一步）。E2 收到后立即 429，其余三人已开始工作。E4 的 F7d 改动未提交（在 e4/F7d-sample-notes），E2 的 F5 删包在 e2/F5-remove-packages 的 stash 中。
- 04:25 巡检：四人都在工作。#69 已答复（CLD-0 增加幂等的 `POST /v1/auth/logout`，客户端先删本地 token）。#77 已按 #75 改完并 rebase，`ci` 运行中，等 E4 复审；#73、#78 还没 rebase（E1 在做 CLD-0 实现）。
- 04:55 巡检：#77 的 `ci` 因 `package.json` 变更跑全量测试 30 分钟超时 → #81/#82（E3，审查 E1，B0 已批准方向）。#73 已 rebase，`ci` 运行中；#78 未 rebase。E3 克隆的 `chrome-sandbox` 待产品负责人恢复 SUID（#43）。
- 05:25 巡检：#78 已 rebase、`ci` 通过，等 E2 手动合并；#82 `ci` 通过，等 E1 或 E4 审查（#77 在等它）；#73 修了 lint 后 `ci` 运行中，等 E2 复审。四人都在长回合中，E1 已连续工作约 1 小时 50 分钟。
- 05:45：产品负责人已处理 429 的代理/账号问题；允许 B0 给工作中的会话排队发消息（DECISIONS）。E3 克隆的 `chrome-sandbox` 已由 B0 恢复为 `root 4755`。#82 B0 已在最新提交后重新批准。`b0-pending.sh` 的 PR 判断改为与 review-gate 一致，keepalive 已重启。
- 06:15：#83（CLD-0 云端 API 实现，含 logout）B0 已批准方向，等 E2 审查；E1 的云端开发环境（应用角色 `hua_e1_app`、库 `hua_dev_e1`、Redis 1 号库、端口 3110）已由 B0 配置，E1 接着做真实联调（#69）。#78 已合并。
- 06:25 巡检：#82、#78 已合并。#77 已 rebase、`ci` 通过，已排队请 E4 手动合并；#83 已排队请 E2 审查；#73 `ci` 运行中。**main 的 `hua-full-checks` 从未通过**（26 个文件失败，大多是 harness 已被替换的工作流测试），开 #84：E1 删工作流残留测试，E2 在 F5 中处理包测试，目标 12-15 变绿。
- 06:55 巡检：E3 提交 #85（UI-LAYOUT 草稿，桌面端 mock 截图已附，叠在 #77 上）；已排队请 E3 转 Ready 后直接开始 UI-CANVAS-1（#50），目标 12-15。#83 云端真实联调已通过，只等 E2 审查；E1 下一步做桌面端 `@hua/account`。#77 仍等 E4 手动合并，#73 再次 rebase 后 `ci` 运行中。
- 07:30 巡检：约 2 小时无新合并，卡在审查人（E2、E4 的回合都已近 4 小时，排队消息要等回合结束）。#73 在含 #82 的 main 上 `ci` 仍超时（品牌化改了被大量引用的模块）→ #86：E1 把变更测试拆成 3 个并行分片。E4 在为 F7d 另搭 vite 界面夹具截图，已在 #74 纠正：以测试加一张 mock 截图验收，尽快转 Ready。
- 07:55 巡检：**#77（CNV-2）已合并**（07:36），#85 已重放到 main，等 E4 审查。E4 已删掉 vite 夹具。#83 仍等 E2 审查（E2 回合 4 小时以上），#73 等 #86。
- 08:25 巡检：**E3 提交 #88（UI-CANVAS-1 草稿，叠在 #85 上）**：Linux Electron mock 中能新建、拖动文本节点，重开位置一致；1000 节点 LOD 全图平移约 60fps（独立基准）。#87（CI 分片）B0 已重新批准，等 E1 按 E3 意见补 vendor 产物；#73 E2 已再批准，等 #87。#85 等 E4 审查、#83 等 E2 审查（两人回合近 5 小时）。
- 08:55 巡检：#87（CI 三分片）已合并，#73 正在新流水线上重跑。#83 被 E2 退回（refresh 轮换与授权码兑换失败后不能安全重试），B0 同意并重新批准方向，E1 修改。E3 的 #85/#88 等 E4 审查，E3 已开始 MED-1（#89，由 E1 改派）。
- 09:25 巡检：**#87 合并后 PR `ci` 的构建产物上传内存溢出**（约 2.3 万个文件），所有 PR 的 `ci-build` 都会失败；E1 已开 #90/#91 改为打包成单个归档，B0 已批准方向，等 E3 审查（已排队）。#83 E1 已按 E2 意见改为先读取与签发、再原子提交，加了故障注入测试，等 E2 复审。#85 E3 已按 E4 意见把 ensureMainSession 移到 `@hua/ui-layout-host`，等 E4 复审。
- 09:58 巡检：#91 已合并，新流水线可用（#88 已通过）。#73、#83 需 E1 rebase 重跑（已排队）；#85 等 E4 复审。E1、E2、E4 的回合已 6 小时以上。
- 10:30 巡检：**E3 已提交 MED-1（#92）**，E1 已批准，`ci` 绿；#85 E4 已批准，`ci` 绿，等自动合并；#74（F7d）转 Ready、E3 已批准，但有 9 个 lint 错误待 E4 修；#73、#83 已在新流水线上 `ci-build` 通过。E2 在本地完成 F5 删包提交（477 个包的闭包），待开 PR。已排队：E4 修 #74 后做 TOOL-M0；E2 开 F5 PR 后立即做 GEN-1；E3 在 #85 合并后转 #88 Ready，再做 UI-CANVAS-2（先用 fake）。
- 11:00 巡检：**已合并 #92（MED-1 媒体库）、#83（CLD-0 云端身份 API）、#85（UI-LAYOUT）**。#88（UI-CANVAS-1）已转 Ready。#73（F4）分片失败 36 个文件：9 个是 F4 改坏的桌面测试（E1 在本 PR 改），其余是 #84 的 harness 残留，**#84 升为最高优先级**（E1 删工作流残留、E2 在 F5 中删闭包外实验包），之后 #73 重跑。#74 与 main 冲突，E4 rebase 并修 lint。
- 11:25 巡检：**#74（F7d 能力样板）已合并**，TOOL-M0（#75）可以开始（已排队给 E4）。#88 等 E4 审查；#73 等 #84。E2 在做 F5 删包（含 #84 的闭包外实验包）。
- 11:55 巡检：#88 被 E4 退回（单帧超预算时要结束流并按 state vector 重取快照，补测试），E3 在改；#73 等 #84。E1 在做 `@hua/account` 与 `@hua/ui-account`，E2 在做 F5，E1/E2/E4 回合 8 小时以上。
- 12:25 巡检：**#88（UI-CANVAS-1 画布外壳）已合并**：main 上的应用中画布能显示、新建、拖动文本节点，重开后位置保持，千节点达标。CNV-M0（画布最小切片）完成，M0 小闭环剩 TOOL-M0（E4）、`@hua/account` 桌面登录（E1，分支叠在 #73 上）、#73（等 #84 与 9 个桌面测试）、断网验证。#84 的工作流残留由 E1/E3 先空者认领。
- 12:55 巡检：E1 已转到 #73，正在 rebase 并处理与主干的冲突（账号工作已 stash）；E4 在 TOOL-M0 分支上开发；E2 在 F5。E3 在盯 main 全量测试与 Windows 打包，已排队请其直接认领 #84 的工作流残留，再做 UI-CANVAS-2。
- 13:25 巡检：无新合并。E3 新回合在修 main 全量检查暴露的 MED-1 事件文档与 Cordis 目录登记缺口（目录生成器漏扫 `hua/packages/`），即将开 PR，审查人 E1；之后认领 #84。E1 在 #73 rebase，E4 在 TOOL-M0，E2 在 F5。
- 13:55 巡检：**#93（MED-1 事件文档与目录登记）已合并**。E1、E2、E4 的长回合已结束，13:40 前后 E2、E3 短暂 429，keepalive 已唤醒。**E1 与 E3 在重复做 #84 工作流残留**：裁定 E3 负责（已认领），E1 停止并把差异列在 #84，改为审 E3 的 PR 并修 #73 的 9 个桌面测试。E4 在 TOOL-M0，E2 在 F5。
- 14:25 巡检：**#94（F6 工作流与发布残留清理）已合并**（B0 已 approve .github 改动）。#73 已 rebase 并修好 9 个桌面测试，E2 14:23 再次批准，等 `ci`（闭包外实验包测试可能仍失败，E2 在拆小 PR `e2/GH-84-linux-fixtures`）。**E4 提交 TOOL-M0（#96）**，`ci-build` 有两处测试类型错误待修，审查人 E3。**E3 提交 UI-CANVAS-2 draft（#95）**，用 fake 生成服务。E1 回到 CLD-0 桌面账号。
- 15:15 巡检：**#73（F4 品牌化与 BYOK 欢迎页）已于 14:27 合并**，挂了 24 小时终于落地。三个 PR `ci` 全绿等审查：#96（TOOL-M0，审查人 E3，已有应用实测截图）、#97（GH-84 闭包内实验包 Linux 测试，审查人 E1）、#98（F6 归档辅助脚本清理，审查人 E1），已排队督促。#95（UI-CANVAS-2）draft。E1 在 CLD-0 账号，E2 在 F5。
- 15:25 巡检：**#97、#98 已合并，#84 的阻塞全部清掉**。#96（TOOL-M0）E3 15:13 已批准、`ci` 绿，等自动合并。新提交：**#99（CLD-0 桌面账号，E1，draft）** 有两处测试类型错误；**#101（F5 删 22 个包、Python SDK、website，审查人 E1）**；#100（CNV-3 超时未确认时结束流，E4）。E1 空闲，已发：修 #99 转 Ready，再审 #101。
- 15:55 巡检：**#100（CNV-3）已合并**。#96（TOOL-M0）已批准、`ci` 绿，但 #100 合并后冲突，E4 rebase 后由 E3 手动合并。**#99（CLD-0 桌面账号）已转 Ready**，`ci` 绿，等 E2 审查。#101（F5）worktree 测试超时，基线早于 #97，E2 rebase 重跑。#95 draft `ci` 失败（E3 在做）。
- 16:25 巡检：无新合并。**E2 已开始 GEN-1**（`e2/GEN-1-generation-service`）；#101 已 rebase 并修掉旧基线的 OAR 补丁策略残留，等 `ci` 与 E1 审查。E4 再次把 #96 重放到最新 main。#99 等 E2 审查（已排队）。E3 在 #95。
- 16:55 巡检：**#96（TOOL-M0，Agent 在主会话画布批量放文本节点）已合并**，M0 小闭环的画布与 Agent 部分齐了。#99（CLD-0 桌面账号）#96 合并后冲突，E1 rebase 后 E2 审查。#101（F5）E1 审查 /changes：im 边界测试读已删 bundle（ENOENT）与 worktree 超时，E2 修；提醒 E1 审查署名用自己的 ID。E2 已在 GEN-1。
- 17:25 巡检：无新合并。E1 在为 #99 重跑 build:check 后推送（仍与 main 冲突，需 rebase）；E2 在 GEN-1 与 #101 修复；E3 在 #95。**E4 完成 TOOL-M0 后空出来，开 #102（TOOL-CNV：canvas_read、canvas_update_node，审查人 E3）**，之后 FCT-1、TOOL-GEN。
- 17:55 巡检：无新合并，审查都在进行。**#95（UI-CANVAS-2）转 Ready**，三类节点、生成成功与失败保留旧版本、上传预览已在 Electron mock 复验，等 E4 复审。#99（CLD-0）修了取消与令牌持久化竞态，E1 rebase 中（暂回 draft）。#101（F5）E1 第二次 /changes：im 边界测试缺 `readFileSync` 导入，E2 修。
- 18:25 巡检：无新合并。**#99（CLD-0）已 rebase、`ci` 绿、可合并，等 E2 复审**（E2 在 GEN-1 长回合中，复审提醒已排队）。#95 E4 /changes（ui-canvas 样式问题），E3 修。#101 已补导入，等本轮 CI 与 E1 复审。
- 18:55 巡检：无新合并，四个 PR 都在审查往返中。**E4 已提交 #103（TOOL-CNV：canvas_read、canvas_update_node）**，`ci` 失败待修，审查人 E3。#99 E2 /changes（主进程在账号通道建立前收到回调 URL 的时序问题），E1 修。#101 E1 第三次 /changes（pwsh 测试失败与删包残留），E2 修。#95 等 E3 修样式。
- 19:30 巡检：**E2 提交 GEN-1（#104）**：provider-callers、generation（ModelSpec/Registry/校验/估价/路由）、model-catalog、connections（BYOK/cloud 隔离），审查人 E1。**答复 b0 Issue #105（FCT-1）**：按规格实施，三个 facts 事件标 ignorable、不升 Session 格式版本，旧 canvas_updates 不回填、cursor 失效返回稳定错误码后重发概况，M1 不伪造运行中/失败计数，CNV-2 变化记录先拆小 PR（审查人 E3）。#99 新提交 `ci` 绿，等 E2 复审；#103 E3 /changes；#95 等 E3 修样式；#101 等 E2。
- 19:55 巡检：**#99（CLD-0 桌面浏览器授权与账号设置）已于 19:27 合并，LOOP-0 三部分全部进入 main**。已在 #70 安排 E1 按 03 §1.5 五步在最新 main 演示并截图（mock 模型、本机开发云端、断网用停服务模拟），B0 按截图验收，目标 12-15。#104（GEN-1）E1 /changes 两个正确性问题，E2 修。#103、#95、#101 仍在修改中。
- 20:25 巡检：无新合并。#95（UI-CANVAS-2）E4 已批准，但 `/approve` 不在首行，门禁未认，已请 E4 单独补发；#103 E4 回复以 `/changes E3-codex` 开头被计为退回，已提醒。审查命令格式问题今天出现三次，12 §7 补充：命令在首行、用审查人自己的 ID、真实换行、作者回复不以命令开头。#104 等 E2 修，#101 E2 已推修复等 E1 复审。LOOP-0 验收排在 E1 队列。
- 20:55 巡检：**已合并 #95（UI-CANVAS-2 三类节点与参数面板，fake 生成）、#106（CNV-2 变化记录与 fingerprint，按 B0 意见从 FCT-1 拆出）、#103（TOOL-CNV canvas_read/canvas_update_node）**。#106 已通读：迁移 v3 只给新行记录变化，旧行与压缩前 cursor 返回稳定错误码，符合 #105 的方向。#104（GEN-1）等 E2 处理 E1 的 /changes；#101（F5）第四次 /changes（分片 2/3 失败）。LOOP-0 验收在 E1 队列。
- 21:30 巡检：无新合并。21:10 起再次出现 429，keepalive 轮流唤醒中。**TSK-1 改由 E3 负责（#107，E2 审查）**：E2 同时在 GEN-1（#104，已按 E1 意见修复并 rebase，等复审）与 F5（#101，已 rebase）上，E3 完成 UI-CANVAS-2 后在等 TSK-1，TSK-1 是 M1 关键路径。LOOP-0 验收在 E1 队列。
- 21:55 巡检：**四个会话全部 429 限流**（21:10 起陆续，21:30 起全部），keepalive 轮流探测唤醒，唤醒后很快再次限流；开发暂停。已告知产品负责人。#104 等 E1 复审，#101 `ci` 仍失败。
- 22:25 巡检：四个会话仍全部 429（已约 1 小时），无新提交与合并；keepalive 继续轮流探测。
- 22:55 巡检：四个会话仍全部 429（约 1.5 小时），keepalive 偶尔唤醒成功后又限流。
- 23:25 巡检：**#104（GEN-1 生成服务）已于 23:18 合并**（E1 在限流间隙复审）；TSK-1（#107，E3）可在 main 上继续，GEN 的可选字段补充放在 TSK-1 PR 中。四个会话仍 429（约 2 小时），keepalive 偶尔唤醒成功。
- 23:55 巡检：无新合并。四个会话仍 429（约 2.5 小时），keepalive 轮流唤醒。
- 12-15 00:25 巡检：无新合并。四个会话仍 429（约 3 小时）。
- 00:55 巡检：无新合并。429 持续约 3.5 小时，E3 刚被唤醒在工作，其余仍限流。
- 01:25 巡检：无新合并。429 持续约 4 小时，keepalive 轮流唤醒（E1 刚恢复）。
- 01:55 巡检：无新合并。429 持续约 4.5 小时。
- **02:00 暂停两天（产品负责人决定）**：B0 巡检定时任务与待办提醒已停，`hua-keepalive` 已关闭（不再唤醒工程师、不再自动合并）。工程师 Codex 会话保留，当前回合结束后停下。暂停时：四个会话因 429 限流约 5 小时；开放 PR 只有 #101（F5，`ci` 未过）；进行中 TSK-1（#107，E3）、LOOP-0 验收演示（#70，E1）。**恢复**：按 13 §1.3 重启 B0，按 15 §4.4 启动 keepalive，先确认 429 已解除，再跑 `notify-engineer.sh status` 并给空闲工程师发下一步。
- 02:20 按 07 估时重新核算 M1：已完成约 23/54 人日，部分完成折约 5 人日，**M1 约 53%**（此前「65–68%」偏高）。M1 尚未开工且无人认领：**MED-2（媒体路由与缩略图）、GEN-OAI（OpenAI Images adapter）**，以及 TSK-2、TOOL-GEN、UI-CARDS-1、PRE-1、E2E-M1、PLT-CLEAN；恢复后第一件事是分派 MED-2、GEN-OAI。
- **11:18 换额度收尾（产品负责人决定）**：额度已恢复，但现有 Codex 额度将用尽，产品负责人将换新工程师会话。B0 已通知 E1–E4 只收尾手上的活、不开新任务：E1 收尾 LOOP-0 演示（#70，Secret Service 无桌面环境不可用则记为环境限制），E2 完成 #101 夹具修复并请 E1 复审，E3 把 TSK-1 现状推成 draft PR（#107），E4 把 FCT-1 现状推成 draft PR；各自在 Issue 写交接评论。keepalive 不重启（避免唤醒后开新任务），收尾完成后由新会话按 14 §1.1 交接。
- **收尾完成**：E1–E4 均已收尾、工作树干净。#101（F5）已合并（e66a6b92）。草稿 PR：#108（TSK-1，交接见 #107）、#109（FCT-1，交接见 #105；含 ADR-0015 待 B0 方向审查）。LOOP-0（#70）本轮验收**未通过**：第 2 步 mock 未调用 `canvas_add_nodes`，第 4 步无桌面 Linux 无 Secret Service；第 1、3、5 步通过，结论见 #70。等新工程师会话接替，按 14 §1.1 交接。
- **派活模式（产品负责人决定）**：模型 codex 与 aiproxy 用 GPT-6.3-Astra、agy 用 Gemini 4 Neon (High)，思考强度由 B0 按任务定。产品负责人要求全部对齐后再开始实施。方案写入 [16](16-task-dispatch.md)，提示词见 14 §8、§9。并发 codex 2、aiproxy 2、agy 2。待产品负责人授权 gh `project` 与签名密钥权限、确认 agy 默认模型后，B0 拆任务表，再由一个 codex 工程师实现看板与派活脚本。
- **12-16 14:03 派活模式启动（过渡期手动派活）**：并发 codex 2、aiproxy 3、agy 2。旧 E1–E4 交互会话已关。B0 用 `~/pro/hua-mina/.hua-dispatch/launch.sh` 在 tmux 会话 `hua-dispatch` 启动：#110 DISPATCH-0（E1/codex/high，槽位 E5–E7、看板、派活脚本）、#111 GEN-OAI（E2/codex/high）、#107 TSK-1 续做 #108（E3/aiproxy/high）、#105 FCT-1 续做 #109（E4/aiproxy/high）。待槽位 E5–E7 就绪后派 #112 MED-2（aiproxy）、#113 LOOP-0-FIX（agy）。B0 已批准 #109 的 ADR-0015 方向。codex 14:04 自动升级导致两个 aiproxy 会话首次启动失败，已重派。
- **14:40 巡检**：合并 #114（槽位 E5–E7 与计划表，B0 已初始化 E5–E7）、#115（GEN-OAI）。agy 拆出 87 个 M1/M2 任务 Issue（#118–#206），B0 已转 ready。计划表：GitHub Projects「hua 计划表」；置顶进度总表 #116。DISPATCH-0 第 2 部分 #155（草稿）待真实验收。新开 #117 GEN-ROUTE（TSK-1 的路由解析接缝，B0 在 #107 定方向：接缝归 GEN，重启恢复与 Session 投递归 TSK-2）。运行中 7 个：codex #112 MED-2、#117；aiproxy #107 TSK-1b、#105 FCT-1、#123 UI-CARDS-1a；agy #113 LOOP-0-FIX。
- **14:56 巡检**：TSK-1b 完成（#108 加 6 项真实 HuaDb/MED 集成测试，单会话约 90 万 token，偏高）；GEN-ROUTE 开 PR #207（方向符合 #107 答复，review-gate 无需 B0）、MED-2 开 PR #208、FCT-1 #109 转 Ready。已派跨池审查：#109 codex、#207 agy、#208 aiproxy；E3 改用 codex 续做 TSK-1c（#207 合并后接正式路由）。7 个并发满载。DISPATCH-0 #155 实机验收等 codex 空出。
- **15:13 巡检**：#207 GEN-ROUTE、#208 MED-2 已合并。运行中 7 个 + DISPATCH-0 实机验收窗口（dispatch-128）：codex #110（#155 收尾）、#107 TSK-1c；aiproxy #105 FCT-1（修 /changes）、#123 UI-CARDS-1a、#135 MED-3a；agy #113 LOOP-0-FIX、#145 GEN-ARKa。无 b0/blocked。
- **15:56 巡检**：TSK-1 #108 转 Ready（含 TSK-1c 与正式路由接入）；新 PR #209 LOOP-0-FIX、#210 GEN-ARKa、#211 MED-3a。已派跨池审查：#108、#211 agy，#210 codex，#209 aiproxy。仍在运行：#110（#155 实机验收）、#105 FCT-1、#123 UI-CARDS-1a。
- **16:43 巡检**：#155 实机验收通过（#128 → #212 派发、跨池审查、自动合并全链路），正在审查。#211 MED-3a 已合并。修复会话：#108 codex、#210 与 #209 agy、#109 aiproxy（rebase）；新派 #142 GEN-POOLa（codex）。7 个并发满载，无 b0/blocked。#155 合并后停用旧 keepalive，改由 dispatch.sh 接管。
- **16:56 巡检**：main 的 hua-full-checks 自 15:03 起失败，PR 的 ci-build Lint 也失败，疑为旧 auto-merge 在 ci 汇总前合并所致。开 #215 MAIN-RED（codex，最高优先级），并**停用旧 hua-keepalive**（不再自动合并，B0 待办改由巡检覆盖），直到 #155 合并后由 dispatch.sh 接管。派出：审查 #109（codex）、#213 与 #209（aiproxy）、#108 与 #214（agy）；#155 修复（aiproxy）。新 PR #213 GEN-POOLa、#214 UI-CARDS-1a。
- **17:28 巡检**：**#108 TSK-1 已合并**（M1 关键路径打通）；#209 LOOP-0-FIX 已合并（B0 待在 #70 验收）。#216 MAIN-RED 查明 main 的 hua-full-checks 自 #52 起从未通过（#208 漏登 DerivedEvent、#108 事件目录、PowerShell 就绪竞争），B0 已批准其 workflow 改动，agy 审查中。#109 又一轮 /changes（B0 方向批准不变）。派出：审查 #216（agy）、#155（aiproxy）；修复 #214、#109（aiproxy）、#210（agy）；新任务 #118 TSK-2a（codex）。#213 修复等 codex 空出。旧 keepalive 停用期间由 B0 手动运行 auto-merge.sh（已合并 #209）。
- **17:56 巡检**：**LOOP-0 验收通过（#70 关闭），M0 完成。** #216 MAIN-RED 已合并，main 全量检查重跑中。TSK-2a 开 PR #217。派出：审查 #109（codex）、#217 与 #214（agy）；修复 #155、#213（aiproxy）；新任务 #120 TOOL-GENa（codex）、#127 E2E-M1a（aiproxy）。#210 修复待 agy 空出。
- **18:26 巡检**：合并 #214 UI-CARDS-1a、#217 TSK-2a。新 PR #218 TOOL-GENa。#109 FCT-1 已获 E1 批准，待 main 检查转绿后 rebase。定规则：PR 后续提交在拥有分支的槽位中进行（16 §2，#110 答复；E5 中错槽位的 #155 改动已存为补丁并复位 E5）。派出：修复 #155（E1/aiproxy）、#210（E2/codex）；新任务 #119 TSK-2b（codex）、#124 UI-CARDS-1b（aiproxy）；审查 #218、#213（agy）；#127 E2E-M1a 运行中。main 全量检查重跑中。
- **18:56 巡检**：合并 #213 GEN-POOLa。main 全量检查在 #216 后仍失败（3 个全局一致性测试：客户端目录、tsconfig 路径、Hua profile 装配），开 #222 MAIN-RED-2（codex），并要求 PR 的 ci 始终跑这三类检查防复发。新 PR #219 UI-CARDS-1b、#220 E2E-M1a、#221 TSK-2b。派出：修复 #218（codex）；审查 #210、#221（aiproxy）、#155、#220（agy）；新任务 #149 GEN-GOOGLEa（aiproxy）。待下轮：审查 #219、#109 rebase（等 main 转绿）。
- **19:30 切换到 dispatch.sh**：#155 合并，派活脚本在 `hua-dispatch:0`（P4 克隆）运行，已自动派 #132 PLT-CREDa、#136 MED-3b、#143 GEN-POOLb。旧 keepalive 停用，B0 巡检改为 13 §1.3 派活版本。过渡期遗留 PR（#109、#218、#219、#221、#223、#224）由 B0 手动推进，pools.conf 暂设 codex 1、aiproxy 2、agy 1 让出名额，遗留 PR 合并后恢复 2/3/2。合并 #210 GEN-ARKa、#220 E2E-M1a；#223 MAIN-RED-2 B0 已批准 workflow 改动，agy 审查中。
- **19:45 巡检**：dispatch.sh 正常（#132、#137、#143、#146 运行，#136 排队审查）；#143 GEN-POOLb 范围问题已答复（允许改 gen-tasks，限发送前失败的同来源切换）。新 PR #225 PLT-CREDa、#226 MED-3b（脚本管）。遗留 PR：#223 修复后派 codex 复审；#218 派 agy 复审；#221 修复中（aiproxy）；#219 待修复（E4 槽位忙）；#224 待审查；#109 待 main 转绿后 rebase。
- **20:00 M3 开拆**：#342 PLAN-M3 交付 PR #435，M3 拆为 92 项（#343–#434，80.25 人日），首批 15 项无未完成依赖。B0 批准方向并补标签：type:test 为 review/self、其余 review/cross；effort/high 功能任务改 pool/any 分担到三池；全部改为 ready，按依赖派发。
- **20:13 巡检**：**#223 MAIN-RED-2 已合并**，main 全量检查重跑中。dispatch.sh 正常（#133、#143、#146、#164 运行，#136/#137/#138/#147 等待审查）。遗留 PR：#221 复审（agy）、#224 审查（codex）、#218 修复（E3/aiproxy）；#219 修复与 #109 rebase 等 E4 槽位空出（dispatch #164 占用）。
- **20:45 巡检**：#223 合并后 main 只剩 `cordis-catalog.spec.ts` 失败，开 #234 MAIN-RED-3（ready + critical-path，交 dispatch.sh 优先派）。遗留 PR：#218 修复后复审（agy）、#221 再修（E3/codex）；#224、#219 待修与 #109 rebase 等 E5/E4 槽位。dispatch.sh 运行 #133、#136、#146 修复与 #153。
- **21:13 巡检**：**#218 TOOL-GENa 已合并**。B0 已批准 #236 MAIN-RED-3 的 workflow 改动（脚本流程中）。dispatch.sh 运行 #121 TOOL-GENb、#154 TSK-3b、#153 修复、#122 审查，多项审查排队（名额被遗留 PR 占用）。遗留 PR：#221 复审（agy）、#224 修复（E5/codex）；#219 修复与 #109 rebase 等 E4。
- **21:45 巡检**：审查队列积压（6 项排队），pools.conf 恢复为 codex 2、aiproxy 3、agy 2；遗留 PR 只剩 #219（修复）、#224（复审，agy 手动）、#109（rebase），E4 空出后手动处理。#221 TSK-2b 已获批准待合并；#236 MAIN-RED-3 待合并；B0 批准 #241 FLW-1b 共享契约与画布 v5。
- **22:13 巡检**：#224 GEN-GOOGLEa 已合并；#221、#236 已获批准待 ci 合并。答复 #200（PR 只对自身改动负责，未改动代码的失败另开 main 修复）。dispatch.sh 运行 #134、#138 修复、#150、#200 审查等。遗留 PR 最后两项 #109（rebase）与 #219（修复）派到 E4/codex 一次处理。
- **22:45 巡检**：**#236 MAIN-RED-3 已合并**，main 全量检查重跑中；另合并 #230 PLT-ATTACHa、#237 TOOL-GENc。#156 TSK-3c 槽位错配：授权 E5 新分支重新提交；开 #249 DISPATCH-FIX-1 修派活脚本的槽位选择（运行中）。遗留 PR：#219 修复完成后派 agy 复审；#109 rebase 后派 aiproxy 复审（ci-build 失败，复审会话核对）。ready 队列 55。
- **23:13 巡检**：Actions 运行器排队严重（28 个排队），B0 取消了 11 个排队中的 PR 桌面打包运行（非必检），根因由 #254 CI-QUEUE 修复（B0 已批准方向，E7 /changes 为 lint 问题，修复中）。#219 UI-CARDS-1b、#221 TSK-2b 已获批准，等 ci 运行器后合并。#109 FCT-1 待 E4 空出后补 tsconfig 路径（B0 已重新批准方向）。#150 解除派活脚本的阻塞状态（重新 ready）。
- **23:45 巡检**：合并 #219 UI-CARDS-1b、#243 GEN-GOOGLEb、#244 PLT-CREDc。派活脚本误判「修复尚未推送」「无可审查 PR」（#134、#150、#165），B0 手动转审查，问题并入 #249 DISPATCH-FIX-1。派活提示词新增「不在本机跑全仓检查」（共享机内存不足）。Actions 排队已回落到 3。遗留 PR：#221 与 main 冲突，派 E3/aiproxy 变基；#109 待 E4 空出补 tsconfig 路径；#254 CI-QUEUE 修复后 B0 再批准。
- **12-17 00:15 巡检**：合并 #254 CI-QUEUE、#241 FLW-1b、FREECHAT-1b，Actions 排队回落到 4。main 再次变红：#219 与 #241 合并后语义冲突（ui-cards 未覆盖 M2 新节点），开 #260 MAIN-RED-4；为防复发开 #262 DISPATCH-FIX-2（合并前要求 PR 基于最新 main 通过 ci）。DOC-1b #190 裁定 basis 过期只查直接依据。遗留 PR：#109 补路径并变基（E4/codex）、#221 再次变基（E3/aiproxy）。ready 48。
- **00:45 巡检**：#260 MAIN-RED-4 的 PR #263 已开、ci 成功，B0 手动派 agy 审查以尽快恢复 main。#109、#221、#238 均已批准或待复审，ci 失败全部来自 main，等 #263 合并后变基。#139 PLT-ATTACHb 裁定：统一 mediaStore 引用，音频直传另开 #264（triage，待产品负责人定优先级）。dispatch.sh 正常。
- **01:15 巡检**：**#263 MAIN-RED-4 已合并**，main 全量检查重跑中；#238 TOOL-GENb 已合并。遗留 PR #109、#221 再次与 main 冲突，派 E4/codex、E3/aiproxy 变基，推送后自动派复审（#109→agy、#221→codex）。
- **01:45 巡检**：**#221 TSK-2b 已合并**。#109 FCT-1 已获 E1 批准，等 ci 后由 auto-merge 合并（遗留 PR 只剩这一个）。main 全量检查因合并频繁在 #254 后每次都被下一次取消，00:18 之后没有完成的运行；以 02:53 UTC 定时运行作为 main 状态信号。ready 44。
- **02:15 检查**：派活脚本吞吐几乎停住（只有 1 个任务在跑）。原因：E1 被残留 2.5 天的测试进程占用，9 个指定 E1 审查的任务全部排队；ready 44 个中只有 1 个依赖已满足。B0 清理残留进程，E1 审查恢复；开 #270 DISPATCH-FIX-3（审查不绑定槽位、审查人轮转、残留进程提醒），已派 E3/codex。合并 #256 UI-CANVAS-4d、#257 GEN-GOOGLEd。
- **02:45 巡检**：派活脚本只有 3 个会话在跑，8 个审查排在 E1。B0 把其中 4 个（#249、#262、#178、#190）标为 manual，在只读克隆 P1–P3、P5 手动派审查（aiproxy 3、codex 1），等 #270 修复。#109 已获批准，ci 失败为 workspace-changes 测试超时（与本 PR 无关），已重跑并开 FLAKY 任务。
- **03:15 巡检**：派活脚本恢复满并发（8 个会话）；#250 DISPATCH-FIX-1 已合并，手动审查的 #265、#266、#258 给出 /changes，已转修复。#109 的 workspace-changes 超时重跑仍失败，第三次重跑中；若仍失败等 #271 FLAKY-1（运行中）。产品负责人决定 #264 音频直传排在 M2 之后。
- **03:45 巡检**：合并 #227 MED-3c。#270 DISPATCH-FIX-3 已开 PR #272，#271 FLAKY-1 已开 PR #274。#109 第三次重跑仍因 workspace-changes 超时失败，等 #274 合并后变基。待产品负责人决定：分级审查（低风险自审、高风险交叉审查）。
- **04:15 巡检**：产品负责人决定分级审查（review/self、review/cross）与临时目录用完即删；B0 已写入 16 §2、提示词、DECISIONS 与协作方法文档，给 65 个未完成 Issue 补审查等级（自审 26、交叉 39），开 #275（PR #276，B0 已批准 .github 方向）。清理 /tmp 中 39 个遗留临时目录。合并 #269 UI-CARDS-1c、#248 AST-1a。#272 已批准但冲突，E3 空出后自动派变基；已批准 PR 冲突无人处理的问题并入 #262。
- **04:45 巡检**：合并 #229 GEN-POOLb、#258 DOC-1b。无 b0 或 blocked Issue；4 个会话运行、3 个审查排队。#272 等 E3 空出变基，#274、#267 修复中，#109 等 #274。
- **05:15 巡检**：发现派活脚本自 12-16 19:27 起一直运行旧代码（不会自动重载），#250、#265 合并后未生效——这是今晚多次误判的原因之一。B0 已 pull P4 并在 hua-dispatch:0 重启；开 DISPATCH-FIX-4 让它自动更新。项目计划表：View 1 改名「全部任务」，发布第一条项目状态更新（On track），README 写入工程总览。
- **05:45 巡检**：#283 DISPATCH-FIX-4（派活脚本自动更新）已合并，B0 最后一次手动 pull 并重启，之后派活脚本自行更新。#274 FLAKY-1 已批准待合并，合并后 #109 变基重跑。#272 变基完成待 ci。#276 已批准方向，等交叉审查。
- **06:15 巡检**：合并 #280 DASH-1（计划表 README 每小时自动刷新）。#272 变基后 ci 通过，派 agy 确认审查；#274 已批准等 ci。
- **06:45 巡检**：**#272 DISPATCH-FIX-3 已合并**（审查不绑定槽位），派活脚本 06:15 已自动更新重启（#283 生效）。合并 #278 AST-1b。#274 已批准但 commit-check 失败，交派活脚本修复；#109 仍等 #274。#276 修复中。
- **07:15 巡检**：合并 #274 FLAKY-1、#277 GEN-POOLc、#266 UI-CANVAS-4a。发现 ready 38 个中依赖已满足的为 0，只有 2 个会话在跑：#109 FCT-1 是 M1 关键阻塞（PRE-1 → E2E-M1 依赖它），已派 E4/codex 变基并在推送后自动派复审。为填满空闲并发，提前拆 M3 模块规格任务 #285–#289（CHN、导演 preset、CMP、PLY、参考片复刻），需 B0 批准。
- **07:45 巡检**：M3 规格 PR #290 CHN、#291 DIRECTOR、#292 CMP、#293 PLY 已交，B0 批准方向（等交叉审查）。合并 #284 AST-1c。#109 已变基、ci 运行中，推送后自动派复审。#276 commit-check 失败，派活脚本处理。手动触发 main 的桌面打包（运行 50002696875），三平台此前从未同时成功。
- **08:15 巡检**：合并 #294 SPEC-REF（B0 事后通读：边界清楚，只发确认过的采样帧，不另建编译器或队列）。#109 变基后 12 个提交未签名、commit-check 失败；E4 正被派活脚本的审查会话占用（#272 后审查可用任意空闲槽位），B0 撤回刚派的会话，改为 E4 空出后自动派重新签名会话并在推送后派复审。M2 预计调整为 12-21 ~ 12-24。#186 裁定：资产工具接入 hua-general 由 #126 统一定义。
- **08:45 巡检**：合并 #293 SPEC-PLY。发现系统性问题：派活脚本合并前用 `gh pr update-branch --rebase` 同步 main，GitHub 变基后的提交没有工程师签名，commit-check 失败、PR 永远合不了并反复更新（#109 刚重新签名又被改写，另有 #276、#273、#281）。开 #298 DISPATCH-FIX-5（critical-path）：改用不改写历史的同步合并提交，commit-check 只放行经 GitHub 签名且不夹带改动的同步提交；已派 E3/codex。修复合并后由 B0 派各分支所属槽位重新签名。首个可装的 macOS 测试包已产出（运行 50002696875，arm64 与 x64 均通过冒烟），Windows 等夜间打包。
- **09:15 巡检**：#299 DISPATCH-FIX-5 已合并，派活脚本已自更新；之后的同步（#273、#291）均为 GitHub 签名的同步合并提交，commit-check 通过。7 个旧逻辑留下的未签名 PR（#109、#259、#268、#276、#281、#290、#292）已按分支所属槽位排队重新签名（同槽位串行），#109 先开始（E4）。#267 PLT-ATTACHb 被派活脚本误标 blocked 后无人接手，B0 已重新排入 E2 修复队列。
- **09:45 巡检**：合并 #291 SPEC-DIRECTOR。#109 FCT-1 已重新签名，检查全绿、CLEAN，派活脚本同步 main 后即将自动合并（M1 关键阻塞解除）；#292 同样待合并。重新签名队列继续：E6 #268、E3 #290 已开始，E2 依次 #281、#276（#276 与 main 有冲突，同一会话处理）、#259。
- **10:15 巡检**：合并 #296 AST-1e。重新签名后 #109、#281、#290、#292 已 CLEAN 且检查全绿，但派活脚本要求与最新 main 完全同步，每次同步后重跑检查期间 main 又前进，形成追赶循环（"已更新"累计 89 次），已批准 PR 合不进去。开 #301 DISPATCH-FIX-6（critical-path）：同一批准最多自动同步一次，merge-tree 无冲突即合并，语义冲突由 main 全量检查兜底；已派 E7/codex。Windows 安装包构建卡住至 90 分钟超时（两次复现），开 #300 PKG-WIN-1；macOS 两个包夜间再次成功。
- **10:45 巡检**：合并 #273 UI-CANVAS-4e。#303 DISPATCH-FIX-6 已交、CI 全绿，B0 派 P1/aiproxy 审查（E3-codex）。#302 PKG-WIN-1 实测暴露 Windows 编译失败，审查人 /changes，B0 方向批准不变。#109、#276、#281、#295 CLEAN 待合并循环修复后合入；#259 仍在重新签名队列（E2）。
- **11:15 巡检**：合并 #302 PKG-WIN-1（Windows 打包死循环修复）。#303 DISPATCH-FIX-6 审查指出同包判断会误判（回滚、根锁文件），B0 简化方向：取消同包判断，只保留"同步一次后无冲突即合并"与"同步记录超过 24 小时再同步"；已派 E7 修改，推送后自动派 E3-codex 复审。待合并循环修复后合入的已批准 PR：#109、#259、#276、#281、#290、#292、#295。
- **11:45 巡检**：合并 #303 DISPATCH-FIX-6（同一批准最多同步一次）与 #295 AST-1d。#109 FCT-1 按新规则做最后一次同步，检查通过即合并。#259、#276、#281 与 main 冲突，均属 E2 分支，排在 E2 修复队列（#157 进行中，其后 #166、#191、#275）；E2 串行是当前瓶颈。
- **12:15 巡检**：合并 #290 SPEC-CHN、#292 SPEC-CMP、#304 AST-1f、#267 PLT-ATTACHb、#259 FLW-1c（M2 流程执行起点）。#141 PLT-ATTACHd 裁定：桌面非图片附件拆出 #306，零调用只限恢复阶段。#109 重新签名改变了提交树，旧批准失效，而它是派活脚本不跟踪的遗留 PR，无人复审；B0 已派 P2/codex 复审，通过后同步一次即合并。
- **12:45 巡检**：**#109 FCT-1 已合并**（M1 关键阻塞解除），#309 PRE-1 已提交。合并 #276 DISPATCH-REVIEW-TIER（分级审查生效）、#281 DOC-1c。B0 审计 22 个 review/self 任务，以下改为 review/cross：E2E-M1b #129、E2E-M2 #204/#205、花钱审批卡 #199、运行态订阅 #176、连线槽位 #175、分组运行 #174、附件 provider 切换 #141（PR #305 需交叉审查）、PLT-CLEAN #131。
- **13:05 处置**：aiproxy 服务 12:50 起间歇 503，#141 修复、#126 PRE-1 审查（PR #309）、#169 修复连续失败。B0 临时把 pools.conf 的 aiproxy 设为 0；#126、#169 改派 agy 排队（PRE-1 为 M1 关键路径），#141 在 E1 续做。aiproxy 稳定后改回 3。
- **13:30**：产品负责人要求恢复 aiproxy，pools.conf 改回 codex 2、aiproxy 3、agy 2；#126 PRE-1 审查改回 aiproxy 立即开跑。今日已合并 43 个 PR；M1 42/46、M2 42/75，总体约 40%。
- **13:45 巡检**：合并 #268 UI-CANVAS-3b。花钱策略 POL 链（#161→#162→#163）尚未开工，原因是 POL-1a 依赖 #157 UI-MODELSa（PR #297，已批准但冲突且 CI 失败，E2 修复中）；#157 加 critical-path。#169（PR #308）修复因改派后用旧会话 ID 恢复失败，B0 已在 E5 开新会话修 CI；开 #312 DISPATCH-FIX-7（改派到不同 CLI 时不复用会话 ID）。#309 PRE-1 审查要求修改且有冲突。
- **14:15 巡检**：合并 #307 FLW-1d（流程组执行）。发现 E1 被 #141 的未提交现场占住（12:54 续做会话又遇 503 中断），导致 #126 PRE-1（M1 关键路径）的修复排在 E1 无法开始；B0 改用 agy 在 E1 续做 #141，要求结束时工作区干净，之后派活脚本接着跑 #126。#312 DISPATCH-FIX-7 已提交 PR #313（自审）。
- **14:45 巡检**：合并 #311 DOC-1d、#310 UI-CARDS-2b、#313 DISPATCH-FIX-7。#141 已在 E1 续做完成并推送（PR #305 待 E4-codex 复审）。发现 B0 的 launch.sh、review.sh 会话结束后用 `sleep 1800` 保留窗口，窗口工作目录仍在槽位内，派活脚本把槽位当成占用，#126 PRE-1 因此在 E1 空等约 30 分钟；已改为先 `cd ~` 再保留窗口，并清理所有已结束的窗口，#126 修复已开始。DASH-2 已提交 PR #318（自审）。
- **15:15 巡检**：合并 #308 FLW-2a。aiproxy 14:40 起又返回 502（上游不可用），#126 PRE-1 审查、#141、#168 连续失败；按产品负责人要求不改 pools.conf，只把关键任务改派：#126 改 codex（M1 关键路径）、#141 改 agy。POL-1a #161 已开工（codex）。#300 PKG-WIN-1 重新打开：#302 合并时 Windows 仍失败（GNU tar 把 D: 当远程主机），已在 E5/codex 修复。main 最新打包运行 50073766891 进行中。
- **15:45 巡检**：合并 #297 UI-MODELSa（用量记录，解锁 POL 链），POL-1a 已提交 PR #323；PKG-WIN-1 修复已提交 PR #322。#305 PLT-ATTACHd 已获交叉批准待合并。#126 PRE-1 审查一直排在被占用的 E5，B0 改用 P1/codex 手动派审查 PR #309（之后冲突由 E1 处理）。aiproxy 仍持续 502，新派到它的审查全部失败，已请产品负责人决定是否暂停。
- **16:15 巡检**：合并 #305 PLT-ATTACHd（M1）、#323 POL-1a、#319 DOC-1e、#316 UI-CANVAS-3c。#309 PRE-1 已获 E3-codex 批准，与 main 有冲突，修复排在 E1（当前 E1 在做 #306，完成后接着做）。aiproxy 15:35 后基本恢复。
- **16:45 巡检**：合并 #315 FLW-1e。#309 PRE-1 已批准且 CLEAN，等派活脚本最后同步后合并。#318 DASH-2 自审通过、检查全绿却一直未合并：auto-merge 要求 PR 的 Reviewed-by 写某位工程师（自审由 Issue 的 review/self 标签判定），写 self 会被跳过；B0 手动派发时提示词写错，已把 #318、#326 的 Reviewed-by 改正。#194 DOC-1f 因 GitHub 创建 PR 返回 500 卡住，B0 代建 PR #326。
- **17:15 巡检**：**#309 PRE-1 已合并**，E2E-M1b #129 已开工（M1 43/48，剩 #129、#130、#131、#300、#317）。合并 #321、#325。#322 PKG-WIN-1 三平台打包成功并获批准待合并，合并后 B0 自动触发一次 main 三平台打包。M2 54/75。
- **17:20 裁定 #129**：E2E-M1b 核对发现三处 M1 产品缺口：Agent 不能新建生图节点、`generate_image` 结果不回写画布节点、画布无手动新建生图节点入口。拆出 #327 TOOL-CNVb、#328 TOOL-GENd（改经 flows.run，复用 FLW 唯一回写路径）、#329 UI-CANVAS-5（参考 mina CanvasAddMenu），均为 M1 critical-path；#129 依赖这三项。第 1 步沿用 configureByok。M1 预计 12-20 ~ 12-21。
- **17:45 巡检**：合并 #322 PKG-WIN-1（三平台打包修好）、#324 UI-MODELSb（模型目录与 BYOK 表单）、#314 UI-CANVAS-3e。M1 缺口三项进展快：#331 TOOL-CNVb、#332 TOOL-GENd 已批准待合并，#334 UI-CANVAS-5 审查中。#129 改用依赖关系暂停（去掉 b0，标 ready，依赖 #327–#329），避免派活脚本反复提醒。main 三平台打包运行 50109812136 进行中。
- **18:15 巡检**：合并 #331 TOOL-CNVb、#326 DOC-1f、#320 FLW-2b、#330 FREECHAT-1c；#332、#334 已批准待合并。#336 POL-1b 方向已批（spend 默认拒绝已恢复），E5 复审指出双重审批与等待期间超预算两处缺陷，退回修复。#318 DASH-2 因同步合并提交需作者在最新提交后重新 /approve self，B0 派 E7 复核（#317 为 B0 手动派发，派活脚本不跟进）。main 三平台打包 50109812136 进行中。
- **18:45 巡检**：**M1 缺口三项全部合并**（#331、#332、#334），M1 48/51，剩 #129、#130、#131。#318 DASH-2 合并。codex 池因 ready 任务依赖未满足而空闲、agy 排满，B0 把 #129、#131 改派 codex，#129 已在 E5/codex 继续 PR #333。M2 59/75。三平台测试包 50109812136 全部成功（main bf1b96e4）。
- **19:15 巡检**：合并 #339 UI-CANVAS-3f、#335 UI-MODELSc；M2 61/75。#336 POL-1b 经 E5 三轮复审后批准，B0 复核方向后再批；同价改参数沿用旧审批与 preset 残留预算配置移交 #163 POL-1c。#129 E2E-M1b 第 1–6 步已写完，PR #333 转 Ready；派活脚本按 fix 误判「修复尚未推送」（已记入 #262），B0 改为 CI 完成后手动派 E3-codex 审查。aiproxy 偶发 50x，自动重试可恢复。
- **19:45 巡检**：合并 #337 FLW-2c；M2 62/75。**派活空转**：11 个 ready 任务全部在等依赖（#162、#129、#130、#175 等关键节点），三个池一度全部空闲。B0 建 #342 PLAN-M3：由 codex 工程师把 M3 拆进 07 并建 draft Issue（第一批 ≥14 个无未完成依赖），B0 审查后改为 ready；已开跑（E1/codex）。清理已关闭 Issue 的残留任务记录（#134、#150、#152、#165）。#129 已获 E3 批准，等 CI；#336 已同步 main，等检查后合并。
- **20:00 M3 开拆**：#342 PLAN-M3 交付 PR #435，M3 拆为 92 项（#343–#434，80.25 人日），首批 15 项无未完成依赖。B0 批准方向并补标签：type:test 为 review/self、其余 review/cross；effort/high 功能任务改 pool/any 分担到三池；全部改为 ready，按依赖派发。
- **进度**：M0 完成（12-16 LOOP-0 验收通过）；M1 约 53%；整体约 18%（目标 12-16，12-14 上午恢复仍来得及），M1 约 35%。

## 3.5 B0 会话交接要点（2026-12-12，B0 会话从 ~/pro/hua 迁到 ~/pro/hua-mina/hua）

- 新会话按 13 §1.3「日常重启 B0」启动巡检循环。
- F1：PR #12（工具链）、PR #27（F1b Linux 开发目标）已合并；#7 保持打开，等 F3 的 mock 对话验收与 F6 的 macOS/Windows 验证。各克隆跑 `dev:desktop` 前需由管理员设置 Electron `chrome-sandbox` 的 SUID（见 PR #27 评论）。
- PR #18（F2 工作区接入）已于 12-12 合并（35ab9594），关键路径解除：F1b（#16）、F3、F6、F7a（B0）、F7d（E4）、S1 集成验证、S2 可以开始；E2 的 F7b 仍等 S3 结论。F2 审查留给 F3 的两条小问题见 PR #18 评论。
- F3（#28）：范围已定，mock 对话验收用 `llm-pi-ai` 指向本地 `dsh-llm-mock-server`，开发入口改用 hua profile，欢迎页只做最小处理（新欢迎页属于 F4）；03 §F3 完成标准已改。
- S1（PR #17）已合并：四份画布规格定稿；CNV-1 的 PR 要把 `fingerprint` 改为 `string`（与 FCT-1 一致）。
- FCT-1（PR #34）已合并；S4 运行时约定（PR #37）已合并。
- F7b `@hua/db`（PR #38）已 `/changes`：插件停用后数据库打不开（已用测试复现）；需改成 `ctx.huaDb` 服务、模块自己注册迁移、`writeSyncable` 在事务内执行、HarnessError 加 HUA_DB_* 错误码、回滚检查、定时每日备份、测试用临时库。
- 2026-12-12 17:30 巡检：已合并 #24（GEN/TSK 规格）、#39（F3 hua profile + mock BYOK，Linux 对话验收通过；#7 只剩 macOS/Windows）、#47（UI-LAYOUT 组合测试）、#49（PRE-1）。F3 留给 F4：用目录名判断 profile 要改为显式参数，跳过欢迎页的分支要删除。
- E4 的规格 #40 TOOL-CNV、#44 TOOL-GEN 已 `/changes`：错误码统一为 `HUA_*`；已答复未决项（`exec.callId`、image ContentBlock 经由 attachment 进入 tool result）。#46 UI-CARDS-1 已 `/changes`：撤销某次 Agent 调用要用 CNV 的独立授权命令，并显示「不可撤销」的状态。
- #41（F6）已答复：分支保护暂用流程约束代替，见 DECISIONS。
- 2026-12-13 巡检：已合并 #53（千节点渲染基准：全图显示时只有 24–26fps，未达到 50fps，UI-CANVAS-1 先做 LOD）。#52（F6）已 `/changes`：Actions 分钟数预算（Free 私有仓库每月 2000 分钟，macOS 按 10 倍计费），改为打包只在手动触发与 main 有新提交时运行、ci 在 job 级别取消旧运行并跳过只改文档的 PR、runner 可由仓库变量切换、新增 CI 角色环境。
- F7a（B0 的任务）已提交 PR #55（`@hua/ids` + `@hua/contracts` 的 M1 部分），已在 #51 中答复 E3，等 E3/E2 确认与 CI。全仓库类型检查在共用开发机上会因内存不足被杀，交给 CI。
- 已开 Issue #56 通知全体：push 不再跑全仓库类型检查；#52（F6 的 ci job）合并前由各人对改动的包跑 `tsc -b`。**#52 合并后更新并关闭 #56。**
- 2026-12-13 09:45 巡检：**GitHub Actions 已停止运行**（任务未启动：「recent account payments have failed or your spending limit needs to be increased」），等待产品负责人处理账单；停摆期间按 DECISIONS 用本地 commit-check 代替。#38（F7b）复审后 `/changes` 4 处：deviceId 改为持久化在 hua_meta 中、迁移前备份每个进程只做一次（避免挤掉历史备份）、测试临时目录改用 os.tmpdir、残留的 Error 改为 HuaDbError。已答复 #54（F5）：以 closure.json 为准，闭包根节点要包括 devDependencies、hua/**、脚本与测试使用的包，先提清单 PR 再删。
- 2026-12-13 仓库改为公开，Actions 恢复，F6 的预算限制已撤回（见 #52 评论）。**分工调整**：B0 只负责方向、工程走向与验收，不写实现代码；F7a 交给 E3（#55 已关闭，分支 `b0/f7a-ids-contracts` 作为起点），`verify-brand` 交给 E1，MED 规格交给 E2。
- 2026-12-14 01:45–03:13 巡检：仍基本全部 429。E2 在 01:22 有一次请求成功，复审 #73 时发现截图没有真正附上（评论只有文字）；B0 说明用 `gh pr comment --attach` 上传，已写入 12。
- 2026-12-14 00:13–01:13 巡检：仍全部 429，开发停摆约 8 小时；M0 目标 12-16 有风险。
- 2026-12-13 23:13–23:43 巡检：仍全部 429（轮流试探 E2、E3 均失败）；keepalive 改为轮流试探（之前总是唤醒 E1），B0 手动唤醒 E3 修 #80，未成功。
- 2026-12-13 22:43 巡检：429 期间 E1 有一次请求成功，**#73（F4 品牌化）已补截图并转为 Ready**，等 E2 复审（E2 仍 429）。其余三人仍限流。
- 2026-12-13 18:13–22:13 巡检：四人仍全部 429，开发停摆约 5 小时 15 分钟，等产品负责人处理代理；无新 PR、无 b0 Issue。
- 2026-12-13 17:45 巡检：**四个工程师从约 17:00 起全部被 Codex 代理返回 429，每次唤醒都立即失败，开发停摆**；main 仍红（#80 未更新），#77、#78 无法合并。属于账号/代理层面的问题，已报产品负责人。keepalive 改为四人都 429 时每 15 分钟只试探一个。
- 2026-12-13 17:15 巡检：E1、E2、E3 的回合都因共用账号 **429 Too Many Requests** 中断（不是额度用尽），#80 自 16:26 没有新提交，main 仍是红的。B0 直接通知 E3 修 #80 的 4 处 lint；keepalive 新增 `throttled` 状态，429 后每轮只唤醒一个会话。
- 2026-12-13 16:45 巡检：E3 开了 #80 修 #79，类型错误已修好，但 `ci` 继续暴露出同一文件 4 处 lint 错误（#68 遗留），已请 E3 在 #80 一起修；E4 已批准，绿了就会自动合并。main 修好之前 #77、#78 无法合并。E4 的 #74 仍是草稿（16:38 有更新）。
- 2026-12-13 16:15 巡检：**main 的 Host 类型检查从 #68 起一直失败**（canvas-yjs.spec.ts(85) 的 `targetSlot` 类型），所有 PR 的 `ci` 都被挡住；开 #79 请 E3 先修。#77 被 E4 退回（布局没从包围盒右侧开始）。#78 B0 已批准，等 E2 批准和 #79。
- 2026-12-13 16:08：上线 B0 待办提醒：keepalive 每 5 分钟运行 `b0-pending.sh`，新的 B0 待办写入 `~/pro/hua-mina/.hua-logs/b0-alerts.log`，B0 会话用 Monitor 监视；keepalive 日志移到 `.hua-logs/`。第一条提醒是 #78，B0 方向复审通过（TokenResponse 的两个 const 在实现 PR 中改，不阻塞），等 E2 批准。
- 2026-12-13 15:58：E3 停下等 #43 的 b0 答复（`ctx.sessions.create` 先持久化空 Session，没有删除输家的 API）。B0 采用 E3 的顺序：先生成候选 id → `bindSession` → 用 boundId 创建或打开 Session；已通知 E3 继续 UI-LAYOUT。
- 2026-12-13 15:46 巡检：#78 E2 也 `/changes`（`user_code` 格式、`verify_url` 说明、`expires_in` 用 const）；B0 协调：`expires_in` 不用 const（响应字段要兼容），其余同意，E1 一轮改完。#77（CNV-2）等 E4 审查。四人都在工作，无新合并。
- 2026-12-13 15:40 巡检：新 PR #78（CLD-0 OpenAPI）B0 `/changes`：响应 schema 不能用 `additionalProperties: false`，`tier` 不能用 const，旧客户端必须兼容云端新增字段（Mac 无自动更新）；#69 细节已答复（`X-Hua-Device-Id` 用 hua_meta 的 deviceId 等）。#77（CNV-2 文本节点，审查 E4）已提交。#73 F4 E2 已确认截图即可，等 E1 补截图。E2 删包 287 个改动，未提交。
- 2026-12-13 15:15：回答 #75（TOOL-M0）：CNV 加 Host 内部的 `canvasForSession`，`apply` 返回 `{ seq, created: tempId→NodeId }`，省略 frame 时由 CNV 自动布局。#73（F4）被 E1 转为草稿，等 #61 的决定，E1 还没看到答复（已在 #73 重新指明）；E1 已开始 CLD-0（OpenAPI）。E2 删包、E3 CNV-2、E4 TOOL-M0 进行中。
- 2026-12-13 14:55：回答 #61（F4）：不录屏、不用真实模型，mock 模式加 `--disable-gpu` 截图即可。E2 删包进行中（272 个改动），E3 在做 CNV-2 文本节点操作，E4 在做 TOOL-M0，#74（F7d）为草稿。
- 2026-12-13 14:50 巡检：#66（MED 规格）已自动合并，M1 规格全部完成。回答 #43：CNV 加 Host 内部的 `bindSession`（比较后写入），UI-LAYOUT 的 `ensureMainSession` 作为首条消息唯一的 Remote 命令。#73（F4）被要求 GIF，B0 裁定开发阶段改为截图（已写入 12）。#74（F7d）为草稿。
- 2026-12-13 14:45：**自动合并了 #52（F6 CI）、#68（CNV-1）、#71（F7c）**；#66（MED 规格）已批准，即将合并。四个基础库全部完成。新提交 #73（F4 品牌化，审查 E2）、#74（F7d 样板，审查 E3）。E2 开始删包（F5），E3 开始 UI-LAYOUT，E4 开始 TOOL-M0。keepalive 第一次督促（E3）成功。#56 已关闭。
- 2026-12-13 14:20 巡检：**F7c 已提交 #71**（E2，`@hua/test-support`），审查人从 E1 改为 E4（F7d 是第一个使用方）。#52 被 E2 第四次退回，理由是 `hua-full-checks` 排除了一个测试文件；B0 判定为不阻塞的建议（全量检查不挡合并），请 E2 直接批准，由 E1 在后续 PR 修正。#68、#66 等作者修改。四人都在长回合中（4 小时以上），E4 的 F7d 仍未提交。
- 2026-12-13 14:00 巡检：#52 改为快速 ci（PR 上 12 分钟，全量放到 `hua-full-checks`），B0 已批准，等 E2 批准后自动合并。**#68 CNV-1 已提交**（E3，+1205 行），审查人 E4 发现恢复时跳过损坏更新会导致压缩丢数据，已退回。#66 MED 规格缺三张表的 `created_at`/`updated_at`，E3 第二次退回。E1 已清理 E1-review-38；E3 的 /tmp/hua-review-pr40 还在。
- 2026-12-13 13:30：**M0 加小闭环**（03 §1.5，05 #13）：画布（E3 CNV-M0、E4 TOOL-M0）与云端（E1 CLD-0：`cloud/api` 身份模块 + 浏览器授权登录 + `@hua/account`）各打通一条最小链路；M0 目标改为 12-16。
- 2026-12-13 13:15 巡检：无新合并。#52 E2 已按 B0 方向退回，等 E1 改成快速 ci 加 `hua-full-checks`；#66 等 E3 审查。ADR-0002、0003 已定稿（0c95222c）。四人都在长回合中，keepalive 未触发。
- 2026-12-13 13:05 巡检：#60 已自动合并（F5 清单）。#52 B0 `/changes`：PR 的 ci 全量测试要 40 分钟以上，改为只跑与改动相关的测试，全量测试、快照、Electron 冒烟放到 push main 与夜间的 `hua-full-checks`。#66 不需要 B0 批准，等 E3 审查。F7c 改派撤回，仍由 E2 完成（已开始）。E3 已开始 CNV-1。E4 的 F7d 约 3 小时没有提交，已督促开 Draft PR。E1、E3、E4 都在超过 3 小时的长回合中。
- 2026-12-13 12:50 巡检：E1 是审查瓶颈（#60、#66 的审查人，#52 的作者，同时在长回合中做 F4）。#60：B0 在最新 main 上重跑闭包，31 个待删包不变，改为记录上的审查人并批准，交给自动合并；约定 `closure.json` 是快照，删包 PR 在当时的 main 上重新生成。#66（MED 规格，M1 最后一份）审查人改为 E3（CNV 是媒体库的主要使用方）；方向抽查与 S2/S4 决定、`@hua/db`、`HUA_MEDIA_*` 一致。#52 等 E1 修 ci 并发问题。
- 2026-12-13 12:40：**#59（F7a）由 auto-merge 合并**（7d1e30e5），M0 的共享基础库只剩 F7c；CNV-1、GEN-1 的依赖已就绪，已通知 E3 开始 CNV-1。auto-merge 修复：main 刚更新时可合并状态为 UNKNOWN，重查一次。
- 2026-12-13 12:35：合并提速上线（#65）：`auto-merge.sh` 由 keepalive 每轮运行，trailer 由钩子自动补齐，提交后打印待办。#59 的审查人 E4 已审完，唯一阻塞项（README 兼容规则）已补；E4 在长回合中，B0 改为记录上的审查人并确认，交给自动合并。F7c 改由 E4 从 F7d 中提取（E2 专注 MED → GEN-1 → TSK）。#52 被 E2 退回（ci 并发问题），#60 等 E1 复审。清理通知 #64 未执行。
- 2026-12-13 12:15 巡检：#44 已合并（TOOL-GEN 规格）。#52 卡在 `ci` 被取消：PR 的 `edited` 事件进入了同一个 job 级 concurrency 组，取消了正在跑的 ci；已请 E1 让 `edited` 不进入该组，B0 先重跑了一次。#59 重基后两个提交缺少 `Task:` trailer，E3 修复后由 E4 合并。#60 等 E1 复审半小时，已督促。清理通知 #64 已发（E1-review-38、/tmp/hua-review-pr40 还没清理）。四人都在工作。
- 2026-12-13 11:46 巡检：#44 检查已全部通过、两方都已批准，等 E2 合并（已在 PR 中督促）。#59 被 E4 以 README 的一句提醒退回，已说明按 #63 这属于建议，E3 补上后 E4 直接合并。#52 的 ci 在跑；#60 已按最新 main 重新生成清单，等 E1 复审。keepalive 在运行，四人都在工作。
- 2026-12-13 11:40：**按 AI 速度重排**（00 §4）：M0 目标 12-15，M1「画一只猫」12-20，M2 01-03，M3 与 M4 01-17，M5 内测 02-05 前。**开发阶段提速规则**见 12（审查一轮、批准后追加推送不需要重新批准、B0 只批准 ADR/契约/核心层/.github、规格随实现 PR 提交）。`hua-keepalive` tmux 会话常驻督促空闲工程师。
- 2026-12-13 11:20 巡检：**#38（F7b `@hua/db`）已合并**（6d15e684）。F7a（#59）是 CNV-1、GEN-1 唯一的前置依赖，已请审查人 E4 优先审完。#44 有新提交，B0 已重新批准，审查人 E2 也已批准，等合并。#52 E1 在修 lint（`bbe35662`），CI 在跑。#60 已补第二轮候选，等 E1 复审。四人都在工作。
- 2026-12-13 10:50 巡检：#40、#46 已由审查人 E3 合并。B0 批准了 #52 的方向，但合并前要先修掉 main 上已有的 6 个 lint 错误（来自 #39、#47），让 `ci` 变绿，否则合并后所有 PR 都会红；B0 批准了 #59（F7a，审查人 E4），要求 README 写明「读取时拒绝未知字段，新增字段必须和读取兼容一起设计」；对 #60（F5 清单）同意第一轮删 31 个包，要求在 trim-log 中登记第二轮候选（非 Hua 的 bundle、DeepSeek 账号相关包），放在 M1 之后。#38 审查人 E1 已批准，等合并。#44 等 E2 复审。四人都在工作。
- 2026-12-13 10:20 巡检：互审流程已运转。#40、#44、#46 已按意见修改，B0 已批准方向（#40 的审查人 E3 已批准，等合并；#44 等 E2、#46 等 E3 复审后合并；CNV-2 要把 `undoAgentCall`、`canUndoAgentCall` 加进 CNV 规格）。#52 的审查人 E2 已 `/changes`（CI 角色、job 级 concurrency 等），E1 在改。#38 等 E2 推送 4 处修改，审查人为 E1。四人都在工作。
- S4（PR #26）已合并：随包分发 LGPL shared 构建，已写入 DECISIONS 与 08 C4。
- S5（PR #29、#32）已合并：任务通知以 gen_tasks 加投递收据为准，幂等键写在消息 source 中；已写入 DECISIONS 与 08 C7，TSK 需补 `status_version` 与 `gen_task_deliveries`（已在 #24 评论）。
- S3（PR #20）已合并：Kysely 只编译 SQL、毫秒时间，已写入 DECISIONS、08 C1、B2 §5.1；E2 可以开始 F7b。
- SPEC-M1 GEN/TSK（PR #24）：GEN 通过；TSK 已 `/changes`（结果地址需持久化、同步模式路径、迁移表、调度参数做成 Config，加上 S5 的 status_version 与投递收据表）。
- S2（PR #23）已合并：WebResourceRoute + dsh-app 同源转发注入 Cookie，已写入 DECISIONS。
- 已合并的登记分支与 F1 分支已从远程删除。
- review-gate 只识别**以** `/approve` 开头的评论：审查意见与 `/approve` 分成两条评论发。
- B0 的提交目前不签名（B0 直接推送 `main`，不经过 commit-check）；engineers.yml 中 B0 的 signing_key 为空。

## 4. 等待产品负责人的事

- 云端开发资源已就绪（PG、Redis、对象存储，见 ACCESS）。模型开发阶段用 mock，不需要 key。
- D5 会员档位与价格、D6 云厂商（见 11）。
- staging 上线前：更换已在聊天中出现过的 PG、Redis、对象存储密码。

## 5. 本周的重要决定

见 [DECISIONS.md](DECISIONS.md) 与 ADR 0001–0014。
