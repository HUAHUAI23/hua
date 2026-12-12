# 01 · 目标架构

> 权威文档：模块边界、命名、依赖规则、进程与数据布局以本文为准。
> 背景分析与推导过程见 [hua-desktop-analysis.md](hua-desktop-analysis.md)。

---

## 1. 进程模型

```text
Electron 主进程（apps/desktop，品牌化后）
 ├─ 窗口 Renderer：harness Client（React + slots）+ Hua 客户端插件
 │     ├─ RPC：ctx.remote（typert，Host 侧 @Remote 方法）
 │     ├─ 事件：session/event 流（harness connection）
 │     ├─ 画布同步：Yjs 二进制更新通道（S1 决定是走 connection 还是独立的 WebSocket 路由）
 │     └─ 媒体：Host HTTP 路由 /hua/media/:sha256（支持 Range、强缓存）
 └─ Desktop Host 子进程（Electron RunAsNode，Cordis 插件树，profile = hua）
       ├─ harness 基座插件（agent-loop、session、tools、llm、jobs、interaction、subagent、skill、preset…）
       ├─ Hua 领域服务插件（Host 端，持有全部状态）
       ├─ Hua 工具插件（给模型）
       └─ 本地数据：$HUA_HOME
```

要点：

- **所有状态都在 Host 中**，Renderer 无状态（画布 Y.Doc 的副本除外，它只是 Host 的镜像）。Agent 的工具运行在 Host 里，因此 Agent 与人修改的是同一份数据（[ADR-0003](adr/0003-host-owned-canvas-ydoc.md)）。
- 关闭窗口后 Host 继续运行（harness 的现有行为），后台任务不会中断。

## 2. 仓库布局（fork 之后）

```text
<repo>/                         ← harness 硬分叉（ADR-0001、ADR-0014），基线标签 base/dsh-0.2.3-alpha.4
  packages/ apps/ vendor/ …     ← 基线代码（来自 harness）；分级修改规则见 §7
  apps/desktop/                 ← 允许修改（品牌、端点）
  hua/                       ← 我们的全部代码（ADR-0002）
    AGENTS.md                   ← Hua 代码规范入口（给人和 AI 编程助手）
    docs/                       ← 本目录迁入后的位置
    bundle/hua-base/         ← Hua 的 bundle（cordis.patch.yml）
    profiles/hua/            ← profile 模板
    packages/
      foundation/               ← contracts、db、test-support、ids
      media/                    ← media-store
      generation/               ← generation 服务 + adapter
      tasks/                    ← gen-tasks
      canvas/                   ← canvas、canvas-yjs、flows
      content/                  ← story-assets、documents、playbooks
      chains/                   ← chains、compiler、prompt-packs
      compose/                  ← compose（ffmpeg）
      agent/                    ← facts、policy、tool-*、presets、skills
      client/                   ← ui-layout、ui-canvas、ui-assets、ui-docs、ui-tasks、ui-cards、ui-settings-*
      cloud/                    ← account、entitlement、llm-cloud、generation-cloud、space（云空间备份引擎）
    scripts/                    ← Hua 自己的检查（品牌、依赖方向、迁移）
  reference/                    ← 只读参考代码：mina 源码、harness 原始基线（§2.1）
  cloud/                        ← 云端服务（ADR-0010）：从 mina 后端裁剪，pnpm 管理依赖，运行时为 Bun，独立部署
    api/  gateway/  admin/  openapi/
```

共享包（`@hua/contracts`、`@hua/ids`、`@hua/provider-callers`）同时被桌面端与 `cloud/` 引用，必须保持运行时中立（不使用 Node 或 Bun 专有 API）。

包名使用 `@hua/<name>`，例如 `@hua/canvas`、`@hua/tool-canvas`、`@hua/ui-canvas`。上游包保留 `@deepseek-ai/dsh-*`，不改名（[ADR-0001](adr/0001-fork-harness-in-place.md)）。

### 2.1 参考代码：`reference/`

工程师移植时要对照 mina 与 harness 原版代码，这两份代码都在本仓库的 `reference/` 下，**克隆本仓库即可本地阅读，不需要访问其他仓库**：

| 目录 | 内容 | 版本 |
|---|---|---|
| `reference/mina/` | mina 源码，直接存放在本仓库中（产品负责人确定的参考基线，不含 git 历史，与 mina 的 GitHub 无关联） | 2026-12-11 确定版本（基于 mina `8eba5577` 并含若干本地改动），不再更新 |
| `reference/dsh-base/` | harness 原始基线的只读检出，本地生成、不提交（`bash hua/scripts/setup-reference.sh`） | 标签 `base/dsh-0.2.3-alpha.4`（官方提交 `da0d984253`） |

规则：只读、不参与构建与检查；移植时把代码复制到 `hua/` 下改写，提交信息注明来源（`Refs: reference/mina/<路径>`）。详见 `reference/README.md`。

## 3. 分层与依赖规则

```text
L4  Agent 定义        presets/*、skills/*            选用哪些工具、协作标准、做法指南
L3  消费者            tool-*（给模型）、ui-*（给人）  只依赖 L2 的 Service Definition
L2  领域服务          canvas、flows、gen-tasks、generation、media-store、story-assets、documents、chains、compose、playbooks
L1  基础              contracts、db、ids、test-support
L0  harness           @deepseek-ai/dsh-*、Cordis
```

依赖规则（由 `hua/scripts/verify-deps.ts` 在 CI 中强制）：

| 包 | 可以依赖 | 禁止依赖 |
|---|---|---|
| L1 基础 | L0 的工具类包 | L2–L4 |
| L2 服务定义包 | L1、L0 | 其他服务的 **provider** 包、L3、L4 |
| L2 provider 包 | L1、L0、其他服务的**定义**包 | 其他服务的 provider 包、L3、L4 |
| L3 工具包与 UI 包 | L2 的定义包、L1、L0 | 任何 provider 包；工具包与 UI 包互不依赖 |
| L4 | L3 的公开名称（工具名）、L0 preset 与 skill | 任何实现 |
| cloud 包 | L1、L2 定义包、L0 | 其他 provider 包 |

**一个能力 = 定义 + provider + 消费者**（harness 的 capability seam）。规模较小时，定义和 provider 可以放在同一个包里；需要可替换时再拆开（例如 `generation` 的各个 adapter）。

## 4. 服务目录

| 服务（ctx 键） | 包 | 职责 | 持久化 | 里程碑 |
|---|---|---|---|---|
| `huaDb` | `@hua/db` | SQLite 连接（`node:sqlite`，WAL）、迁移、事务辅助 | hua.db | M0 |
| `mediaStore` | `@hua/media-store` | 内容寻址文件、探测、缩略图、尾帧、引用计数、GC | media/ + 表 `media_objects`、`media_refs` | M1 |
| `generation` | `@hua/generation` + `generation-*` adapter | 模型目录、ModelSpec 校验、连接池、按 API 格式调用、故障切换 | 表 `connections`（不含密钥） | M1（图）/ M2（视频） |
| `genTasks` | `@hua/gen-tasks` | 任务生命周期、提交、轮询、取消、下载入库、重启对账、桥接 `ctx.jobs` | 表 `gen_tasks`、`gen_task_resources` | M1 / M2 |
| `canvas` | `@hua/canvas` + `canvas-yjs` | Y.Doc 房间、ops、校验、PlanGraph 收敛插入、fingerprint、撤销 | 表 `canvases`、`canvas_updates`、`canvas_snapshots` | M1 |
| `flows` | `@hua/flows` | 节点与分组运行、DAG（A→B）、接续、运行态 | 表 `flow_runs`、`flow_node_states` | M2 |
| `storyAssets` | `@hua/story-assets` | Asset → Variant → Image、`@ref`、manifest | 表 `story_assets*` | M2 |
| `documents` | `@hua/documents` | 文本、剧本、分镜文档，版本，basis 依据 | 表 `documents`、`document_versions` | M2 |
| `chains` | `@hua/chains` + `compiler` + `prompt-packs` | 链目录、提示词组装、生成–解析–修复循环、编译为 PlanGraph | 表 `plans`、`plan_items` | M3 |
| `compose` | `@hua/compose` | ffmpeg 成片合成 | 表 `compose_jobs` | M3 |
| `playbooks` | `@hua/playbooks` | 剧本工作台的阶段编排 | 表 `scripts*` | M3 |
| `huaFacts` | `@hua/facts` | 每步渲染现场事实并注入（写入 Session） | Session 事件 | M1 |
| `huaPolicy` | `@hua/policy` | `tools/pre-execute`：花钱操作的估价、审批、预算 | Session 事件 | M2 |
| `huaAccount` / `entitlements` | `@hua/account`、`entitlement` | 云端登录、权益缓存 | 钥匙串 + 缓存文件 | M4 |

同时复用的 harness 服务：`llm`、`tools`、`agents`、`jobs`、`credentials`（替换为钥匙串 provider）、`attachments`（扩展媒体类型）、`subagents`、`skills`、`settings`、`remote`。

## 5. 跨进程通信约定

| 通道 | 用途 | 约定 |
|---|---|---|
| `ctx.remote`（typert） | UI 调用服务方法（查询、命令） | 每个服务提供一个 `<Name>Controller extends TypertRemoteService`，`@Remote` 方法只做适配，业务逻辑放在服务本身（见 harness `docs/cookbook/adding-a-remote-api.md`） |
| Session 事件流 | 对话、工具卡片 | 工具卡片只依赖持久化的 `tool/result` 和 `presentationMeta`；不在 metadata 中存放 React props |
| 画布同步 | Y.Doc 双向同步 | y-protocols 的 sync 与 update 消息；Host 是权威方；Renderer 的修改以 `origin = 'person'` 提交 |
| 媒体 HTTP | 图片、视频、缩略图 | `GET /hua/media/:sha256[?variant=thumb]`，支持 Range 和 ETag；不经 RPC 传输 base64 |
| 领域事件 | UI 刷新（任务进度、资产变化） | 服务发出 Cordis 事件（`hua/<domain>/<event>`），Controller 转发为订阅流 |

## 6. 本地数据布局

```text
$HUA_HOME/                  默认 ~/.hua（名称待 D3 确定）
  profiles/hua/             harness profile（插件依赖、cordis.patch.yml）
  sessions/                    harness Session 日志（harness 自己的持久化，不放进 hua.db）
  hua.db                    Hua 关系数据（WAL）
  media/ab/cd/<sha256>.<ext>   内容寻址原件
  media-derived/<sha256>/      缩略图、封面、尾帧、转码结果
  trash/                       回收站（软删除的媒体）
  backups/                     hua.db 自动备份（每日 + 迁移前，保留 7 份）
  logs/
系统钥匙串                      BYOK 密钥、云端刷新 token（ADR-0006）
```

- 所有主键使用 **UUIDv7**（按时间有序、全局唯一），带上 `created_at`、`updated_at`。**需要云空间备份的表**另外必须有 `deleted_at`（墓碑）、`rev`、`origin_device_id`，并通过 `@hua/db` 的写入辅助函数自动记录 `cloud_outbox`（[ADR-0004](adr/0004-local-first-data.md)、[ADR-0012](adr/0012-cloud-space-backup.md)）。
- 画布内容以 Yjs 二进制更新存入 hua.db，JSON 只作为导出格式；各类数据存放在哪里，见 [09 数据归属](09-data-placement.md)。
- 媒体的身份标识是 `sha256`；业务表只引用 `media_object_id`，不直接保存文件路径。
- Session 与 hua.db 通过 id 互相引用（例如 `canvases.session_id`、工具结果中的 `canvasId`），不做跨库事务。

## 7. 对基线代码（来自 harness）的修改分级

硬分叉之后不再合并上游（ADR-0014），分级的目的是**保持架构稳定**；要查看全部改动，用 `git diff base/dsh-0.2.3-alpha.4 main`。

| 级别 | 范围 | 规则 |
|---|---|---|
| 慎改 | `vendor/cordis`、`packages/core/*`、`packages/session/*`、Session 格式 | 只在扩展点确实做不到时修改；需要 ADR + 负责人批准 |
| 可改 | `apps/desktop*`、`packages/client/ui-layout` 等外壳类、`packages/bundle/*`、`attachment`、`jobs`、构建配置 | 可以直接修改；PR 说明中写明原因 |
| 优先替换 | 任何能通过 cordis.yml 停用后换成我们插件的部分 | 优先替换，而不是修改 |
| 自有 | `hua/**` | 遵守本文规则即可 |

## 8. 新增模型可见内容的规则

- 新的模型可见输入**必须**有对应的 Session 事件。`huaFacts` 通过 `agent.inject()` 注入（会落入日志），不要在 `agent/request` 里临时拼接。
- 事实只注入**摘要和变化**（例如「用户修改了 shot_03 的提示词」）；完整内容由模型通过 `canvas_read` 等工具按需读取。
- 每个工具在其 README 的「Model Experience」一节写明：模型看到什么、大致 token 开销、对 KV cache 的影响。
