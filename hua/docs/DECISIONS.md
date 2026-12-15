# DECISIONS：小的技术决定

> 一行一条，按日期倒序。不可轻易回退的决定写 ADR（`adr/`），需要产品负责人拍板的写在 [11](11-decisions.md)。
> 群聊或会议中得出的结论，24 小时内记到这里。

| 日期 | 决定 | 原因 | 谁定的 |
|---|---|---|---|
| 2026-12-12 | 媒体路由使用 webserver 的 `WebResourceRoute`；Desktop 渲染进程用 `dsh-app://app/hua/media/<id>` 同源 URL，由主进程转发并注入 Cookie 完成认证，URL 中不带令牌；派生资源的 ETag 与 URL 带生成规则版本 | S2（PR #23）：`<img>`、`<video>` 请求不能带自定义请求头 | B0 |
| 2026-12-12 | 任务完成后唤醒 Agent：以 `gen_tasks` 加 `gen_task_deliveries` 投递收据（租约领取）为事实来源，`hua/task/settled` 与 jobs 事件只用于即时唤醒；幂等键 `(taskId, statusVersion)` 写在消息 `source` 的 `hua-task-notice` kind 中（声明合并 `MessageSourceMap`），不写进正文；`resolveAgent()` 恢复，idle 用 `followup()`、运行中用 `inject()`，flush 未确认时标为 unknown，下次核对 Session 日志后再处理 | S5（PR #29）：harness 的 jobs 事件只在内存中，Session 与 hua.db 没有共同事务 | B0 |
| 2026-12-12 | ffmpeg 随安装包分发固定版本的 LGPL shared 构建；`ctx.ffmpeg` 的路径由 Config 显式给出（打包态用 `resourcesPath`，开发态用 `.desktop-build` 缓存），不回退到系统 PATH，找不到时报 `HUA_FFMPEG_UNAVAILABLE`；正式构建由 E1 在 F6 中从固定源码提交构建 | S4（PR #26）：离线可用、版本随应用一起发布与回滚；回退到系统 ffmpeg 会让许可证与行为不可控 | B0 |
| 2026-12-12 | 本地 SQLite 查询层用 Kysely（只编译 SQL，`DatabaseSync` 同步执行）；业务时间统一为 UTC 毫秒整数 | S3（PR #20）：drizzle 0.45.4 没有 `node:sqlite` 驱动，`sqlite-proxy` 的事务只能是 Promise，与 B2 的同步写事务冲突 | B0 |
| 2026-12-12 | B0 以每 30 分钟一次的 `/loop` 巡检循环工作；只审查非草稿 PR；机械冲突由 B0 本地 squash 后关闭 PR；工程师与 B0 只经 PR、Issue 沟通 | 工程师是 Codex 会话，B0 无法直接发消息；减少产品负责人传话 | 产品负责人 |
| 2026-12-12 | 只有 B0 合并 PR；入职登记任务 ID 为 `ONB-<角色>`；统一标签与里程碑 M0–M5 | 当前套餐无法开启分支保护；四人各自起了不同的登记任务名 | B0 |
| 2026-12-12 | macOS、Windows 验证用 GitHub 托管 runner，只在手动、每晚和桌面打包相关 PR 上运行；每个 PR 只跑 Linux | 没有专用测试机；节省 Actions 分钟数 | B0 |
| 2026-12-12 | AI 编程会话通过各克隆的 `.claude/settings.local.json` 中的 `env` 隔离数据目录与端口 | 会话的每条命令都在新 shell 中执行，`source` 不会保留 | B0 |
| 2026-12-12 | 开发阶段只用 mock 模型（对话、生图、生视频），默认 `HUA_MODEL_MODE=mock`；灰度时由产品负责人用真实 key 测试 | 控制成本、测试稳定可重复 | 产品负责人 |
| 2026-12-12 | 环境文件放在 `~/pro/hua-mina/.hua-env/`（700/600），云端开发资源用 Sealos 杭州 | 所有工程都在这台服务器上 | 产品负责人 |
| 2026-12-12 | 共用开发机上每人用 `hua/scripts/engineer-env.sh <角色>` 隔离 `DSH_HOME`、`HUA_HOME` 与端口段（B0 30xx、E1 31xx … E4 34xx） | 四人共用同一系统用户，避免数据互相覆盖、端口冲突 | B0 |
| 2026-12-12 | mina 参考代码直接存放在 `reference/mina/`（2026-12-11 确定版本），不使用子模块，不关联 mina 的 GitHub | 产品负责人要求不操作 mina 仓库；工程师克隆一个仓库即可阅读 | 产品负责人 |
| 2026-12-12 | 根目录 `AGENTS.md` 顶部增加 hua 说明；流程规则以 `hua/AGENTS.md` 为准 | AI 编程助手会自动读取根目录的 `CLAUDE.md`（指向 `AGENTS.md`），避免套用 harness 的流程规则 | B0 |
| 2026-12-12 | 私有仓库无法开启 main 分支保护（需 GitHub Pro）。在升级前：只有 B0 合并，合并前必须核对 `ci`、`commit-check`、`review-gate` 三项检查通过；F6 的完成标准相应调整。升级后由 B0 开启保护规则 | 接口返回 403，要求升级 Pro；流程约束先代替分支保护 | B0（是否升级由产品负责人决定） |
| 2026-12-13 | 开发阶段 push 时不跑全仓库类型检查（删除 lefthook 的 pre-push typecheck），由 CI 负责；本地只跑与改动相关的聚焦测试与包级类型检查 | 全仓库类型检查在共用开发机上耗时约 2.5 分钟且会因内存不足被杀，拖慢四名工程师 | 产品负责人 |
| 2026-12-13 | GitHub Actions 因账号付款或支出上限问题停止运行期间，B0 在本地运行 `hua/scripts/check-commits.mjs` 代替 commit-check，人工核对 `/approve` 代替 review-gate，并在合并提交中注明；Actions 恢复后重新以 CI 为准 | 检查无法运行，又不能让所有 PR 停住 | B0 |
| 2026-12-13 | B0 只负责大方向、工程走向与「是否实现」的验收，不承担实现任务、不写实现代码；F7a 交给 E3，`verify-brand` 交给 E1，MED 规格交给 E2。代码审查以规格符合度、架构边界、验收证据为主，细节由工程师负责 | 产品负责人决定 | 产品负责人 |
| 2026-12-13 | 仓库改为公开：GitHub Actions 标准 runner 不再受分钟数限制，F6 的预算限制取消 | 私有仓库免费额度不够，Actions 已因账单停止 | 产品负责人 |
| 2026-12-13 | 合并交给工程师：每个 PR 由一名非作者工程师审查（默认 E1↔E2、E3↔E4），检查全部通过后由审查人 squash 合并。B0 只审方向性路径（模块规格、工程块文档、ADR、共享契约、核心层、云端 API、.github），不合并、不审代码细节；巡检改为看方向、进度与卡住的工作 | 提高效率，B0 不成为瓶颈 | 产品负责人 |
| 2026-12-13 | B0 用 `hua/scripts/notify-engineer.sh`（tmux send-keys）直接给工程师的 Codex 会话发通知与督促；只发给空闲会话；事项与结论仍记在 PR/Issue 中 | Codex 会话做完一轮就停下，只靠 GitHub 时工程师长时间不工作 | 产品负责人 |
| 2026-12-13 | 排期按 AI 工程师的实测速度重排：M0 12-15、M1 12-20、M2 01-03、M3 与 M4 01-17、M5 内测 02-05 前（00 §4）；每个里程碑结束时按实测速度修正 | 4 个 AI 工程师两天完成原计划约 20 人日；人类工时估算会让节奏过慢 | 产品负责人 |
| 2026-12-13 | 开发阶段提速：审查只做一轮，只有正确性缺陷、契约或方向不符、安全问题才 `/changes`；批准后的追加推送不需要重新批准（review-gate 已改）；B0 批准范围去掉模块规格与工程块文档（改为事后通读）；后续规格随第一个实现 PR 一起提交；合并只需要 commit-check、review-gate、Linux `ci`；分支以当天合并为目标，去掉 WIP 与行数上限 | 过度检查和多轮往返是当前最大的等待来源 | 产品负责人 |
| 2026-12-13 | `notify-engineer.sh keepalive` 在独立 tmux 会话 `hua-keepalive` 中常驻，空闲两次检查（约 5–10 分钟）即督促，15 分钟冷却 | Codex 做完一轮就停；30 分钟一次的巡检会让工程师平均空等 15 分钟 | B0 |
| 2026-12-13 | 不申请签名证书，公开发布也不签名；发布可能只发 Windows 版，macOS 版由用户自行信任运行；Windows 用 electron-updater 自动更新（不校验发布者），macOS 只提示新版本并打开下载页（11 §2.3） | 省去证书费用与审核周期，不挡发布 | 产品负责人 |
| 2026-12-13 | 自己产生的垃圾自己清理：审查用的 worktree 建在自己目录下，PR 合并或关闭后删除；删掉已合并的本地分支，停掉自己的后台进程（15 §2.1）。仓库开启 `delete_branch_on_merge`，合并后自动删除远程分支 | E1 审 #38 的 worktree 留在 `hua-mina/` 根目录（341 MB），E3 审 #40 的留在 `/tmp`；共用机器的磁盘与内存有限 | 产品负责人 |
| 2026-12-13 | 合并提速：审查人批准晚于最新提交且检查全部通过的 PR 由 `auto-merge.sh` 自动 squash 合并（keepalive 每轮运行）；`prepare-commit-msg` 钩子按分支名自动补 Task/Engineer trailer；`post-commit` 钩子与 `inbox.sh` 打印待审查、待合并、被退回的 PR | 10:30–12:20 只合并 3 个 PR：已批准的 PR 等人合并 40 分钟、trailer 漏写、工程师一个回合连续工作 2 小时以上看不到审查请求 | 产品负责人 |
| 2026-12-13 | F7c `@hua/test-support` 由 E2 改为 E4，从 F7d 样板的测试装配中提取 | M1 关键路径（MED → GEN → TSK）全在 E2；F7d 做完时测试装配已经成形 | B0 |
| 2026-12-13 | 撤回「F7c 改由 E4 负责」：E2 已在 MED 规格审查期间开始 F7c，保持由 E2 完成；E4 专注 F7d | E4 的 F7d 还没提交，E2 在等审查期间正好有空 | B0 |
| 2026-12-13 | PR 的 `ci` 只跑与改动相关的测试（`vitest --changed`），目标 15 分钟以内；全量测试、快照回放、Electron 冒烟放到 push main 与夜间的 `hua-full-checks`，不挡合并 | `ci` 跑全量测试需要 40 分钟以上，会成为自动合并和整个团队的瓶颈 | B0 |
| 2026-12-13 | M0 以小闭环收尾（03 §1.5）：Agent 在画布上放文本节点并持久化；桌面端通过浏览器授权登录开发环境云端（`cloud/api` 身份模块）；断网时本地照常。不加人手：E1 做 CLD-0，E3 做画布最小切片，E4 做 `canvas_add_nodes`；M0 目标顺延到 12-16 | 产品负责人希望画布与云端尽快开始 | 产品负责人 |
| 2026-12-14 | B0 可以给正在工作的工程师会话排队发消息（`notify-engineer.sh` 对 busy 会话按 Tab 排队，当前回合结束后处理）；keepalive 的通用督促仍只发给空闲会话 | 工程师常在 1–2 小时的长回合中，审查请求和解除阻塞的消息只能等到回合结束 | 产品负责人 |
| 2026-12-14 | CLD-0 的开发环境由 B0 配置：在 Sealos 开发 PG 上为 E1 建应用角色 `hua_e1_app` 与库 `hua_dev_e1`（非管理员），Redis 用 1 号库，JWT 密钥随机生成，均写入 `.hua-env/E1.env`；E1 不加载 `cloud-dev.env` | 云端 API 不能以管理员身份连接数据库；E1 在 #69 报告缺少环境项而阻塞 | 产品负责人 |
| 2026-12-14 | 暂不中断工程师正在进行的回合（即使回合超过数小时或偏离方向）；B0 只用排队消息与 PR/Issue 评论纠正方向 | 产品负责人决定 | 产品负责人 |
| 2026-12-14 | MED-1（媒体库）由 E1 改为 E3；MED-2 仍由 E1 | E1 在做 CLD-0 桌面端与 #84，MED-1 未开工；它与 GEN-1 一起挡着 TSK-1（M1 关键路径）；E3 的 M0 画布工作已提交、空闲，且熟悉 `@hua/db` | B0 |
| 2026-12-14 | TSK-1 改由 E3 负责，E2 审查；TSK-2 仍归 E2（#107） | E2 同时在做 GEN-1（#104）与 F5（#101），E3 完成 UI-CANVAS-2 后空闲，TSK-1 是 M1 关键路径，E3 做过 MED-1 熟悉入库 | B0 |
| 2026-12-15 | 暂停开发两天：停 B0 巡检与 hua-keepalive，工程师会话保留；恢复时按 13 §1.3 与 15 §4.4 重启 | 产品负责人决定（持续 429 限流期间） | 产品负责人 |
| 2026-12-15 | 现有工程师会话只收尾不开新任务，收尾后换新的工程师会话接替 E1–E4 | 当前 Codex 额度将用尽，产品负责人换额度 | 产品负责人 |
