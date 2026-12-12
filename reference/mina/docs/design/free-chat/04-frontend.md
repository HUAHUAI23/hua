# 04 — 前端架构与交互

> 视觉遵循 `docs/ui-design.md`（ink 主按钮、细线、32px 控件、无阴影位移渐变、
> 不用 backdrop-blur）；只用 `@mina/ui` 组件；所有文案走 paraglide i18n。
> 交互对齐 ChatGPT / Claude：读起来像一篇文章，操作藏在悬停里，键盘可达。

## 1. 路由与导航

| 路由 | 页面 |
|---|---|
| `/chat` | 空状态：居中输入框 + 提示词集选择 + 该集的提示词选择 + 模型选择；发出首条消息即创建对话并跳转 |
| `/chat/$conversationId` | 对话页 |
| `/chat/presets` | 提示词库管理（亦可从对话内的提示词选择器「管理」进入） |

导航：`workspaceSections` 的「创作」组，在「自由画布」之后加
`{ icon: MessagesSquare, label: m.app_nav_free_chat(), to: '/chat' }`；快速跳转
（⌘K）同时收录“新建对话”。i18n：`app_nav_free_chat` = “自由对话” / “Free chat”。

## 2. 页面布局

```text
┌ 全局侧栏 ┐┌ 会话列表 260px ─┐┌──────────── 对话主区 ─────────────┐┌ 时间线 220px ┐
│ 创作      ││ [+ 新建对话] ⌘⇧O ││ 标题 ✎   [线程 2 · 毒舌评审 ▾] [模型▾]  ││ 线程 1      │
│  剧本     ││ 🔍 搜索标题       ││                 [产出物 3] [时间线] [+新建]││  · 写个人物… │
│  制片     ││ 置顶              ││ ── 线程 1 · 编剧顾问 ──────────────── ││  · 再狠一点  │
│  自由画布 ││  ○ 短剧开发 0423  ││  用户：…                              ││ 线程 2      │
│ ▸自由对话 ││ 今天              ││  助手：…   [复制][重来][★收录][⋯] ‹1/2›││  · 挑毛病    │
│  …        ││  ◌ 人物小传打磨 ⟳ ││ ── 线程 2 · 毒舌评审 · 携带最近 2 轮 ─ ││ ★ 人物小传   │
│           ││  ● 世界观 （未读）││  …                                    ││             │
│           ││ 昨天 …            ││ ┌────────────────────────────────────┐││             │
│           ││                   ││ │ @人物小传  ×                        │││             │
│           ││                   ││ │ 输入…                       [⏎] │││             │
│           ││                   ││ │ 线程 2 · 毒舌评审 ▾   📎             │││             │
└───────────┘└───────────────────┘└────────────────────────────────────────┘└────────────┘
```

- 图中为了说明把两个线程都画成展开；实际默认只展开当前线程，其他线程收成一行（§4.2）。
- 会话列表在主区左侧（主流位置），可折叠；**右上角另有「新建对话」**（README Q2）。
- 消息列宽 `max-w-3xl` 居中；时间线与产出物是头部按钮打开的浮动卡片（见 `07-ui-upgrade.md`「头部与浮动卡片」）。
- 窄屏（<1024px）：会话列表变抽屉，时间线卡片浮在对话上，产出物面板全屏 Sheet。

## 3. 组件与目录

```text
apps/web/src/features/chat-core/          ← M0 从 workflow-canvas/agent-chat 抽出的共享层
  api/  chat-ws.ts  chat-event.ts  use-chat-messages.ts  prepare-draft-attachment.ts
  domain/  chat-stream-consumer.ts  chat-message-cache.ts  agent-markdown-security.ts  clipboard.ts
  components/  ChatMarkdown.tsx  ChatAttachmentChip.tsx  ThreadModelSwitcher.tsx
apps/web/src/features/free-chat/
  api/      free-chat-client.ts  free-chat-keys.ts  use-conversations.ts  use-conversation.ts
            use-free-chat-account-events.ts  use-lanes.ts  use-outputs.ts  use-presets.ts
  domain/   conversation-groups.ts（今天/昨天/7 天/更早）  lane-dividers.ts  lane-segments.ts
            context-markers.ts  carry-defaults.ts  outline.ts  output-mention.ts  message-versions.ts
  components/
    FreeChatPage.tsx  ConversationSidebar.tsx  ConversationListItem.tsx
    ConversationHeader.tsx  LaneSwitcher.tsx  NewLaneDialog.tsx  CarrySourcePicker.tsx
    LaneDivider.tsx  LaneSegmentRow.tsx  ContextMarker.tsx  LaneCarryDetails.tsx
    LaneSummaryCard.tsx  CompressionOptions.tsx  ContextSettingsPopover.tsx  CompactionMarker.tsx
    CompactionSheet.tsx
    MessageTimeline.tsx  FreeChatMessage.tsx  MessageActions.tsx  VersionPager.tsx
    ContextNotice.tsx  FreeChatComposer.tsx  OutputMentionMenu.tsx  OutputRefChip.tsx
    CollectOutputDialog.tsx  OutputsPanel.tsx
    FloatingPanel.tsx  OutlinePanel.tsx  EmptyConversation.tsx
    presets/  PresetLibraryPage.tsx  PackList.tsx  PresetList.tsx  PresetEditor.tsx
              PresetPicker.tsx  ImportPackDialog.tsx
```

M0 的抽取只是挪位置 + 改 import，画布对话行为不变；`free-chat` 不 import
`workflow-canvas/**`。

## 4. 交互细节

### 4.1 会话列表

- 分组：置顶 / 今天 / 昨天 / 7 天内 / 更早；无限滚动（keyset）。
- 状态：生成中显示转圈；生成完成且未查看显示圆点（`docs/ui-design` 的状态点规范）。
- 悬停菜单：重命名、置顶 / 取消置顶、导出 Markdown（P2）、删除（10 秒撤销 toast）。
- 账户级 WS 推送直接 `upsert` 列表缓存，不整表重取。

### 4.2 时间线：当前线程展开，其他线程收起

```text
 ▸ 线程 1 · 编剧顾问 · 14 条 · ★2 · 已带入 3 轮                      ← 收起行
 ▸ 线程 2 · 毒舌评审 · 6 条 · 作为参考记录带入                        ← 收起行
 ── 线程 4 · 编剧顾问（当前） · 带入：线程 1 的 3 轮 + 线程 2 参考记录 ──
 ┃ 用户：…                  ← 左侧细色条 = 这条在当前线程的上下文里
 ┃ 助手：…
   用户：…                   （当前线程自己的消息不加色条，本来就在上下文里）
```

- 初次打开时，**当前线程默认展开，其他线程默认收成一行**。所有线程均提供相同的折叠箭头，当前线程和“只看此线程”也允许手动收起：
  线程名、条数、产出物数、与当前线程的关系（已带入 N 轮 / 作为参考记录 / 未带入）。
  点击标题展开或收起；线程详情由标题旁的独立菜单打开，保留“当前”标识。
  折叠只控制显示，不改变发送目标或 AI 上下文。按对话在当前浏览器保存线程折叠状态及阅读锚点；分页补入消息、流式更新不重置选择，刷新尽量恢复位置。
  主动切换或发送时展开目标线程；用户随后收起则保持收起，标题显示“生成中”或新回复提示。时间线定位先展开对应线程并清除冲突筛选，再滚动到消息。
- **上下文标记**（`ContextMarker`）：被当前线程以对话轮次带入的消息左侧有细色条；
  以参考记录带入的用另一种样式（虚线），悬停说明“作为参考记录带入，AI 只当资料看”。
  颜色走语义 token，不用原始色板。
- 切换当前线程后，展开 / 收起与标记随之重算（`domain/lane-segments.ts`、
  `domain/context-markers.ts` 纯函数，输入是线程的 `seed` 与参考记录的 `sourceUserOrders`）。
- 当前线程分隔条可点开：提示词摘要（隐藏包只显示名称）+ 携带详情（来源、方式、
  参考记录全文，来自 `GET lanes/:laneId/carry`）。
- 线程第一次出现时，若有助手提示词，在分隔条下渲染一个可折叠的“开场”气泡
  （浅色、标注“提示词”，不是可操作的消息）。
- 只看某线程：线程菜单顶部的“查看：全部 / 线程 1 / 线程 2…”；过滤后其他线程不出现，
  空隙处显示“此处省略其他线程的 6 条消息”。
- 收起的段只用大纲数据渲染（条数、产出物数），**不加载消息正文**；展开时按
  `aroundOrder` 取该段。长对话分页向上加载，每条消息容器 `content-visibility: auto`
  + `contain-intrinsic-size`，不引入虚拟列表库。

### 4.3 消息操作（悬停出现，最新一条常显）

| 消息 | 操作 |
|---|---|
| 助手 | 复制（Markdown 原文）· 重新生成（直接使用当前模型）· ★ 收录为产出物 · 引用到输入框 · 从这里分叉· `‹ 2/3 ›` |
| 用户 | 复制 · 编辑（最新一轮：就地；更早：“编辑后在新线程继续”）· 从这里分叉· `‹ 1/2 ›` |
| 失败 | 恢复卡片（现有 `GenerationRecoveryCard`：重试 / 换模型 / 去配置连接）|
| 生成中 | 输入框的发送键变停止；消息下显示首包等待 / 流式状态 |

- 复制成功给 1.6s 的 ✓ 反馈（同现有 `AgentOutputActions`）。
- 有选区时浮出“收录选中内容 / 引用选中内容”小条。
- 键盘：`⌘⇧O` 新建对话、`⌘⇧C` 复制最后一条回复、`↑` 编辑最后一条用户消息、`Esc` 停止。

### 4.4 线程切换

`LaneSwitcher`（头部 + 输入框左下角同一个组件）：

```text
┌ 切换线程 ────────────────────────┐
│ 当前对话的线程                     │
│  ✓ 线程 2 · 毒舌评审      8 条     │
│    线程 1 · 编剧顾问     14 条     │
│ ──────────────────────────────── │
│ 我的提示词                         │
│    编剧顾问 · 结构与人物            │
│    毒舌评审 · …                    │
│ 短剧开发                           │
│    结构顾问 · 检查故事结构          │
│    对白编辑 · 让台词更有潜台词      │
│ ──────────────────────────────── │
│  ⚙ 管理提示词库                     │
└──────────────────────────────────┘
```

Search includes every prompt set. Selecting a prompt creates a lane without changing the conversation pack, existing lane snapshots or carried history. The new-lane form reuses the same grouped prompt picker.
选中一条提示词后打开 `NewLaneDialog`：

```text
新线程 · 编剧顾问
历史   ○ 沿用当前线程   ○ 最近 [ 6 ▾ ] 轮   ○ 空白开始   ◉ 自定义选择
      ┌──────────────────────────────────────────────────────────────┐
      │ 线程 1 · 编剧顾问（同一提示词）  [全部 ▾]   按对话轮次 ▾       │
      │   ☑ 写个人物小传…        ☑ 再狠一点…        ☐ 换个结局…        │
      │ 线程 2 · 毒舌评审                  [最近 3 轮 ▾] 参考记录 ▾      │
      │                                            内容：只带 AI 回答 ▾ │
      │ 线程 3 · 世界观                    [不带 ▾]                     │
      └──────────────────────────────────────────────────────────────┘
      按对话轮次 3 轮 · 参考记录 3 轮 · 约 6.1K tokens（模型窗口 128K）
      ☐ AI 整体压缩为参考摘要
         保留最近 [ 2 ▾ ] 轮原文 · 篇幅 [标准 ▾] · 模型 [DeepSeek Flash ▾]
         压缩重点（可选）[ 重点保留人物设定和已否决的方案            ]
         待压缩约 38K tokens → 摘要约 4K tokens
名称   编剧顾问 2
                                              [取消] [开始新线程]
```

- 四种历史方式：沿用当前线程（= 当前线程此刻看得到的全部）/ 最近 N 轮 / 空白 /
  自定义选择。默认“沿用当前线程”，回车即开始，熟练用户一步完成。
- 自定义选择（`CarrySourcePicker`）：每个已有线程一行，选“全部 / 最近 N 轮 / 挑选轮次 /
  不带”；挑选轮次时展开该线程的提问列表（来自大纲数据）逐轮勾选。
- 带入方式按 01 §3.3 自动给默认：同一提示词 → 按对话轮次；不同 → 参考记录。
  可逐行改；参考记录可选“问答都带 / 只带 AI 回答 / 只带用户消息”。
- 底部实时显示两种方式各自的轮数与 token（`POST carry-preview`，防抖 200ms）；超出
  窗口时提示会丢掉最旧的几轮。
- 轮数用项目的 `PresetNumberField`（3 / 6 / 10 / 自定义）；
- 输入框里输入 `/` 唤起同一个提示词列表（键盘流）。
- 「AI 整体压缩为参考摘要」对四种历史方式（空白除外）都可勾选，作用于选中范围中
  “保留最近 N 轮”以外的全部内容；模型默认对话当前模型，可换便宜的；预估数字同样来自
  `carry-preview`。
- P2：自定义选择里的「让 AI 推荐」——一次性勾选建议轮次，确认后照常冻结（01 §3.4）。

**参考摘要卡片**（`LaneSummaryCard`，位于新线程分隔条下方）：

```text
── 线程 4 · 编剧顾问 · 带入：AI 摘要（线程 1–3 共 40 轮）+ 最近 2 轮原文 ──
┌ 参考摘要 · 压缩线程 1–3 的 40 轮 · 标准 · 约 3.8K tokens ───────── ‹1/2› ┐
│ 生成中… 压缩 2/3 段                                                      │
│ （流式正文，可展开 / 收起）                                                │
│                                     [停止] / [重新生成 ▾] [编辑] [复制]   │
└──────────────────────────────────────────────────────────────────────┘
 输入框：正在压缩历史…（发送键禁用）            [不等了，直接带入原文]
```

- 生成过程与普通回复一样可以关窗离开，回来继续看；
- 线程第一条消息发出前可重新生成（可改篇幅 / 重点 / 模型）或编辑，之后卡片显示“已固定”，
  只保留复制与收录为产出物；
- 失败时卡片换成恢复卡片：重试 / 改为原文带入 / 删除这个线程；
- 被压缩的那些消息在其他线程的收起行上标注“已压缩进线程 4 的摘要”，上下文色条用第三种样式。

### 4.5 产出物

- 收录：`CollectOutputDialog` —— 名称（默认回复首个标题或首行）、正文预览（可在此
  微调后再收录）、来源说明。名称重复时就地提示，不弹错误。
- 头部「产出物 3」打开右侧 `OutputsPanel`：列表（名称、来源线程、字数、时间）；
  每项操作：引用到输入框、复制、编辑、重命名、定位来源、删除；编辑器为纯文本 +
  Markdown 预览切换，保存产生新修订，可查看修订列表。
- 引用：输入 `@` 弹出 `OutputMentionMenu`（模糊搜索名称，↑↓⏎），选中后在输入框
  上方出现 `OutputRefChip`；也可以从产出物面板或消息上的“引用”加入。发送后用户
  消息里以标签呈现，点击可预览当时引用的那一版。
- 引用总量超过上下文预算时，发送前在输入框内提示（使用 `estimateTokens` 本地估算），
  服务端仍以 `FREE_CHAT_CONTEXT_TOO_LARGE` 为准。

### 4.6 时间线（代码与接口中仍称 outline）

- 内容：每个线程一组；组内是该线程的用户提问（`preview`），产出物以 ★ 标在来源提问下；
  长对话时组可折叠。
- 当前位置高亮（IntersectionObserver 观察消息锚点）；点击平滑滚动，未加载则先
  `aroundOrder` 取页。
- 数据来自 `/outline`，WS 新消息到达时本地追加，不重取。

### 4.7 上下文提示

- 有裁剪时在该轮助手消息上方显示 `ContextNotice`：“较早的 12 轮未发送给模型”，
  点开说明并提供“开一个携带最近 N 轮的新线程”。
- 运行详情（复用 trace 对话框）多一个“上下文”标签：线程、提示词修订、包含 / 省略
  的消息数、估算 token。

### 4.7.1 自动压缩设置与展示

对话头部「⋯ → 上下文设置」（`ContextSettingsPopover`，线程菜单里同一组件做线程级覆盖）：

```text
上下文设置 · 本对话
自动压缩          [开 ●]
  超过  [ 20 ▾ ] 轮后压缩较早的对话      （10 / 20 / 30 / 自定义）
  保留最近 [ 6 ▾ ] 轮原文
  篇幅  [标准 ▾]     模型 [跟随对话 ▾]
  ⓘ 达到阈值后，下一次发送时先整理上下文再回复，那一轮会稍慢几秒。
  设为我的默认  ☐
线程 4 单独设置   [跟随对话 ▾]
```

- 一行说明告诉用户“什么时候发生、有什么代价”，其余细节收在默认值里；
- 当前线程距离下次压缩的轮数，在输入框左下角线程标签的悬停卡片里显示（“再过 5 轮压缩”）。

时间线：

- 压缩点一行 `CompactionMarker`：`已压缩线程 4 的第 1–14 轮 → 摘要 v2 · 查看 · 编辑 · 撤销`；
  “查看”打开右侧 Sheet 显示摘要与折叠范围；编辑保存后显示“之后的回复将使用新摘要”。
- 被折叠的消息色条换成“已压缩”样式，消息照常可读、可复制、可收录。
- 触发压缩的那一轮，运行时间线先出现“整理上下文…”步骤，再开始流式回复；压缩失败时消息上方
  显示 `ContextNotice`：“这次没能压缩，较早的 8 轮未发送给模型；下一轮会再试”。
- 线程菜单「立即压缩」→ 可见压缩卡片（同 §4.4 的参考摘要卡片）。

### 4.8 提示词库管理（`/chat/presets`）

按 `settings-ui-requirements` 的标准：

```text
┌ 提示词库 ──────┐┌ 提示词 ─────────────┐┌ 编辑：编剧顾问 ─────────────────────────┐
│ 我的提示词  12 ││ ⠿ 编剧顾问   结构与人物 ││ 名称       [编剧顾问                ]   │
│ 短剧开发     5 ││ ⠿ 毒舌评审   只挑问题   ││ 一句话说明 [结构与人物              ]   │
│ + 新建库       ││ ⠿ 分集策划   …         ││ 系统提示词                     3,240 字 │
│ ⤓ 导入         ││ + 新建提示词          ││ ┌──────────────────────────────────┐ │
│                ││                        ││ │ …                                │ │
│                ││                        ││ └──────────────────────────────────┘ │
│                ││                        ││ 助手提示词（开场）                  420 字 │
│                ││                        ││ ┌──────────────────────────────────┐ │
│                ││                        ││ └──────────────────────────────────┘ │
│                ││                        ││ 修订 r4 · 2 个线程正在使用 r3           │
│                ││                        ││        [在新对话中试用] [放弃] [保存]   │
└────────────────┘└────────────────────────┘└────────────────────────────────────────┘
```

- 三栏，拖拽排序（库、组），复制组（可跨库），删除需确认；
- 每个字段一行说明它会放在什么位置（“系统提示词：每次请求的最前面”，
  “助手提示词：作为 AI 的第一句话放在历史之前”）；
- 导出：库菜单 →「导出 JSON」；导入：`ImportPackDialog` 拖入文件 → 预览 → 导入为新库；
- 未保存离开有确认；`⌘S` 保存。

## 5. 状态与缓存

- React Query key：`['free-chat', 'conversations']`、`['free-chat', 'conversation', id]`、
  `['free-chat', 'messages', id, laneFilter]`、`['free-chat', 'outputs', id]`、
  `['free-chat', 'outline', id, laneFilter]`、`['free-chat', 'packs']`、`['free-chat', 'preset', id]`。
- 流式消息沿用 chat-core 的 `chat-stream-consumer`（按 runId / attempt / sequence 去重）。
- 输入框草稿按 `(conversationId, laneId)` 存 `localStorage`（try/catch，失败静默）。
- 乐观更新：发送（clientMessageId）、改名、置顶、收录；失败回滚并 toast。

## 6. 测试

- 单测（`apps/web` 内 `bun test`）：`lane-dividers`、`lane-segments`、`context-markers`、
  `carry-defaults`、`conversation-groups`、`outline`、`output-mention`、`message-versions` 纯函数。
- Playwright `playwright.free-chat.config.ts`（假模型）：新建对话 → 关闭页面 → 重开看到
  完整回复；开新线程（最近 2 轮）→ 运行详情只含 2 轮；线程 4 自定义选择线程 1 全部 + 线程 2 参考记录 →
  请求里线程 2 以 `<reference_transcript>` 出现且不含线程 2 的系统提示词；勾选 AI 压缩 → 关闭页面 →
  重开看到完成的摘要卡片，发送后请求里只有摘要 + 最近 2 轮原文；开启自动压缩（N=4，K=1）连发 5 轮 →
  第 5 轮运行时间线出现“整理上下文”，请求里是摘要 + 最近 1 轮 + 当前轮，时间线出现压缩点；切换线程后收起 / 色条正确；收录 → 另一线程 `@` 引用 →
  请求里含正文；重新生成出现 `‹ 2/2 ›`；大纲跳转到未加载消息；导出再导入提示词库。

## 2026-10-23 interaction update

The new-conversation gallery, separate project workspace and manual-save workflow above
are superseded by [07 — UI upgrade](./07-ui-upgrade.md): composer-level prompt selection,
sidebar project folders and debounced, serialized prompt autosave.


### Conversation interaction refinement

Assistant replies expose copy, regenerate, collect, quote and branch as direct controls.
Run details expand inline before the reply. Messages with step snapshots reuse the
production workbench’s `AgentRunTimeline`, including nested model-call details and lazy
trace queries; older messages use an inline disclosure with `TraceCallDetails`. There is
no trace dialog or conversation-wide trace selection state.
Regeneration uses the current model, chosen in the conversation header.

Desktop outputs reserve a document column instead of blocking the conversation with an
overlay. The outline returns when this column closes. Below 768 px, the same content uses
the shared full-width sheet. Document rows show file icons, clean Markdown excerpts,
source and modification metadata, with a direct reference action. Reading has a 20 px
document title, 14 px / 28 px Markdown body and top actions. List and body scroll separately
from the conversation; revision bodies load on demand through React Query.
