# 07 · Backlog（M0–M2）

> 卡片编号与看板一致。估时以人日计。「依赖」中列出的任务完成，或者已有 fake，卡片才能进入 Ready。
> M3 及以后的 backlog 在 M2 中期细化。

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
| F7c | `@hua/test-support`（从 F7d 样板的测试装配中提取） | E4 | 1 | F7b、F7d |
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
| TSK-1 | 任务表、状态机、提交与下载入库、幂等、桥接 `ctx.jobs` | E2 | 4 | GEN-1、MED-1 |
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
| FREECHAT-1 | 自由对话补充能力：从 mina free-chat 移植知识库与预设提示词（作为插件） | E4（M2 末）或顺延到 M3 | 4 |
| E2E-M2 | 「三镜头短片」演示脚本自动化 | E1 | 3 |

## M3 / M4 预览（M2 中期细化）

- **M3**：CHN（按链拆分：screenplay、style、assets_extract、storyboard、shots_compile、review、watch）、编译器与提示词包移植、AIGC 导演 preset 与 skills、CMP 成片合成、参考片复刻、PLY 剧本工作台。
- **M4**：从 mina 后端裁剪出云端服务（accounts、growth、payments、billing、pricing、ai-routing）、AI 网关、权益签发、目录与提示词下发；桌面端的账号、权益、云端 adapter 插件。
