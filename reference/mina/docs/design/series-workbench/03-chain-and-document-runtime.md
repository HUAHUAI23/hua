# 03 — 链路复用与文档运行时

原则（README S3/S5）：工作台不新建 AI 通道。每个阶段动作 = 向某个
chat thread 发一条带 `chainKey`（和可选 `documentTarget`）的消息，
其余全部是现有 durable run 机制。本篇只描述增量。

## 1. 项目级 thread

剧本规范化发生在任何一集画布存在之前，需要项目级 thread：

- `chat_threads.project_id`（02 篇）；`workflowId` / `projectId` 互斥。
- 路由授权：project thread 走 project 资源 grant（editor 发言），
  owner-pays 与共享画布 thread 同规则（thread 归 owner account）。
- `GenerateAssistantMessageInput` 不变——链一直是从 `input.thread` 拿
  workflowId 的，现在 thread 上多一个 projectId。
- `resolveAssetScope` 增加一个入口：thread 带 projectId 时直接返回
  `{ type: 'project', id }`；带 workflowId 时维持现有
  membership 解析。产物：项目级 thread 里 writing/assets 链的资产
  manifest、style、generation profile 全部自然可用。

工作台阶段 thread 的查找/懒建：
`GET /api/chat/threads?projectId=&purpose=series_script`，无则创建。
风格绑定使用独立的 `purpose=series_style` 项目 thread，位于总剧本之后、
分集之前；`style.bind` 只读取剧本 thread 中 `batch.index=1` 的首个成功
assistant document part，后续追加批次不会改变项目风格。清除风格后重新生成
仍使用同一首批来源。
风格阶段的嵌入式 composer 同时显式固定 `chainKey=style.bind`；thread purpose
负责隔离会话，fixed chain 负责保证每一条手工输入都执行风格绑定，而不会受
画布全局链选择或阶段切换残留状态影响。
集级阶段直接复用该集画布的普通 thread 列表（`purpose='episode'`
标记工作台创建的那条，但用户从画布聊天面板发起的消息效果等价——
这正是「共享同一 AI 通道」的验收方式）。

## 2. documentTarget：writing 链结果落库

```text
CreateChatMessage.documentTarget?: { docType, episodeId? }
        │  chat.service 校验（scope 内 episode 归属、docType 与链兼容）
        ▼
chat_assistant_runs.document_target jsonb   （durable，重试不丢）
        ▼
链执行不变，产出结构化 document part
  - `text` 是 `<mina-script>` 正文
  - `outline` 是 AI 依据剧情语义生成的 episode/scene 元数据
  - 导入批次额外带 `batch: { index, label }`
        ▼
run 终态提交事务内：storyDocumentsService.saveFromRun()
  - 定位 (scope, docType, episodeId) 当前稿；无则建，有则 version+1
  - 被替换的旧稿追加进 story_document_revisions（手动 PUT 同规则）
  - 写 source_thread_id / source_message_id
  - 与 assistant message 落库同事务（复用 AI_RESPONSE_PERSIST_FAILED 语义）
        ▼
chat.thread WS 发 `chat.document.updated { documentId, docType, episodeId, version }`
  （工作台直接失效 documents/episodes 查询；另设 React Query 兜底）
```

选择服务端落库而非客户端搬运的理由：documents 是服务端数据（对比
canvas 的 Yjs 客户端所有权）；发消息的客户端可能在结果完成前关闭；
多客户端不需要去重。**待讨论问题 3**：documentTarget 也可以绑定在
thread 上（阶段 thread 天然只服务一份文档）。v1 选 message 级参数，
因为它让「画布聊天面板里补一句『再润色一遍』」也能落到同一份文档
——粒度更细且无迁移成本，thread 级可以之后作为默认值语义叠加。

**隐含读取（改稿的默认语义）**：带 `documentTarget` 的消息在上下文
装配时自动加载目标文档当前稿（存在时）作为 `## Current document` 段。
于是「把第三场改成夜戏」这类修改型指令天然是在现稿上迭代——每一层
（总剧本 / 分集剧本 / 分镜表）都因此获得与画布聊天一致的「反复对话
→ 逐版逼近终稿」能力，每轮回复落一个新 version。

手工编辑与链落库并存：`PUT /api/story-documents/:id` 带
`expectedVersion` 乐观并发；链落库为强写（version 单调 +1）。工作台
编辑器在 run 进行中锁定编辑（UI 层约束，不做服务端锁）。

## 3. 新链 `writing.episode_breakdown`

```text
key: writing.episode_breakdown   family: writing   resultKind: episode_changes(新)
contextNeeds: { attachments: false, generationProfile: false, history: true,
                storyAssets: false, styleProfile: false, documents: master_script(新, 见 §4) }
```

执行流（一条链一个目录）：

```text
phase breakdown.generate
  输入：已经由 writing.screenplay AI 规范化并带连续「第N集」标记的 master_script
  集边界来源：规范化阶段的 AI 语义分析；本链不再重新分析或猜测大纲
  切分：按 AI 输出的集号标记确定性切分，保留正文锚点
        ▼ breakdown-rules.ts 确定性归一：number 连续性、时长估算、scriptText 非空校验
        ▼ episodesService.applyBreakdown（apply phase，事务）：
  - 按 episode_number 追加 episodes 行
  - 新集：POST 语义创建**空** workflow 并加入项目（服务端建画布行合法，
    不写画布内容）并写入 episode_script 文档
  - **追加语义（2026-08-27 修订）**：已有 episode_number 一律返回
    skipped/already_exists，不更新标题、时长或分集稿，不提供 force 路径
  - 下一批导入先追加并单独规范化新文本，再以连续集号触发同一链；旧集
    因已存在保持不变，只有新集创建画布和分集稿
        ▼ parts: [episode_changes 卡, text 摘要]
```

提示词按 prompt-pack 规范新增 `en/zh-Hans/writing.episode_breakdown.md`。

## 4. contextNeeds 增量：episode 上下文

`ChainContextNeeds` 增加：

```ts
documents?: { masterScript?: boolean; episodeScript?: boolean; storyboard?: boolean }
```

`buildChainContext` 解析顺序：thread.workflowId → `episodes.workflow_id`
反查 episode → 按声明加载该集文档；项目级 thread 只可加载
master_script。`ChainContext` 增加 `episode?: Episode` 与
`documents: { masterScript?, episodeScript?, storyboard? }`。

## 5. 现有链增强（全部是上下文/落点增强，提示词协议不动或微调）

### `writing.screenplay`（阶段 1 与集内剧本细调）
- 阶段 1 的导入/整稿修订消息带 `documentTarget:{docType:'master_script'}`
  与 `scriptOutline:true`，要求模型返回 `<mina-outline>` + `<mina-script>`
  封套。outline 只保存 AI 元数据，前端仅用 anchor 定位，不从正文正则推断。
  阶段 1 消息带 `documentTarget:{docType:'master_script'}`；
  进集后的剧本细调消息带 `documentTarget:{docType:'episode_script', episodeId}`。
  两处都是同一条链、多轮对话每轮升版（隐含读取现稿，见 §2）；集内可传
  selection 只改选区，也可不传 selection 调整全文。

- `assets.extract` 与 `writing.storyboard` 读取集内 `episode_script` 的当前
  服务端版本。手工保存或聊天修订后不需要另行定稿，下一步自然使用最新版本。

- 每次导入批次的 assistant document part 带 `batch` 元数据，作为聊天中的
  独立只读文件；master_script 仍是唯一可编辑、持续拼接的总剧本。

### `assets.extract`（阶段 4a）
- `contextNeeds.documents.episodeScript = true`：消息文本为空指令
  （如「抽取本集资产」）时，源文本取 episode_script 文档而非
  latestUserText；用户粘贴文本仍优先。
- apply 之后新增一步：集级 thread（episode 解析成功）时，把 delta 的
  created/updated/mentioned refKey 全量 upsert 进 `episode_assets`
  （source='extracted'）。放在 applyCurationOperations 同事务。
- plan 节点 assetBinding 行为不变（首次投放上画布 + 客户端回绑）。
- 投放同时把每个资产的基准变体 taskDraft 写入
  `story_assets.production_recipe`（资产卡表单初值）。

### `writing.storyboard`（阶段 4 与分镜细调）
- `contextNeeds.documents.episodeScript = true`；episode_script 注入为
  上下文段（『## Episode script』），资产 index 逻辑不变。
- **输出协议升级为稳定 shot id**（01 篇 §5）：`#shot N [sh_xxxx]`；
  协议要求保留现有 id、新镜头分配新 id、删除的镜头连行删除。修复
  循环校验 id 语法与文档内唯一性；模型漏发 id 时由确定性归一补发
  （不打断链路）。
- 工作台发消息带 `documentTarget:{docType:'storyboard', episodeId}`。
  首轮生成与后续「反复对话调分镜」是同一路径：修改型指令通过隐含
  读取在现稿上迭代升版，绑定随 id 存活。
- 输出协议不变（`#shot` 协议）；shot 稳定 id 升级（01 篇 §5 替代方案）
  留待讨论后决定。

### `production.storyboard_to_video`（阶段 5）
- `contextNeeds.documents.storyboard = true`：消息为空指令时源文本取
  storyboard 文档；显式粘贴仍优先。
- 解析走升级后的共享 parser（id 感知）；编译产物：每个 shot 的
  plan item/group 与 video 节点携带 `shotRef = { episodeId, shotId }`
  （episode 来自上下文；非集内 thread 或该行缺 id 时不带，行为与现状
  完全一致）。
  > 修订：`docs/design/asset-state-and-iteration/03-projection-identity.md` §5 已将
  > `shotRef` 改为 `{ documentId, shotId }`，镜头身份宿主从“集”迁到“文档”。
- 其余（并发扇出、资产语义召回、compile-shot、风格注入）零改动。

### 不变
`conversation.general`、`writing.novel`、`assets.curation`、
`style.bind`、`production.single_shot`、compiler、plan 持久化、
Yjs 插入协议。

## 6. 提示词包与两个入口的关系

**完全通用，由结构保证。** 提示词组装发生在 chain runtime 内
（`assembleSystemForChain`，按 accountId + chainKey + locale 取账户
激活包的链模块），与消息入口无关——工作台 CTA 和画布聊天面板发的
是同一种带 chainKey 的 chat 消息，走同一个 AgentResponder。用户对
某链的模块定制在两个入口生效一致；CTA 预置消息是普通用户消息而非
隐藏 prompt，两入口发同样内容结果相同。

新链 `writing.episode_breakdown` 按既有规范加入同一体系
（prompt-pack md 默认层 + 可覆盖模块），无特殊通道。

作用域层次（有意保持，不为工作台改动）：

| 层 | 作用域 | 管什么 |
|---|---|---|
| prompt package | 账户（单一激活包） | AI 的工作方法与输出偏好 |
| style profile | project / workflow scope | 本剧创作风格（编译期确定性注入） |
| documents / assets / episode 上下文 | project / 集 | 本剧内容事实 |

「每部剧不同风格」由 style profile 与内容上下文承担；prompt package
维持账户级。若未来出现「每项目不同工作方法」的真实需求，再做包激活
粒度下沉（独立小升级，不在本设计范围）。

## 7. 事件面

- `chat.document.updated`（新，thread WS）：documentTarget 落库后发布。
- `chat.document.updated` 到达即刷新对应总剧本/分集剧本查询，并同时失效
  项目分集列表；`episode_changes` part 到达后再切换到分集阶段。
- 资产/任务事件维持现状（story-asset workflow event publisher、
  节点运行事实流、任务轮询）。工作台不新建 WS 通道——集页面本来
  挂着该集画布的 workflow 事件流与 thread WS（05 篇）。
