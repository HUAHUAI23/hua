# 07 · Backlog（M0–M3）

> 卡片编号与看板一致。估时以人日计，2026-12-28 起新任务的 Issue 以小时计（实测见 [00 §4](00-master-plan.md)，本表的 1 人日约合 1–1.5 小时）。M0–M2 的依赖任务完成或已有 fake 后，卡片才能进入 Ready。
> M3 按 [派发规则 §3](16-task-dispatch.md#3-任务-issue) 在依赖合并后派发。使用 fake 的任务须等提供该 fake 的接口 PR 合并。

## M0 地基（W1–W2）

| ID | 任务 | 负责 | 估时 | 依赖 |
|---|---|---|---|---|
| F0 | 决策闭环（见 11：D2、D4、D5、D6） | 负责人 + 产品 | — | — |
| F0.5 | **开工前**：以本地快照为基线建立仓库 `hua`（已完成）；迁入设计文档（已完成）；放入 `.github/` 规范文件；推送到 GitHub | 负责人 | 1 | 产品负责人创建远程仓库 |
| F1 | 工具链统一（Node ^24.22.3）、三平台基线报告 | E1 | 1.5 | F0.5 |
| F2 | `hua/` 接入 pnpm、tsconfig、tsdown、lint；hello 插件（Host 与 Client） | E1 | 2 | F1 |
| F3 | `hua-base` bundle、hua profile、停用 7 个 DeepSeek 插件、BYOK 对话 | E1 | 1.5 | F2 |
| F4 | 桌面壳品牌化（`brand.json`、窗口、图标、关于页、更新端点）；`verify-brand` 脚本由负责人编写 | E1 + 负责人 | 3 | F3 |
| F5 | 第一轮瘦身（78 个包 + python、website 等） | E2 | 1 | F2 |
| F6 | CI、分支保护、夜间未签名包 | E1 | 2 | F2 |
| F7a | `@hua/ids`、`@hua/contracts`（从 mina contracts 移植并裁剪） | E3 | 2 | F2 |
| F7b | `@hua/db` | E2 | 2 | S3 |
| F7c | `@hua/test-support` | E2 | 1 | F7b |
| F7d | 样板能力 `sample-notes`（端到端） | E4 | 3 | F2 |
| F8 | 文档迁入、`AGENTS.md`、`STATUS.md`、`DECISIONS.md`、`ACCESS.md`、Issue 与看板（按 12、13） | 负责人 | 2 | F1 |
| S1 | Spike：画布 main 面板 + Yjs 同步 + Tailwind 接入（08 的 C2、C3、C6） | E3 | 5 | F2 |
| S2 | Spike：媒体 HTTP 路由 | E2 | 1.5 | F2 |
| S3 | Spike：SQLite 选型 | E2 | 1.5 | F1 |
| S4 | Spike：ffmpeg 分发（08 的 C4） | E4 | 1 | — |
| S5 | Spike：恢复 Session 并唤醒 Agent 的 harness API（08 的 C7） | E4 | 1 | F3 |
| SPEC-M1 | 撰写 M1 模块规格：MED（负责人起草，E1 评审）；GEN、TSK（E2）；CNV、UI-LAYOUT、UI-CANVAS-1/2（E3）；FCT、TOOL-CNV、TOOL-GEN、UI-CARDS、PRE（E4） | 各负责人 | 各 1–2 | — |

## M1 垂直切片（W3–W5）

| ID | 任务 | 负责 | 估时 | 依赖 |
|---|---|---|---|---|
| MED-1 | 媒体库：导入（文件、流、URL）、sha256 去重、探测、存储布局、表 | E1 | 3 | F7b |
| MED-2 | 媒体 HTTP 路由（Range、ETag）+ 缩略图 | E1 | 2 | MED-1、S2 |
| GEN-1 | generation 定义、ModelSpec、内置目录、ConnectionSelector（BYOK）、错误码 | E2 | 4 | F7a |
| GEN-OAI | OpenAI Images 格式 adapter + HTTP fixture | E2 | 2 | GEN-1 |
| TSK-1 | 任务表、状态机、提交与下载入库、幂等、桥接 `ctx.jobs` | E3（2026-12-14 由 E2 改派） | 4 | GEN-1、MED-1 |
| TSK-2 | 启动对账与恢复 Session 后的通知（图片任务） | E2 | 2 | TSK-1 |
| CNV-1 | canvas 定义与 Yjs provider：房间、持久化（更新日志 + 快照）、校验 | E3 | 4 | F7a、F7b、S1 |
| CNV-2 | ops（增删改、连线）、撤销与 origin、fingerprint、describeChanges | E3 | 3 | CNV-1 |
| CNV-3 | Remote Controller + 同步通道 | E3 | 2 | CNV-1、S1 |
| UI-LAYOUT | 画布为主的布局（替换或扩展 ui-layout） | E3 | 3 | S1 |
| UI-CANVAS-1 | React Flow 外壳、同步、选择、撤销 | E3 | 4 | CNV-3 |
| UI-CANVAS-2 | 节点：生图、文本、上传 | E3 + 负责人 | 4 | UI-CANVAS-1、TSK-1 |
| FCT-1 | 现场事实注入（概况 + 变化） | E4 | 2 | CNV-2 |
| TOOL-CNV | `canvas_read`、`canvas_add_nodes`、`canvas_update_node` | E4 | 3 | CNV-2 |
| TOOL-GEN | `generate_image`、`media_view` | E4 | 3 | TSK-1 |
| UI-CARDS-1 | 工具卡片：节点变更卡、生图结果卡、定位到画布 | E4 | 3 | TOOL-* |
| PRE-1 | 通用 Agent preset（系统提示词、工具作用域） | E4 | 1 | TOOL-* |
| E2E-M1 | 「画一只猫」演示脚本自动化（Playwright Electron） | E1 | 3 | 全部 |
| PLT-CLEAN | 删除 `sample-notes`；评估第二轮瘦身（实验包） | E1 | 1 | E2E-M1 |

## M2 本地创作闭环（W6–W13，含春节）

| ID | 任务 | 负责 | 估时 |
|---|---|---|---|
| GEN-ARK | 火山 Ark adapter（Seedream 图片、Seedance 视频异步任务） | E2 | 4 |
| GEN-GOOGLE | Google GenAI adapter（Imagen、Veo） | E2 | 4 |
| GEN-POOL | 连接池：同一模型多个连接、按权重分流、故障切换（移植 mina 渠道池） | E2 | 3 |
| TSK-3 | 视频任务：轮询、超时、取消、大文件下载断点续传 | E2 | 3 |
| UI-MODELS | 模型与连接设置页（BYOK、连通性测试、用量页） | E2 | 4 |
| PLT-CRED | 钥匙串凭据 provider（替换 credentials-local） | E1 | 3 |
| PLT-ATTACH | attachment 扩展到视频、音频、文档（对话附件） | E1 | 4 |
| MED-3 | 尾帧、抽帧、封面（ffmpeg）；回收站与 GC | E1 | 3 |
| FLW-1 | 流程：单节点运行、flow_group DAG（A→B）、节点运行态 | E3 | 5 |
| FLW-2 | 接续：尾帧作为首帧、「跟随最新成功版本」规则 | E3 | 3 |
| UI-CANVAS-3 | 节点：生视频、分组、槽位、运行态 | E3 | 6 |
| UI-CANVAS-4 | 媒体查看器、版本选择、Agent 修改高亮、「@ 给 Agent」 | E3 | 5 |
| POL-1 | 花钱审批与预算（自主度档位、单次与会话预算） | E4 | 3 |
| AST-1 | 故事资产服务 + 工具 + 资产板 | E4 | 6 |
| DOC-1 | 文档与版本服务 + 工具 + 编辑器（剧本、分镜、文本） | E4 | 6 |
| TOOL-FLOW | `flow_run`、`flow_status`、`generate_video` | E4 | 2 |
| UI-CARDS-2 | 视频卡、资产变更卡、文档变更卡、审批卡 | E4 | 3 |
| FREECHAT-1 | 自由对话补充能力：从 mina free-chat 移植知识库（作为插件） | E4（M2 末）或顺延到 M3 | 4 |
| E2E-M2 | 「三镜头短片」演示脚本自动化 | E1 | 3 |

## M3 一句话成片

共 92 项，80.25 人日，估时包含各项的聚焦验证。依赖列使用任务 ID，各 Issue 的依赖链接可追溯到 M2 子任务和规格任务。

首批 15 项的依赖均已合并，待 B0 确认后可并行派发。

- 共享类型、提示词和风格服务（CHN-0a、CHN-2a、CHN-2c），编译器与样本（CHN-4t、CHN-4f）
- 导演（DIR-0、DIR-1），合成与媒体（CMP-0、CMP-1a、CMP-2a、CMP-4d）
- 参考片（REF-0、REF-1），工作台样本（PLY-0），验收脚本（E2E-M3a）

### CHN 链、编译器与提示词包

| ID | 任务 | 估时 | 依赖 |
|---|---|---:|---|
| CHN-0a | 固定 @ref 语法、PlanGraph 和插入回执类型 [#343](https://github.com/HUAHUAI23/hua/issues/343) | 1 | SPEC-CHN、AST-1b、FLW-1b |
| CHN-0b | 定义 CanvasService.insertPlan 与契约 fake [#357](https://github.com/HUAHUAI23/hua/issues/357) | 0.5 | CHN-0a、CNV-1、CNV-2 |
| CHN-0c | 在 Host 实现画布计划插入和重编合并 [#358](https://github.com/HUAHUAI23/hua/issues/358) | 1 | CHN-0b、FLW-1b、FLW-2c |
| CHN-1a | 定义七链目录、运行与应用契约及 fake [#359](https://github.com/HUAHUAI23/hua/issues/359) | 1 | CHN-0a、AST-1a、DOC-1a、CNV-1 |
| CHN-1b | 持久化链运行、计划和幂等占位 [#360](https://github.com/HUAHUAI23/hua/issues/360) | 1 | CHN-1a、F7b |
| CHN-1c | 接入链 job、进度、取消和重启对账 [#361](https://github.com/HUAHUAI23/hua/issues/361) | 1 | CHN-1b、TSK-2b |
| CHN-2a | 移植七链中英提示词包与构建校验 [#344](https://github.com/HUAHUAI23/hua/issues/344) | 0.75 | SPEC-CHN |
| CHN-2b | 实现提示词模块覆盖、重置和三层组装 [#362](https://github.com/HUAHUAI23/hua/issues/362) | 1 | CHN-2a、F7b |
| CHN-2c | 实现风格档案读写与修订检查 [#345](https://github.com/HUAHUAI23/hua/issues/345) | 0.75 | SPEC-CHN、F7b、DOC-1a |
| CHN-3a | 冻结链输入并记录可回放的 Session 请求 [#363](https://github.com/HUAHUAI23/hua/issues/363) | 1 | CHN-1a、CHN-2b、CHN-2c、AST-1c、DOC-1b、PLT-ATTACHd |
| CHN-3b | 接入 ctx.llm 流式执行、估价审批与用量 [#364](https://github.com/HUAHUAI23/hua/issues/364) | 1 | CHN-1c、CHN-3a、GEN-POOLc、UI-MODELSa、POL-1a、POL-1c |
| CHN-3c | 实现共享输出解析、有限修复与失败分类 [#365](https://github.com/HUAHUAI23/hua/issues/365) | 0.5 | CHN-3b |
| CHN-3d | 复核上游版本并恢复候选应用回执 [#366](https://github.com/HUAHUAI23/hua/issues/366) | 1 | CHN-1b、CHN-3a、AST-1b、DOC-1b |
| CHN-4a | 移植镜头解析、稳定引用与素材绑定 [#367](https://github.com/HUAHUAI23/hua/issues/367) | 1 | CHN-0a、CHN-4t、CHN-4f、AST-1b、AST-1c、MED-1 |
| CHN-4b | 移植槽位分配、模型回退与双语渲染 [#368](https://github.com/HUAHUAI23/hua/issues/368) | 1 | CHN-4a、GEN-1、GEN-ARKa、GEN-GOOGLEa |
| CHN-4c | 生成确定性 PlanGraph、指纹和逐镜报告 [#369](https://github.com/HUAHUAI23/hua/issues/369) | 1 | CHN-4b、CHN-0a |
| CHN-4f | 建立编译器引用与槽位回归样本 [#347](https://github.com/HUAHUAI23/hua/issues/347) | 0.5 | SPEC-CHN、AST-1b、GEN-ARKa |
| CHN-4t | 移植镜头时长与首帧接续解析 [#346](https://github.com/HUAHUAI23/hua/issues/346) | 0.5 | SPEC-CHN、FLW-2b |
| CHN-5a | 移植 screenplay 链和剧本版本回放 [#370](https://github.com/HUAHUAI23/hua/issues/370) | 0.5 | CHN-3c、CHN-3d、CHN-2a、DOC-1b |
| CHN-5b | 移植 style 链和风格档案冲突回放 [#371](https://github.com/HUAHUAI23/hua/issues/371) | 0.5 | CHN-3c、CHN-3d、CHN-2c |
| CHN-5c | 移植 assets_extract 链和逐项确认 [#372](https://github.com/HUAHUAI23/hua/issues/372) | 1 | CHN-3c、CHN-3d、AST-1b、AST-1c |
| CHN-5d | 移植 storyboard 链和分镜版本校验 [#373](https://github.com/HUAHUAI23/hua/issues/373) | 1 | CHN-3c、CHN-3d、DOC-1b、AST-1c |
| CHN-5e | 移植 shots_compile 链和逐镜计划预览 [#374](https://github.com/HUAHUAI23/hua/issues/374) | 1 | CHN-5d、CHN-4c |
| CHN-5f | 确认计划并保护手改镜头 [#375](https://github.com/HUAHUAI23/hua/issues/375) | 1 | CHN-5e、CHN-0c |
| CHN-5g | 移植 watch 链和有序看片回放 [#376](https://github.com/HUAHUAI23/hua/issues/376) | 1 | CHN-3c、MED-3b、PLT-ATTACHd、GEN-POOLc |
| CHN-5h | 移植 review 链和逐镜诊断回放 [#377](https://github.com/HUAHUAI23/hua/issues/377) | 0.5 | CHN-3c、CHN-5e、CHN-5g |
| CHN-6a | 注册链工具与审批、分页和结果快照 [#378](https://github.com/HUAHUAI23/hua/issues/378) | 1 | CHN-3c、CHN-3d、TOOL-GENa、POL-1c |
| CHN-6b | 接入链和提示词 Remote 查询、命令与订阅 [#379](https://github.com/HUAHUAI23/hua/issues/379) | 0.75 | CHN-1c、CHN-3d、CHN-2b、DOC-1c |
| CHN-6c | 接入链结果卡片与工作台审阅面板 [#396](https://github.com/HUAHUAI23/hua/issues/396) | 1 | CHN-6a、CHN-6b、PLY-5c、UI-CARDS-2b、UI-CARDS-2c |
| CHN-6d | 在设置页编辑、停用和重置提示词模块 [#380](https://github.com/HUAHUAI23/hua/issues/380) | 0.5 | CHN-2b、CHN-6b、UI-MODELSd |
| CHN-6e | 接入本地编译预览和真实七链注册 [#423](https://github.com/HUAHUAI23/hua/issues/423) | 0.75 | CHN-6a、CHN-6b、CHN-5a、CHN-5b、CHN-5c、CHN-5d、CHN-5e、CHN-5f、CHN-5g、CHN-5h、SPEC-DIRECTOR |
| CHN-7 | 验收七链、三镜计划与看片审阅回放 [#424](https://github.com/HUAHUAI23/hua/issues/424) | 1 | CHN-6c、CHN-6e、CMP-5、FLW-1d、FLW-2b、TSK-3c、E2E-M3a |

### DIR AIGC 导演 preset 与 skills

| ID | 任务 | 估时 | 依赖 |
|---|---|---:|---|
| DIR-0 | 准备导演目标分流与停步回放样本 [#349](https://github.com/HUAHUAI23/hua/issues/349) | 0.5 | SPEC-DIRECTOR、PRE-1、FCT-1 |
| DIR-1 | 注册 hua-director、persona 与会话绑定 [#348](https://github.com/HUAHUAI23/hua/issues/348) | 0.5 | SPEC-DIRECTOR、PRE-1、F3 |
| DIR-2 | 限制导演工具发现、执行和花费权限 [#425](https://github.com/HUAHUAI23/hua/issues/425) | 1 | DIR-1、CHN-6e、PLY-4b、CMP-4a、TOOL-GENa、POL-1a、POL-1c、AST-1d、DOC-1c、TOOL-FLOWa、TOOL-FLOWb |
| DIR-3 | 发布导演专属 skill 目录与按需加载 [#426](https://github.com/HUAHUAI23/hua/issues/426) | 0.5 | DIR-1 |
| DIR-4 | 编写 director-brief 和 director-look 指南 [#427](https://github.com/HUAHUAI23/hua/issues/427) | 0.75 | DIR-3、DIR-0、CHN-5a、CHN-5b、CHN-5c、CHN-6a、AST-1d、DOC-1c |
| DIR-5 | 编写 director-board 分镜与计划指南 [#428](https://github.com/HUAHUAI23/hua/issues/428) | 0.75 | DIR-4、CHN-5d、CHN-5f、CHN-6e |
| DIR-6 | 编写 director-finish 生成、审片和成片指南 [#429](https://github.com/HUAHUAI23/hua/issues/429) | 0.75 | DIR-5、CHN-5g、CHN-5h、CMP-4a、CMP-2d、TOOL-FLOWa、TOOL-FLOWb、TSK-3c |
| DIR-7 | 接入导演选择器、阶段卡片和失败操作 [#430](https://github.com/HUAHUAI23/hua/issues/430) | 0.75 | DIR-2、DIR-6、CHN-6c、PLY-5d、UI-CARDS-2a、UI-CARDS-2c |
| DIR-8 | 验证导演并发预算、重启、取消与部分重做 [#431](https://github.com/HUAHUAI23/hua/issues/431) | 1 | DIR-2、DIR-6、POL-1c、TSK-2b、FLW-1e、CMP-3e |
| DIR-9 | 录制导演无密钥快照并验收雨夜三镜 [#432](https://github.com/HUAHUAI23/hua/issues/432) | 1 | DIR-7、DIR-8、FCT-1、CHN-7、E2E-M3a |

### CMP 成片规划与本地合成

| ID | 任务 | 估时 | 依赖 |
|---|---|---:|---|
| CMP-0 | 制作离线合成的异构媒体与探测夹具 [#352](https://github.com/HUAHUAI23/hua/issues/352) | 0.5 | SPEC-CMP、MED-3a、MED-1 |
| CMP-1a | 定义 EDL v1、Compose 服务及契约 fake [#350](https://github.com/HUAHUAI23/hua/issues/350) | 1 | SPEC-CMP、MED-1、TSK-1 |
| CMP-1b | 定义 TSK 本地任务、事务回调与事件 fake [#397](https://github.com/HUAHUAI23/hua/issues/397) | 1 | CMP-1a、TSK-1、TSK-3c |
| CMP-1c | 实现本地任务迁移、幂等入队和认领 [#398](https://github.com/HUAHUAI23/hua/issues/398) | 1 | CMP-1b、F7b |
| CMP-1d | 接入本地任务取消、恢复和 job 收据 [#399](https://github.com/HUAHUAI23/hua/issues/399) | 1 | CMP-1c、TSK-2b |
| CMP-2a | 探测发行包合成编码、滤镜和字体能力 [#351](https://github.com/HUAHUAI23/hua/issues/351) | 0.75 | SPEC-CMP、S4、MED-3a |
| CMP-2b | 增加 MED 转码配方、缓存与取消 [#400](https://github.com/HUAHUAI23/hua/issues/400) | 1 | CMP-2a、MED-3b |
| CMP-2c | 校验剪辑清单、累计帧时长与磁盘预算 [#401](https://github.com/HUAHUAI23/hua/issues/401) | 1 | CMP-1a、CMP-2a |
| CMP-2d | 从分镜选版生成 composePlanner 清单 [#402](https://github.com/HUAHUAI23/hua/issues/402) | 0.75 | CMP-1a、FLW-2a、DOC-1b、CHN-5d |
| CMP-3a | 持久化合成快照、输入引用与任务查询 [#403](https://github.com/HUAHUAI23/hua/issues/403) | 1 | CMP-1c、CMP-2c、MED-3c |
| CMP-3b | 执行逐段转码、硬切与叠化 [#404](https://github.com/HUAHUAI23/hua/issues/404) | 1 | CMP-2b、CMP-3a、CMP-0 |
| CMP-3c | 实现原声裁剪、交叉淡化和多轨混音 [#405](https://github.com/HUAHUAI23/hua/issues/405) | 1 | CMP-3b |
| CMP-3d | 烧录字幕、封装 MP4 并探测输出 [#406](https://github.com/HUAHUAI23/hua/issues/406) | 1 | CMP-3c |
| CMP-3e | 完成成片导入、取消清理与崩溃恢复 [#407](https://github.com/HUAHUAI23/hua/issues/407) | 1 | CMP-1d、CMP-3d、MED-3c |
| CMP-4a | 注册合成工具、job 关联与结果卡片 [#408](https://github.com/HUAHUAI23/hua/issues/408) | 1 | CMP-1b、TOOL-GENa、UI-CARDS-1c、CMP-2d |
| CMP-4b | 接入 ComposeController 与工作台清单编辑 [#409](https://github.com/HUAHUAI23/hua/issues/409) | 1 | CMP-1a、PLY-5a、CMP-2d |
| CMP-4c | 订阅合成进度并接入取消、预览和另存 [#410](https://github.com/HUAHUAI23/hua/issues/410) | 1 | CMP-4b、CMP-1d、UI-CANVAS-4a、MED-2 |
| CMP-4d | 让 Agent 按时间点查看成片帧 [#411](https://github.com/HUAHUAI23/hua/issues/411) | 0.5 | TOOL-GENc、MED-3b、PLT-ATTACHd、SPEC-CMP |
| CMP-5 | 验收工作台与 Agent 离线合成 [#412](https://github.com/HUAHUAI23/hua/issues/412) | 1 | CMP-3e、CMP-4a、CMP-4c、CMP-4d、CMP-2d、CMP-0 |

### REF 参考片复刻

| ID | 任务 | 估时 | 依赖 |
|---|---|---:|---|
| REF-0 | 准备参考片采样时间轴与视觉回复夹具 [#355](https://github.com/HUAHUAI23/hua/issues/355) | 0.5 | SPEC-REF、MED-3b |
| REF-1 | 定义参考片服务、事件、错误与契约 fake [#354](https://github.com/HUAHUAI23/hua/issues/354) | 1 | SPEC-REF、DOC-1a、MED-1 |
| REF-2 | 持久化参考片绑定、媒体引用和分页 [#413](https://github.com/HUAHUAI23/hua/issues/413) | 1 | REF-1、F7b、MED-3c、DOC-1b |
| REF-3 | 实现视频区间采样与本地预览 [#414](https://github.com/HUAHUAI23/hua/issues/414) | 0.75 | REF-2、REF-0、MED-3a、MED-3b |
| REF-4 | 绑定外发帧、视觉报价、审批和请求日志 [#415](https://github.com/HUAHUAI23/hua/issues/415) | 1 | REF-3、POL-1c、PLT-ATTACHd、GEN-POOLc |
| REF-5 | 执行视觉分批分析并合并切点 [#416](https://github.com/HUAHUAI23/hua/issues/416) | 1 | REF-4 |
| REF-6 | 接入分析 job、取消、防重、进度事件和启动对账 [#417](https://github.com/HUAHUAI23/hua/issues/417) | 1 | REF-2、REF-5、TSK-2b |
| REF-7 | 实现逐镜拆合、资产替换与 DOC 差异保存 [#418](https://github.com/HUAHUAI23/hua/issues/418) | 1 | REF-2、REF-5、AST-1b、DOC-1b、CHN-5d |
| REF-8 | 接入参考片工具、授权和卡片回放 [#419](https://github.com/HUAHUAI23/hua/issues/419) | 1 | REF-6、REF-7、TOOL-GENa、UI-CARDS-2b、UI-CARDS-2c |
| REF-9 | 接入参考片 Controller、导入采样和分析面板 [#420](https://github.com/HUAHUAI23/hua/issues/420) | 1 | REF-6、UI-LAYOUT、UI-CANVAS-4a、UI-CARDS-2c |
| REF-10 | 编辑参考分镜、比较保存并预览编译 [#421](https://github.com/HUAHUAI23/hua/issues/421) | 1 | REF-7、REF-9、CHN-5e、CHN-6b |
| REF-11 | 确认插入并交接画布运行，验收参考片三镜复刻 [#422](https://github.com/HUAHUAI23/hua/issues/422) | 1 | REF-8、REF-10、CHN-5f、FLW-1d、FLW-1e、TSK-3c、TOOL-FLOWb、E2E-M3a |

### PLY 文字创作（原剧本工作台）

| ID | 任务 | 估时 | 依赖 |
|---|---|---:|---|
| PLY-0 | 移植分集推进与依据失效的表驱动样本 [#353](https://github.com/HUAHUAI23/hua/issues/353) | 0.5 | SPEC-PLY、DOC-1b |
| PLY-1a | 定义 Playbooks 服务、错误、事件与契约 fake [#381](https://github.com/HUAHUAI23/hua/issues/381) | 1 | SPEC-PLY、CHN-1a、DOC-1a |
| PLY-1b | 登记工作台迁移、备份与活动运行约束 [#382](https://github.com/HUAHUAI23/hua/issues/382) | 0.5 | PLY-1a、F7b |
| PLY-2a | 发布不可变方法并创建、查询作品 [#383](https://github.com/HUAHUAI23/hua/issues/383) | 1 | PLY-1b、DOC-1b |
| PLY-2b | 移植分集阶段、批次和承接引擎 [#384](https://github.com/HUAHUAI23/hua/issues/384) | 1 | PLY-2a、PLY-0 |
| PLY-2c | 追溯检查点、人工改稿和交接版本 [#385](https://github.com/HUAHUAI23/hua/issues/385) | 1 | PLY-2b、DOC-1b |
| PLY-3a | 冻结单步写作报价并幂等启动 screenplay [#386](https://github.com/HUAHUAI23/hua/issues/386) | 1 | PLY-2c、CHN-5a、POL-1c |
| PLY-3b | 采纳或拒绝候选并记录 DOC 回执 [#387](https://github.com/HUAHUAI23/hua/issues/387) | 1 | PLY-3a、CHN-3d |
| PLY-3c | 实现工作台取消与重启对账 [#388](https://github.com/HUAHUAI23/hua/issues/388) | 1 | PLY-3b、CHN-1c |
| PLY-4a | 接入 PlaybooksController 与重连订阅 [#389](https://github.com/HUAHUAI23/hua/issues/389) | 0.5 | PLY-1a、DOC-1c |
| PLY-4b | 注册工作台工具、付费 job 和卡片摘要 [#390](https://github.com/HUAHUAI23/hua/issues/390) | 1 | PLY-3c、TOOL-GENa、POL-1c、UI-CARDS-2b |
| PLY-5a | 接入工作台主面板、作品列表与创建向导 [#391](https://github.com/HUAHUAI23/hua/issues/391) | 0.75 | PLY-4a、UI-LAYOUT |
| PLY-5b | 编辑、调序并发布写作方法 [#392](https://github.com/HUAHUAI23/hua/issues/392) | 1 | PLY-5a、PLY-2a |
| PLY-5c | 展示分集导航、稿件对比与依据过期路径 [#393](https://github.com/HUAHUAI23/hua/issues/393) | 1 | PLY-5a、PLY-2c、DOC-1d、DOC-1e |
| PLY-5d | 接入写作审批、候选采纳、取消和交接 [#394](https://github.com/HUAHUAI23/hua/issues/394) | 1 | PLY-5c、PLY-3c、CHN-6b、UI-CARDS-2c |
| PLY-6 | 验收三集改稿、备份恢复和分镜交接 [#395](https://github.com/HUAHUAI23/hua/issues/395) | 1 | PLY-4b、PLY-5b、PLY-5d、CHN-5d、E2E-M3a |

### E2E M3 端到端验收

| ID | 任务 | 估时 | 依赖 |
|---|---|---:|---|
| E2E-M3a | 编排一句话成片的离线验收脚本和数据 [#356](https://github.com/HUAHUAI23/hua/issues/356) | 0.75 | SPEC-CHN、SPEC-DIRECTOR、SPEC-CMP、SPEC-PLY、SPEC-REF、E2E-M1a |
| E2E-M3b | 验收一句话成片的双入口主流程 [#433](https://github.com/HUAHUAI23/hua/issues/433) | 1 | E2E-M3a、DIR-9、CHN-7、CHN-6d、PLY-6、REF-11、CMP-5、E2E-M2b |
| E2E-M3c | 验收改稿、拒批、断点恢复与历史回放 [#434](https://github.com/HUAHUAI23/hua/issues/434) | 1 | E2E-M3b、E2E-M2c、FCT-1、FLW-2c |

## M4 预览

- **M4**：从 mina 后端裁剪出云端服务（accounts、growth、payments、billing、pricing、ai-routing）、AI 网关、权益签发、目录与提示词下发；桌面端的账号、权益、云端 adapter 插件。

## 界面升级（2026-12-27 定稿）

设计见 [ui-refresh.md](design/ui-refresh.md)。

| ID | 任务 | 人日 | 依赖 |
|---|---|---|---|
| UIR-1 | 新主题、侧栏与消息样式 [#1011](https://github.com/HUAHUAI23/hua/issues/1011) | 2.5 | 无 |
| UIR-2 | 对话与画布统一布局 [#1012](https://github.com/HUAHUAI23/hua/issues/1012) | 3 | AGT-CAP-1、UIR-1 |
| UIR-3 | 人与助手在画布上协作 [#1013](https://github.com/HUAHUAI23/hua/issues/1013) | 3 | UIR-2 |
| UIR-4 | 设置改为整页并分组 [#1014](https://github.com/HUAHUAI23/hua/issues/1014) | 2 | UIR-1 |
| UIR-5 | 画布设置与提示词包 [#1015](https://github.com/HUAHUAI23/hua/issues/1015) | 2 | UIR-2、UIR-4 |
| UIR-6 | 去掉「文档」入口与「制作」按钮 [#1016](https://github.com/HUAHUAI23/hua/issues/1016) | 2 | UIR-2 |
| UIR-7 | 其余页面统一新样式 [#1017](https://github.com/HUAHUAI23/hua/issues/1017) | 3 | UIR-1、UIR-6 |
| UIR-8 | 替换为新标志「四格花」 [#1021](https://github.com/HUAHUAI23/hua/issues/1021) | 1.5 | UIR-1 |
| UIR-9 | 画布空会话与普通会话用同一个输入框 [#1039](https://github.com/HUAHUAI23/hua/issues/1039) | 1.5 | UIR-3 |
| UIR-10 | 创作主线从头走查 [#1041](https://github.com/HUAHUAI23/hua/issues/1041) | 2 | AGT-CAP-2、UIR-3、UIR-7、UIR-9 |
| UIR-11 | 首次使用与出错场景走查 [#1042](https://github.com/HUAHUAI23/hua/issues/1042) | 2 | UIR-7、UIR-9 |
| UIR-12 | 任何画布都能成片 [#1047](https://github.com/HUAHUAI23/hua/issues/1047) | 2.5 | UIR-10 |
| UIR-13 | 默认工作区创建失败的处理 [#1048](https://github.com/HUAHUAI23/hua/issues/1048) | 1 | UIR-11 |
| UIR-14 | 成片编辑器改为可视的片段条 [#1054](https://github.com/HUAHUAI23/hua/issues/1054) | 3 | UIR-12 |
| UIR-15 | 配乐可直接上传或从素材中选择 [#1056](https://github.com/HUAHUAI23/hua/issues/1056) | 2 | UIR-14 |
| UIR-16 | 统一全部浮层的底色、阴影与内部排版 [#1058](https://github.com/HUAHUAI23/hua/issues/1058) | 3 | — |
| UIR-17 | 统一全部弹窗排版并重做分集结构 [#1059](https://github.com/HUAHUAI23/hua/issues/1059) | 3 | — |
| UIR-18 | 角色、场景与道具改在画布内管理 [#1061](https://github.com/HUAHUAI23/hua/issues/1061) | 3 | — |
| UIR-19 | 侧边栏资产改为全局资产库 [#1062](https://github.com/HUAHUAI23/hua/issues/1062) | 3 | UIR-18、WSP-1 |
| UIR-20 | 分镜与分集资产移出文字创作 [#1063](https://github.com/HUAHUAI23/hua/issues/1063) | 3 | UIR-14、WSP-2 |
| UIR-21 | 弹窗加宽分三档，重做方法详情 [#1064](https://github.com/HUAHUAI23/hua/issues/1064) | 4 | UIR-17 |
| UIR-22 | 重做画布列表与用量统计 [#1065](https://github.com/HUAHUAI23/hua/issues/1065) | 4 | — |
| AGT-FORK-1 | 验证并补齐对话分支 [#1066](https://github.com/HUAHUAI23/hua/issues/1066) | 2 | — |
| WSP-1 | 画布、作品与故事资产归属工作区 [#1069](https://github.com/HUAHUAI23/hua/issues/1069) | 5 | — |
| WSP-2 | 把长文本按原文拆成多张画布 [#1070](https://github.com/HUAHUAI23/hua/issues/1070) | 4 | WSP-1 |
| WSP-3 | 外部素材重新导入时更新为原节点的新版本 [#1071](https://github.com/HUAHUAI23/hua/issues/1071) | 3 | — |
| WSP-4 | 换片子时提醒新建工作区，支持跨工作区复制角色 [#1072](https://github.com/HUAHUAI23/hua/issues/1072) | 2 | WSP-1 |
| WSP-5 | 用真实 Blender 验证工作区与画布的素材往返 [#1073](https://github.com/HUAHUAI23/hua/issues/1073) | 2 | WSP-3 |
| WSP-6 | 工作区文件夹移动后可重新指定 [#1106](https://github.com/HUAHUAI23/hua/issues/1106) | 2 | WSP-1 |
| WSP-7 | 启动后立即新建画布时等待默认工作区就绪 [#1113](https://github.com/HUAHUAI23/hua/issues/1113) | 2 | WSP-5 |
| UIR-23 | 没有账号插件时仍在发送前检查助手模型 [#1074](https://github.com/HUAHUAI23/hua/issues/1074) | 1 | — |
| UIR-24 | 统一目录选择框，弹窗只开一层 [#1075](https://github.com/HUAHUAI23/hua/issues/1075) | 2 | UIR-21 |
| UIR-25 | 统一画布顶栏按钮样式 [#1097](https://github.com/HUAHUAI23/hua/issues/1097) | 1 | — |
| UIR-26 | 全局资产的详情、批量操作与删除保护 [#1105](https://github.com/HUAHUAI23/hua/issues/1105) | 3 | UIR-19 |
| UIR-27 | 首页文案换成 hua 的说法，修正几处界面细节 [#1133](https://github.com/HUAHUAI23/hua/issues/1133) | 1.5 | #1083 #1104 |
| KB-1 | 知识库改为工作区文件，助手按需读取，迁移旧资料 [#1076](https://github.com/HUAHUAI23/hua/issues/1076) | 3 | WSP-1 |
| KB-2 | 知识库维护页面 [#1104](https://github.com/HUAHUAI23/hua/issues/1104) | 3 | KB-1 |
| TPL-1 | 模板维护页，并从 / 菜单使用 [#1077](https://github.com/HUAHUAI23/hua/issues/1077) | 4 | KB-2 |
| CLI-1 | hua 命令行：执行任务、确认生成与结果输出 [#1078](https://github.com/HUAHUAI23/hua/issues/1078) | 3 | WSP-1 |
| CLI-1（一） | 数据目录独占锁与 headless 可选预设 [#1122](https://github.com/HUAHUAI23/hua/issues/1122) | 1 | |
| CLI-2 | 命令行与桌面版同时运行、中断后继续与导出 [#1101](https://github.com/HUAHUAI23/hua/issues/1101) | 3 | CLI-1 |
| CLI-3 | 命令行使用桌面版已保存的密钥 [#1119](https://github.com/HUAHUAI23/hua/issues/1119) | 2.5 | CLI-1 |
| WEB-1 | 个人浏览器版的正式 profile、密码登录与远程访问 [#1079](https://github.com/HUAHUAI23/hua/issues/1079) | 3 | UIR-23 |
| WEB-2 | 浏览器版与桌面版功能对齐并纳入端到端检查 [#1080](https://github.com/HUAHUAI23/hua/issues/1080) | 3 | WEB-1 |
| WEB-3 | 浏览器版与命令行的密钥保存 [#1098](https://github.com/HUAHUAI23/hua/issues/1098) | 2 | WEB-1 |
| WEB-4 | 浏览器版安装包、开机自启、升级与卸载 [#1099](https://github.com/HUAHUAI23/hua/issues/1099) | 3 | WEB-1、WEB-3 |
| WEB-5 | 浏览器版端到端检查 [#1100](https://github.com/HUAHUAI23/hua/issues/1100) | 3 | WEB-2 |
| WEB-6 | 浏览器版登录云端账号，设备码方式 [#1138](https://github.com/HUAHUAI23/hua/issues/1138) | 3 | WEB-2 WEB-3 |
| WEB-7 | 云端登录的重试与取消，品牌名统一为 hua [#1146](https://github.com/HUAHUAI23/hua/issues/1146) | 1 | WEB-6 WEB-4 |
| EXT-1 | 恢复插件创建入口，补齐插件制作指南 [#1081](https://github.com/HUAHUAI23/hua/issues/1081) | 6 | — |
| EXT-2 | 插件可注册生成厂商、测试连接并与内置模型同等使用 [#1083](https://github.com/HUAHUAI23/hua/issues/1083) | 3 | EXT-1 |
| EXT-3 | 修复 hua 中安装、停用插件后不即时生效 [#1093](https://github.com/HUAHUAI23/hua/issues/1093) | 3 | EXT-1 |
| EXT-4 | 生成模型插件的停用、卸载与密钥隔离 [#1102](https://github.com/HUAHUAI23/hua/issues/1102) | 2 | EXT-2 |
| EXT-5 | 生成模型插件的模板、说明与助手指引 [#1103](https://github.com/HUAHUAI23/hua/issues/1103) | 3 | EXT-2、EXT-3、EXT-4 |
| TST-FIX-7 | Intel Mac 打包检查稳定通过 [#1095](https://github.com/HUAHUAI23/hua/issues/1095) | 2 | TST-FIX-6 |
| TST-FIX-8 | 安装包验收适配画布列表的两个新建按钮 [#1109](https://github.com/HUAHUAI23/hua/issues/1109) | 1.5 | — |
| TST-FIX-9 | 查明并修复对话分支桌面用例断续失败 [#1115](https://github.com/HUAHUAI23/hua/issues/1115) | 2 | TST-FIX-8、WSP-5 |
| TST-FIX-10 | 输入量快照改为上限检查，消除反复冲突 [#1116](https://github.com/HUAHUAI23/hua/issues/1116) | 1 | — |
| TST-FIX-11 | 画布加载提示不遮挡顶栏，安装包验收等加载完成 [#1127](https://github.com/HUAHUAI23/hua/issues/1127) | 1.5 | #1095 |
| TST-FIX-12 | 修复主线全量检查中云端计费与拆分文本两份用例 [#1135](https://github.com/HUAHUAI23/hua/issues/1135) | 1.5 | #1113 |
| TST-FIX-6 | 修复云端切换自备密钥重启后的失败，恢复全量检查 [#1087](https://github.com/HUAHUAI23/hua/issues/1087) | 1 | — |

## 正式版收尾（2026-12-29）

走查、性能和使用手册，互不依赖，可以并行。估时为小时。

| ID | 任务 | 估时 | 依赖 |
| --- | --- | --- | --- |
| REL-1 | 按新工作区模型重走创作主线 [#1148](https://github.com/HUAHUAI23/hua/issues/1148) | 2 | — |
| REL-2 | 画布操作与 mina 逐项复核 [#1149](https://github.com/HUAHUAI23/hua/issues/1149) | 2.5 | — |
| REL-3 | 正式版中文使用手册 [#1150](https://github.com/HUAHUAI23/hua/issues/1150) | 2 | — |
| REL-4 | 大量内容下的启动、画布与资产库性能 [#1151](https://github.com/HUAHUAI23/hua/issues/1151) | 3 | — |
| REL-5 | 旧测试包数据升级到正式版 [#1152](https://github.com/HUAHUAI23/hua/issues/1152)，已取消（产品负责人 12-29） | — | — |
| PERF-1 | 内容增多后冷启动不变慢 [#1158](https://github.com/HUAHUAI23/hua/issues/1158) | 2.5 | REL-4 |
| PERF-2 | 资产库首屏缩略图与长会话打开 [#1159](https://github.com/HUAHUAI23/hua/issues/1159) | 3 | REL-4 |
| PERF-3 | 长会话打开时间 [#1172](https://github.com/HUAHUAI23/hua/issues/1172) | 2 | PERF-1、PERF-2 |
| REL-6 | 使用手册补齐浏览器版、命令行与插件 [#1161](https://github.com/HUAHUAI23/hua/issues/1161) | 1 | CLI-2、CLI-3、WEB-7、EXT-5 |
| REL-7 | 审批卡与进度行显示可读名称 [#1166](https://github.com/HUAHUAI23/hua/issues/1166) | 3 | REL-1 |
| REL-8 | 界面发起的写作完成后不再唤醒助手 [#1169](https://github.com/HUAHUAI23/hua/issues/1169) | 2 | REL-1 |
| REL-9 | 成片默认顺序稳定，手动导出剪辑素材 [#1173](https://github.com/HUAHUAI23/hua/issues/1173) | 2.5 | REL-1、REL-2 |
| UF-1 | 自有页面可拖动窗口，侧栏完全收起 [#1175](https://github.com/HUAHUAI23/hua/issues/1175) | 3 | 无 |
| UF-2 | 关闭画布后的残留，文本与提示词展开编辑 [#1176](https://github.com/HUAHUAI23/hua/issues/1176) | 2.5 | REL-2 |
| UF-3 | 弹窗尺寸与画布卡片 [#1177](https://github.com/HUAHUAI23/hua/issues/1177) | 3 | 无 |
| UF-4 | 重做画布内的角色与场景面板 [#1178](https://github.com/HUAHUAI23/hua/issues/1178) | 3 | REL-2 |
| UF-5 | 到分集阶段才确定集数，写作流程对齐 mina [#1179](https://github.com/HUAHUAI23/hua/issues/1179) | 4 | 无 |
| UF-6 | 自行添加对话模型名 [#1182](https://github.com/HUAHUAI23/hua/issues/1182) | 3 | UF-3 |
| UF-7 | 写作过程实时可见 [#1184](https://github.com/HUAHUAI23/hua/issues/1184) | 4 | UF-5 |
| UF-8 | 稿件选段修改 [#1186](https://github.com/HUAHUAI23/hua/issues/1186) | 4 | UF-7 |
| UF-9 | 分集自动连写到指定集 [#1187](https://github.com/HUAHUAI23/hua/issues/1187) | 3.5 | UF-5、UF-7 |
| TST-FIX-9 | 同毫秒创建的画布顺序不稳定 [#1188](https://github.com/HUAHUAI23/hua/issues/1188) | 0.5 | — |
| TST-FIX-10 | LibreOffice 转换偶发卡住导致 Intel Mac 打包失败 [#1198](https://github.com/HUAHUAI23/hua/issues/1198) | 2 | — |
| TST-FIX-11 | 首次启动偶尔选不上默认工作区 [#1201](https://github.com/HUAHUAI23/hua/issues/1201) | 1.5 | — |
| TST-FIX-12 | Firefox 中按 Esc 关不掉设置窗口 [#1203](https://github.com/HUAHUAI23/hua/issues/1203) | 1 | — |
| TST-FIX-13 | 更新文字创作服务消费方的期望清单 [#1212](https://github.com/HUAHUAI23/hua/issues/1212) | 0.3 | — |
| TST-FIX-14 | 大数据基准适配默认打开的工作区，并记录新实测 [#1214](https://github.com/HUAHUAI23/hua/issues/1214) | 0.5 | — |
| WSP-FIX-1 | 数据较多时重启会随机打开最新创建的工作区 [#1215](https://github.com/HUAHUAI23/hua/issues/1215) | 2 | — |
| TST-FIX-15 | 安装包验收适配新的助手连接表单 [#1217](https://github.com/HUAHUAI23/hua/issues/1217) | 1.5 | — |
| TST-FIX-16 | 云端计费用例适配侧栏完全收起 [#1220](https://github.com/HUAHUAI23/hua/issues/1220) | 0.7 | — |
| WSP-FIX-2 | 重启或换包后已有工作区全部报找不到文件夹 [#1222](https://github.com/HUAHUAI23/hua/issues/1222) | 2.5 | — |
| UF-10 | 写作进度改为单行状态条，失败说清原因 [#1223](https://github.com/HUAHUAI23/hua/issues/1223) | 3 | — |
| UF-11 | 未完成和正在写的稿件也能选中提问与修改 [#1224](https://github.com/HUAHUAI23/hua/issues/1224) | 2.5 | — |
| UF-12 | 统一各页面的空状态 [#1225](https://github.com/HUAHUAI23/hua/issues/1225) | 2 | — |
| UF-13 | 画布首页去掉重复空状态，工作区权限提示可重试 [#1243](https://github.com/HUAHUAI23/hua/issues/1243) | 1.5 | UF-12 |
| PKG-REINST | 安装包验收覆盖已有数据重新安装后继续使用 [#1247](https://github.com/HUAHUAI23/hua/issues/1247) | 2 | — |
| WRT-1 | 作品脱离工作区，每个作品有自己的会话 [#1230](https://github.com/HUAHUAI23/hua/issues/1230) | 4 | WSP-FIX-2、UF-10、UF-11 |
| WRT-2 | 文字创作界面去掉工作区，定稿交接时选择工作区 [#1231](https://github.com/HUAHUAI23/hua/issues/1231) | 3 | WRT-1 |
| MNA-1 | 改图与重做后自动处理主图，标出可能过期的图 [#1232](https://github.com/HUAHUAI23/hua/issues/1232) | 3 | — |
| MNA-2 | 精简内置提示词并与旧版对比 [#1235](https://github.com/HUAHUAI23/hua/issues/1235) | 3 | — |
| MNA-3 | 生成前说明缺哪些参考图，由用户选择补法 [#1234](https://github.com/HUAHUAI23/hua/issues/1234) | 3 | MNA-1 |
| MNA-4 | 核实确认、停止、重启与并发时不多出图不多计费 [#1233](https://github.com/HUAHUAI23/hua/issues/1233) | 4 | — |
| KB-2 | 移除模板功能 [#1236](https://github.com/HUAHUAI23/hua/issues/1236) | 2 | UF-12 |
| KBL-1 | 可建立多个知识库，由工作区、对话和作品引用 [#1237](https://github.com/HUAHUAI23/hua/issues/1237) | 3.5 | KB-2 |
| KBL-2 | 知识库首页、内页与封面 [#1238](https://github.com/HUAHUAI23/hua/issues/1238) | 3 | KBL-1 |
| KBL-3 | 对话中选择知识库并显示回答依据 [#1239](https://github.com/HUAHUAI23/hua/issues/1239) | 2.5 | KBL-2、WRT-2 |
| KBL-4 | 从知识库内页直接开始对话 [#1280](https://github.com/HUAHUAI23/hua/issues/1280) | 1 | #1239 |
| CONN-PATH | 图片与视频中转连接支持自定义接口路径 [#1250](https://github.com/HUAHUAI23/hua/issues/1250) | 4 | — |
| GEN-DEF | 助手遵守画布的默认模型与分辨率，并在生成前对齐 [#1260](https://github.com/HUAHUAI23/hua/issues/1260) | 5 | KBL-1 |
| CNV-GRP | 两种分组合并成一种 [#1263](https://github.com/HUAHUAI23/hua/issues/1263) | 5 | — |
| WLK-1 | 大图显示、视频封面、侧栏播放与导出文件名 [#1265](https://github.com/HUAHUAI23/hua/issues/1265) | 5 | — |
| WLK-2 | 生成中查看提示词，重做音频节点与助手标记 [#1266](https://github.com/HUAHUAI23/hua/issues/1266) | 5 | — |
| WLK-3 | 任务条改为侧栏入口与短提示 [#1267](https://github.com/HUAHUAI23/hua/issues/1267) | 4 | — |
| WSP-FIX-3 | 启动恢复不改变工作区更新时间 [#1271](https://github.com/HUAHUAI23/hua/issues/1271) | 1 | — |
| TST-FIX-17 | Intel Mac 文档转换卡住时没有自动重试 [#1278](https://github.com/HUAHUAI23/hua/issues/1278) | 1.5 | — |
| TST-FIX-18 | 云端计费用例适配侧栏任务入口，清理旧任务栏残留 [#1292](https://github.com/HUAHUAI23/hua/issues/1292) | 1 | — |
| DOC-GEN-1 | 生成的事件文档去掉源码行号 [#1284](https://github.com/HUAHUAI23/hua/issues/1284) | 0.5 | — |
| MRV-1 | 素材备案服务、适配器接口与提交前准备阶段 [#1251](https://github.com/HUAHUAI23/hua/issues/1251) | 5 | MNA-4 |
| MRV-2 | 火山官方素材备案与本地素材中转 [#1252](https://github.com/HUAHUAI23/hua/issues/1252) | 5 | MRV-1 |
| MRV-3 | 备案设置、生成进度与被拦后的重试 [#1253](https://github.com/HUAHUAI23/hua/issues/1253) | 4 | MRV-2、CONN-PATH |
| MRV-4 | 备案管理与助手能力 [#1254](https://github.com/HUAHUAI23/hua/issues/1254) | 3 | MRV-3 |
| UPA-1 | 内置厂商改走公开插件接口 [#1256](https://github.com/HUAHUAI23/hua/issues/1256) | 6 | CONN-PATH |
| UPA-2 | 插件可适配中转渠道、其他认证方式与配置项 [#1257](https://github.com/HUAHUAI23/hua/issues/1257) | 5 | UPA-1、MRV-3 |
| MRV-5 | 用插件适配其他厂商的素材备案 [#1255](https://github.com/HUAHUAI23/hua/issues/1255) | 3 | UPA-2 |
| MRV-6 | 厂商拒绝删除备案时停止重试，允许仅清理本机记录 [#1290](https://github.com/HUAHUAI23/hua/issues/1290) | 1 | MRV-5 |
| CLD-UI-11 | 云端生成任务按额度显示费用 [#1294](https://github.com/HUAHUAI23/hua/issues/1294) | 1.5 | TST-FIX-18 |
| DATA-VER | 旧测试数据不兼容时在启动时说明，并可保留旧数据重新开始 [#1296](https://github.com/HUAHUAI23/hua/issues/1296) | 3 | — |
| AST-FIX-1 | 一张画布读不出时资产页仍显示其他资产 [#1297](https://github.com/HUAHUAI23/hua/issues/1297) | 2 | — |
| DOC-UI-2 | 去掉独立的文档页，稿件和分镜在作品与画布中打开 [#1298](https://github.com/HUAHUAI23/hua/issues/1298) | 4 | — |
| PLG-UI-1 | 重做图片和视频厂商的插件详情页 [#1299](https://github.com/HUAHUAI23/hua/issues/1299) | 2 | — |
| TST-FIX-19 | 云端清理用例不受运行日期影响 [#1303](https://github.com/HUAHUAI23/hua/issues/1303) | 0.5 | — |
| MRV-7 | 素材中转可用任意标准对象存储 [#1304](https://github.com/HUAHUAI23/hua/issues/1304) | 4 | — |
| SVC-1 | 一个服务一份密钥 [#1307](https://github.com/HUAHUAI23/hua/issues/1307) | 3 | PLG-UI-1 |
| SVC-1b | 按比例分流与备用 [#1312](https://github.com/HUAHUAI23/hua/issues/1312) | 3 | SVC-1 |
| SVC-2 | 中转站自动识别与官方格式备案 [#1308](https://github.com/HUAHUAI23/hua/issues/1308) | 3 | SVC-1 |
| SVC-2b | 用户插件复用官方协议 [#1313](https://github.com/HUAHUAI23/hua/issues/1313) | 3 | SVC-2 |
| SVC-3 | 生成服务首页与添加 [#1309](https://github.com/HUAHUAI23/hua/issues/1309) | 4 | SVC-2 |
| SVC-3b | 服务详情与分流 [#1314](https://github.com/HUAHUAI23/hua/issues/1314) | 4 | SVC-3、SVC-1b、MRV-7 |
| SVC-4 | 让助手接入格式不同的中转站 [#1310](https://github.com/HUAHUAI23/hua/issues/1310) | 4 | SVC-3、SVC-2b |
| SVC-5 | 生成确认与任务详情显示实际服务 [#1311](https://github.com/HUAHUAI23/hua/issues/1311) | 3 | SVC-1 |
| UI-ICON-1 | 知识库图标与用量图标区分开 [#1315](https://github.com/HUAHUAI23/hua/issues/1315) | 0.5 | — |
| TST-FIX-20 | 收尾三处测试与恢复并发 [#1316](https://github.com/HUAHUAI23/hua/issues/1316) | 1.5 | — |
| TST-FIX-21 | 夜间全量检查的云端用例与 Safari 侧栏用例 [#1323](https://github.com/HUAHUAI23/hua/issues/1323) | 1.5 | — |
| WUX-1 | 选中稿件文字后在主聊天框处理 [#1330](https://github.com/HUAHUAI23/hua/issues/1330) | 4 | — |
| WUX-2 | 创作历史覆盖整部作品 [#1331](https://github.com/HUAHUAI23/hua/issues/1331) | 4 | — |
| WUX-3 | 故事资料改为单窗口 [#1332](https://github.com/HUAHUAI23/hua/issues/1332) | 4 | — |
| WUX-4 | 收起稿件后显示本阶段产出 [#1333](https://github.com/HUAHUAI23/hua/issues/1333) | 3 | — |
| WUX-5 | 对话中显示稿件变更 [#1334](https://github.com/HUAHUAI23/hua/issues/1334) | 4 | — |
| WUX-6 | 去掉独立文档窗口 [#1335](https://github.com/HUAHUAI23/hua/issues/1335) | 3.5 | WUX-3、WUX-5 |
| WUX-7 | 作品人物设定的存储、自动整理与写作参考 [#1336](https://github.com/HUAHUAI23/hua/issues/1336) | 4 | — |
| WUX-8 | 文字创作的人物窗口 [#1337](https://github.com/HUAHUAI23/hua/issues/1337) | 3.5 | WUX-3、WUX-7 |
| WUX-9 | 批量更新受影响的稿件（服务） [#1338](https://github.com/HUAHUAI23/hua/issues/1338) | 4 | WUX-10 |
| WUX-10 | 任意步骤可修订并重跑，参考取最新 [#1339](https://github.com/HUAHUAI23/hua/issues/1339) | 4 | WUX-2 |
| WUX-11 | 批量更新受影响稿件的界面 [#1349](https://github.com/HUAHUAI23/hua/issues/1349) | 3 | WUX-5、WUX-9 |
| IMG-1 | 图片裁切 [#1162](https://github.com/HUAHUAI23/hua/issues/1162) | 3 | REL-2、UF-2 |
| IMG-2 | 图片标注 [#1180](https://github.com/HUAHUAI23/hua/issues/1180) | 3.5 | IMG-1 |
| IMG-3 | 多图拼图 [#1181](https://github.com/HUAHUAI23/hua/issues/1181) | 2.5 | IMG-1 |
| UX-GRP | 空分组、拖入分组与加入分组 [#1163](https://github.com/HUAHUAI23/hua/issues/1163) | 2.5 | REL-2 |
