# 02 — Mina 使用助手（独立 Agent）

## 1. 定位与三条硬约束

一个全局的产品专家：回答「Mina 怎么用」（配置 AI、剧本工作台、制片工作台……）。它知道用户是在哪个页面打开它的；它只读，不改任何东西，最多给一个站内跳转按钮，由用户自己点。

用户定的三条约束：

1. **独立。** 它是一套自己的 Agent：自己的模块、会话表、Agent 循环和提示词。不经过 `modules/agent`（链注册表、提示词包）、`modules/chat`（线程、durable run、WS）、`modules/agent-kernel`，也不经过画布。与它共享的只有基础设施：
   - 认证、访问控制；
   - `lib/ai`（路由后的模型、原生工具调用与文本信封回退、调用策略、错误分类、超时）；
   - `ai-routing` / `ai-credentials` / `ai-upstreams`（选凭据、号池、故障切换）；
   - 计费与会员准入、语言模型目录；
   - 前端的 `ChatMarkdown` 与 Markdown 安全、`LanguageModelSwitcher`、`@mina/ui`、i18n。
2. **AI 来源与其他 AI 系统完全一致。** BYOK 和平台都支持；平台 AI 关闭时只能用用户自己的 BYOK；积分、会员、模型可选范围都和其他对话一样。
3. **健康回退。** 向量只用平台的：平台 AI 没开（或平台没配向量模型、调用失败、余额不足）时，这一轮不用向量检索，其他功能照常。推广开就是：每一层能力缺失或故障时只影响它自己这一层（§7）。

## 2. 设计哲学在这个助手里的落地

| 原则 | 落地 |
| --- | --- |
| Agent 自由，不加规则限制 | 服务端只提供事实和工具。搜什么、搜几次、读哪几篇、读多少、要不要引用、要不要给跳转、要不要追问，都由模型决定。不规定步骤和输出格式，不按页面过滤文档 |
| 用户语义优先 | 用户的问题定义任务。页面、错误码是理解问题用的事实，不改写问题；用户问的不是当前页面的事，就照用户问的答 |
| 事实参考，事实优先 | 帮助文档是产品事实；页面、错误码、账户状态是用户处境的事实；用户的截图也是事实。模型自己的推断要与事实分开说；文档没写的，就说文档没写 |
| 信息保全，不截断 | 检索和阅读都按整节、整篇；对话历史全量带上；超出上下文窗口时做一次可见、可查的压缩，不静默丢弃；图片当前模型读不了时，如实告诉模型和用户，不悄悄扔掉 |

系统提示词由管理台维护，只写上面这些标准，不写示例问答，也不写反例。

## 3. 入口与卡片

**挂载**：`routes/__root.tsx` 的 `RootLayout` 在区分全屏工作台和 `AppShell` 之前挂 `<HelpAssistantRoot />`，所以全屏工作台里也有入口；公开页面不挂。路由切换时不卸载。

**启动钮（收起状态）**

- 40px 圆形按钮，默认在左侧、靠下。
- 位置以 `{ edge: 'left' | 'right', offset: 0..1 }` 存在 localStorage（按设备）。
- 移动超过 4px 算拖动，否则算点击；松手后吸附到较近的一侧。拖动用 pointer capture，不触发画布平移（`nodrag nopan`）。
- 不靠拖动也能移动：右键或 `Shift+F10` 打开菜单（移到左侧 / 移到右侧 / 恢复默认位置 / 隐藏）。隐藏后，可从账户菜单的「帮助助手」或用 `Shift+/` 找回。
- 全屏页面可以在路由上声明 `staticData.help.avoid` 区域，启动钮吸附时避开。

**卡片（展开状态）**

- 非模态 `Popover`，约 380×min(600, 视口高−32)。Esc 或点启动钮收起，会话保留。
- 顶部：标题、模型切换（`LanguageModelSwitcher`，规则与其他对话相同）、新对话、历史、关闭。
- 空状态：管理台为当前区域配置的常见问题，点了就发送。
- 回答：Markdown 正文；模型引用了文档就显示来源 chip（点开在卡片内显示整篇），给了跳转就显示按钮；每条回答可以点赞或点踩。
- 输入：文字和图片（截图）。
- **只在「文档搜索模式」时多一行状态**（§7）：说明当前没有可用的 AI，旁边放和其他系统一样的恢复动作（配置 AI / 开通会员 / 改用平台额度）。其余的降级用户看不到，也不需要看到。

## 4. 页面感知

- 区域枚举 `HelpAreaSchema` 放在 contracts 里（`canvas`、`studio.script`、`studio.production`、`script.workbench`、`account.ai_credentials`……、`general`），管理台给文章打标签用的是同一份。
- 路由用 `staticData: { help: { area } }` 声明，取匹配链里最深的那个；页面内的细分（工作台的阶段标签、设置页的某一节）用 `useHelpArea(area)` 在挂载期间覆盖。不读 DOM。
- 每条用户消息记录发送时的 `{ area, routeId, locale, errorCode? }`。上下文按消息记，不按会话记：用户换了页面，下一条就带新页面。
- **从报错进入**：错误 toast 和恢复卡片上放「问问助手」，调用 `openHelp({ question?, errorCode })`，把错误码和错误原文一起带过去。这是页面感知里信号最强的一种。
- **账户状态事实**（第二期）：`HelpFactsProvider` 按白名单给出账户事实，例如「LLM 连接：0 个可用」「平台 AI：关」「会员：无」。不包含密钥、地址、业务内容；在卡片上显示为可移除的上下文 chip。

这些都以事实的形式交给模型（§8），用来帮它理解用户的处境，不用来过滤或改写用户的问题。

## 5. 模块结构与边界

```
apps/api/src/modules/product-help/
  domain/            articles · releases · sections · conversations（纯类型与规则）
  content/           文章修订、设置修订、发布/回滚、按标题切节
  retrieval/         lexical.ts · vector.ts · retriever.ts（HelpRetriever，含健康判定）
  index/             embedding-spaces.ts · index-builds.ts（发布 × 向量空间）
  agent/             help-agent.ts（循环）· tools.ts · facts.ts · compaction.ts · markers.ts
  ports.ts           HelpModelAccess · HelpEmbeddingAccess · HelpUsage
  help.routes.ts · help-admin.routes.ts
apps/api/src/app/product-help-composition.ts   端口适配：lib/ai、ai-routing、ai-credentials、billing、growth
apps/web/src/features/product-help/            启动钮、卡片、会话、阅读视图、跳转注册表、openHelp
apps/web/src/features/admin/product-help/      管理台页面
```

边界由测试强制（写法同 `screenwriting/import-boundaries.test.ts`）：

- `modules/product-help` 不 import `modules/{agent,chat,agent-kernel,agent-apps,agent-capabilities,workflows,series,screenwriting,knowledge}`。
- `features/product-help` 不 import `features/{workflow-canvas,free-chat,agent-session,series-studio}`。
- 分词函数现在在知识库模块里，先挪到 `lib/text`，两边都从那里引用。

### 数据

```
help_articles               id, key, archived_at, created_by, created_at
help_article_revisions      id, article_id, locale, version, title, summary, body_md, areas text[], content_hash, created_by, created_at
help_settings_revisions     id, version, prompts {locale→text}, recommended_model, suggestions {area→string[]}, created_by, created_at
help_vector_settings        singleton 'platform', embedding_model, active_space_id, revision（向量模型是平台运维配置，不随文档发布）
help_releases               id, sequence, manifest {articleRevisionIds, settingsRevisionId}, manifest_hash, created_by, created_at
help_active_release         singleton 'platform', release_id, revision（CAS 切换；回滚 = 指回旧发布）
help_sections               id, release_id, article_revision_id, locale, heading_path text[], body, areas text[], tokens text[] GIN, content_hash
help_embedding_spaces       id, model, dimensions, created_at  —  unique(model, dimensions)
help_embeddings             space_id, content_hash, vector  —  unique(space_id, content_hash)
help_index_builds           release_id, space_id, status(queued|building|ready|failed), attempts, next_retry_at, last_error_code  —  unique(release_id, space_id)
help_conversations          id, account_id, title, model, created_at, updated_at
help_messages               id, conversation_id, role, parts jsonb, context jsonb, status, release_id, retrieval jsonb, usage jsonb, error jsonb, created_at
help_compactions            conversation_id, through_message_id, summary, created_at
help_feedback               message_id PK, account_id, rating, note, created_at
```

- `help_embeddings` 以「向量空间 + 节内容哈希」为键。发新版本时，只有内容变了的节需要重新向量化。
- `help_messages.retrieval` 记录这一轮实际用了哪种检索、为什么（§7），管理台可以查。

## 6. AI 来源：与其他 AI 系统一致

### 语言模型

`HelpModelAccess` 的适配器直接用其他对话的同一套路径：

- `AiCredentialResolver.resolveActive({ accountId, capability: 'llm' })` 选择来源：平台 AI 开时，按用户的选择用平台或 BYOK；关时只有 BYOK。
- 会员准入、`PlatformLanguageModelsService.assertSelectable`（平台可选模型）、`estimateTokenCharge` 计价、积分扣费：平台来源计费，BYOK 不计费。全部与其他对话相同，代码复用，不复制。
- 错误按 `lib/ai` 的统一分类，带 recoveryKind。会员拒绝、未配置 AI 时，卡片里显示与其他系统相同的恢复动作；与此同时自动给出文档搜索结果（§7）。
- 模型按会话保存（`help_conversations.model`），卡片顶部可以切换。默认模型：平台来源时用管理台推荐的帮助模型（必须是平台可选模型）；BYOK 来源时用账户的默认语言模型。

### 向量模型：只用平台的

向量的**建立和检索都只用平台的向量模型**，用户的 BYOK 不参与。这样所有账户用的是同一个向量空间、同一份索引，不存在「不同账户、不同模型、不同索引」的问题。

- **配置**：平台渠道（`ai-upstreams`）增加 `embedding` 能力（OpenAI 兼容的 `/embeddings` 格式起步），只在平台侧，不给 BYOK 连接加这个能力。管理台「帮助助手设置」从平台渠道提供的向量模型里选一个。
- **可用条件**：平台 AI 开着，且配了向量模型。平台 AI 一关，向量检索就不可用，这一轮退回文字检索（§7）；已建好的索引保留，平台重新打开后接着用。
- **计费**：
  - 平台开 AI 就意味着开了积分计费。用户提问时那一次查询向量化，按向量模型的定价规则（输入 token）从用户积分扣，准入与其他平台调用相同。用户用 BYOK 的语言模型回答时也是这样：向量是平台的，就走积分。
  - 余额不足或准入被拒，不报错，这一轮退回文字检索。
  - 建索引是发布文档时平台自己的成本，不向任何用户收费。
- 创作知识库保留自己的向量绑定，以后可以迁到这个通用能力；不在本次范围内。

## 7. 检索与健康回退

三层能力，各自独立：

| 层 | 依赖 | 缺失或故障时 |
| --- | --- | --- |
| L0 文档与文字检索 | 只依赖数据库 | 一定可用 |
| L1 向量检索 | 平台 AI 开着、配了向量模型、用户通过积分准入，且当前发布的索引已就绪 | 这一轮退回 L0，其他功能不受影响 |
| L2 Agent 回答 | 有可用的语言模型凭据并通过准入 | 退回「文档搜索模式」：L0（L1 可用时也用上）直接列出相关章节，并显示恢复动作 |

| 语言模型 | 向量 | 这一轮的形态 |
| --- | --- | --- |
| 可用 | 可用且索引就绪 | Agent + 混合检索 |
| 可用（平台或 BYOK） | 平台 AI 关 / 没配向量模型 / 余额不足 / 索引构建中 / 向量调用失败 | Agent + 文字检索 |
| 不可用 | 任意 | 文档搜索模式 |

机制：

- **只有一个生效的向量空间。** 空间按「模型 + 维度」区分，`help_vector_settings.active_space_id` 指向当前用的那个。
- **索引在发布时由平台构建。** 发布文档后，为当前空间构建这一版的索引（`(release, space)` 唯一）；构建完成前这一版用文字检索。因为有内容哈希，只需要处理改过的节。
- **换向量模型时，建好再切换。** 管理员换了向量模型，先在后台为新空间建好当前发布的索引，建好之后再切 `active_space_id`；切换前查询仍用旧空间，所以不会出现空窗期。
- **故障熔断。** 查询向量化的超时很短。超时、限流或鉴权失败时，这一轮退回文字检索，并按空间退避（`next_retry_at`），避免每一轮都等一次失败。索引构建失败时按次数退避重试，管理台能看到原因。
- **降级也是事实。** 这一轮实际用了哪种检索、为什么，记进 `help_messages.retrieval`；同时作为事实告诉模型，例如「本轮检索只按关键词」。模型据此自己决定要不要换同义词、换说法多搜几次。缺少向量时，正是靠模型自己的理解力补上检索。

## 8. Agent 循环

**每一轮的上下文**（按缓存稳定性从前到后排）：

1. 系统提示词：当前发布的设置修订，只写标准。
2. 文档目录：当前语言全部文章的标题、摘要和区域。一次发布内不变，可以命中提示词缓存。
3. 跳转目的地注册表：键和显示名。
4. 事实块：页面区域与路由、错误码与错误原文、语言、当前模型能不能读图、本轮检索方式（第二期加账户事实）。
5. 预取：用用户本轮原话检索出的若干整节，作为起点；页面区域只影响这里的排序。
6. 全部对话历史（如有压缩点，从压缩摘要开始），以及本轮的文字和图片。

**工具**（只读）：

- `search_help({ query, area?, locale? })`：返回整节和它的出处；检索方式由 §7 的健康状态决定。
- `read_article({ key })`：返回整篇。

工具名避开 `reference` 一类的字样：sub2api 中转会拒绝包含这类字样的工具名。原生工具调用与文本信封回退用 `lib/ai/tool-calling`，循环在本模块里自己写，不 import agent-kernel。

**不设行为规则。** 提示词里不规定步数、必须引用或必须先搜索。服务端只有和其他 LLM 调用相同的存活超时与调用上限，作为故障保护。

**输出**：自由的 Markdown。模型想引用来源时写 `[[source:<sectionId>]]`，想给跳转时写 `[[go:<destination>]]`，服务端解析成消息片段；不认识的 id 原样保留为文字，不报错也不重试。跳转目的地是前端注册表（`account.ai_credentials`、`script.new`、`canvas_assistant.open`……），按钮只在用户点击时导航。

**传输**：

- 发送 = 一个流式响应（SSE）。助手消息边生成边合并写库。
- 连接断开后，这一轮仍在服务端跑完并落库，前端重新拉取会话即可；可以取消。
- 不需要跨副本续流，所以不用 chat 的 WS 与 relay。

**压缩**：帮助会话通常很短。超出窗口时，把较早的轮次压成一条事实摘要写进 `help_compactions`，在会话里显示为一个可展开的标记，不悄悄丢弃。

**图片**：当前模型读不了图（语言模型目录里 `vision=false`）时，事实块写明「用户附了一张图，当前模型看不到」，卡片也提示用户换一个能读图的模型。

## 9. 管理台

| 页面 | 组 | 内容 |
| --- | --- | --- |
| 帮助文章 | 内容（operate） | 列表：标题、语言、区域 chip、「有未发布修改」标记。编辑器：Markdown 双栏预览、区域多选、摘要 |
| 帮助发布 | 内容（operate） | 与当前发布的差异；发布；历史发布与回滚；当前向量空间的索引状态，失败的可以重试 |
| 帮助反馈 | 内容（operate） | 点踩的回答；每轮的检索方式分布；从这里直接新建或编辑文章 |
| 帮助助手设置 | AI（administer） | 各语言的系统提示词；推荐的平台帮助模型；平台向量模型（换模型时显示新索引的构建进度）；各区域的常见问题 |
| 试问 | AI（administer） | 选区域、语言和模型来源，对草稿或当前发布提问；显示模型调用了哪些工具、读了哪些节、这一轮的检索方式 |

助手不再需要单独的限速：它的计费与其他对话相同。

初始内容：仓库里放 `docs/help/{zh-Hans,en}/*.md`（用 frontmatter 写区域），由种子脚本导入为第一版。之后以管理台为准。

## 10. 与画布助手的关系

两者互不引用，代码上没有共同的 Agent 部分，也不互相调用。

前端的跳转目的地注册表里可以有一项「打开画布助手」，和「去 AI 设置」「新建剧本」是同一类：用户在画布页面上问 Mina 助手「帮我改这个节点的提示词」时，Mina 助手不改，而是回答「这件事用右上角的画布助手」，并附一个按钮，点了就打开右侧的画布助手栏。这只是一个界面上的打开动作，两边之间不传任何数据。不需要的话可以不放这一项，两个助手就完全没有交集。
