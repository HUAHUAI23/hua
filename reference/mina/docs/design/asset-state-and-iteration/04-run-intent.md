# 04 — 运行意图与迭代语义（Run Intent）

对应立场 **S4**、**S5**。

---

## 1. `RunIntent` 取代 `ChatChainOptions`

今天 `ChatChainOptionsSchema = z.record(z.string(), z.union([string, number, boolean]))`
——一个什么都能塞的口袋，`scriptOutline` / `scriptBatch` / `batchIndex`
靠散落的字符串键约定（`streaming-text-executor.ts:59`、`scriptBatchMetadata`）。

换成判别联合：

```ts
export const RunIntentSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('generate') }),
  z.object({ mode: z.literal('revise'), selection: DocumentSelectionSchema.optional() }),
  z.object({ mode: z.literal('fill_gaps'), targetIds: z.array(z.string()).min(1).max(200) }),
  z.object({ mode: z.literal('confirm_asset_merges'), merges: z.array(StoryAssetMergeIntentSchema).min(1).max(50) }),
  z.object({ mode: z.literal('append'),  scriptBatch: ScriptBatchIntentSchema.optional() }),
])
```

存放位置为 `chat_assistant_runs.run_intent`；开发期直接重命名物理列，
不保留 `chain_options` 兼容层，durable run 语义不变。

### 1.1 派发规则：由产物事实决定，不由 UI 位置决定

**不为自由画布写特例**。同一条规则在三种宿主上都成立：

```text
本链路在本 thread 上有没有可寻址的上一轮产物？

  无 priorPlan 且无目标文档                → generate
  有 priorPlan 且产物声明了 identity        → revise（走诊断）
  有 priorPlan 但产物无 identity            → generate（发散，每轮新建）
  用户点名了具体 target                     → fill_gaps
  文本视图选中了一段                        → revise(selection)
```

工作台按钮的映射：

| 触发 | intent |
|---|---|
| 阶段主按钮「生成分镜/生成视频」 | `generate`（显式全量新建） |
| cut 阶段对话框输入反馈 | `revise`（无上一轮 plan 时自动回落 generate） |
| 分镜文本表/文本视图对话输入 | `revise`（有选区时携带 selection） |
| 镜头表勾选 N 行点「生成」 | `fill_gaps(shotIds)` |
| 「只生成未生成的」 | `fill_gaps(ungeneratedShotIds())` ← 死代码复活 |
| 本集资产「补齐缺图」 | `fill_gaps(variantRefKeys)`（跳过抽取模型） |
| 确认模型提出的资产合并 | `confirm_asset_merges(merges)`（跳过模型，只执行已展示的来源/目标） |

## 2. `ChainContext.priorPlan`（S4）

### 2.1 为什么必须有

对称性今天在这里断了：

```text
文档链路  当前草稿 = story_documents.content     读得到 → 真·修订
计划链路  当前草稿 = ???                          读不到 → 只能重来
```

`storyboard_to_video` 读的是 分镜表 + 剧本 + 自己的对话历史。它上一轮的
实际产出——每镜的信封原文——在 `agent_plan_items.generatedText`
（`schema.ts:1469`）里躺着，**从来没被读回过**；消息 parts 里只有
`{type:'plan', planId}` + 一句摘要，历史里也拿不到。

⇒ 用户说「提示词出现一些问题」，模型**根本不知道自己上次写了什么**。
它在盲改。

### 2.2 结构

```ts
interface ChainContext {
  priorPlan?: {
    planId: string
    byIdentity: Map<string, {
      generatedText: string    // 模型自己的信封原文（含 @ref，是它的语言）
      compiledPrompt: string   // 实际发给视频模型的编译结果（含 (图1) 渲染 token）
      handEdited: boolean      // 用户在节点表单里改过 prompt
    }>
  }
}
```

三个字段各有职责，**都要**：

- `generatedText` 是给模型看的主体。它必须看到自己的原始信封才能在同一
  语法里修订，而不是从零重写。
- `compiledPrompt` 是用户实际抱怨的东西。用户看到的是节点表单里那段
  渲染后的文字，模型看到的是信封，差一层——诊断时要对齐到用户看到的那层。
- `handEdited` 决定 upsert 要不要覆盖（见 03 §4.2）。

### 2.3 数据来源

| 来源 | 拿到什么 | 代价 |
|---|---|---|
| `agent_plans` 按 `(workflowId, chainKey)` 取最新 + `plan_graph` 的 identity | `generatedText`、identity | 一次查询，`agent_plans_workflow_idx` 已覆盖 |
| `WorkflowYjsRoomService.snapshotForWorkflow()` | 画布现状 → `compiledPrompt` + `planItemRef` 有无 | 服务端已有该能力（`workflow-yjs-room.service.ts:282`） |

`ChainRuntimeDeps` 新增一个只读的画布快照依赖。注意这不违反「服务器永不
写画布内容」——**读**快照与**写**画布是两回事，plan 仍由客户端插入。

## 3. 两段式 `revise`（S5）

### 3.1 全量重写是错的默认值

40 镜里可能只有 9 镜真的正对镜头。全量重写三个代价，一个比一个糟：

1. 40 次 LLM 调用，31 次白花；
2. **回归风险**——好的镜头被重写可能引入新问题，LLM 重写没有「只改这一处」
   的保证；
3. 已有成片的镜头 prompt 变了，用户要重跑视频才知道有没有变好。

### 3.2 诊断 → 选择 → 重写

```text
Pass 1 诊断（1 次调用）
  输入：priorPlan 的全部 compiledPrompt + 用户抱怨
  输出：{ affected: [identityKey...], reason: 每项一句 }
        ↓
UI 确认：「12 镜命中『人物正对镜头』，其中 4 镜已有成片。重写这 12 镜？」
        ↓
Pass 2 重写（12 次调用）= 内部降级为 fill_gaps(那 12 个 identity)
```

⇒ **`revise` 不是与 `fill_gaps` 并列的模式，而是「自动诊断出 targetIds
的 `fill_gaps`」。** `fill_gaps` 是唯一的执行形态。

收益：成本 40 → 13；回归面 40 → 12；用户在花钱前看到范围**和理由**
（诊断输出的 reason 是可解释性，用户能判断诊断对不对再决定跑不跑）。

用户点名时（「第 3、7 镜提示词不对」）先用确定性正则解析中文镜号、英文
shot 序号和稳定 `sh_xxxx`。命中则零诊断调用；正则未命中（例如“人物总是
正对镜头”）才补**一次**模型判断，模型只能从 priorPlan 的合法 identityKey
中返回受影响项。两条路径都先返回确认卡，再执行
`fill_gaps([sh_a, sh_b])`。

### 3.3 成本确认

诊断结果天然就是确认对话框的内容（几项受影响、其中几项已有成片）。
不需要单独设计确认机制。

## 4. `DocumentRunFrame`：读写范围对称

### 4.1 不变量

> **读的范围 = 写的范围。**

`writing.storyboard` 用 `renderContextDocuments`（给全文）却走 selection
splice（写选区），会把整份新分镜表塞进选中的那一段（见 01 §3.1）。
**正确修法不是换个函数**——换了下一个链路还会写错。

### 4.2 骨架

```text
DocumentRunFrame(chainKey, prompts, contextNeeds):
  读范围   ← documentTarget（有 selection 给选区，无则给全文）
  输出协议 ← 由读范围决定（选区 → 「只返回这一段」）
  写范围   ← 与读范围同源，物理上不可能不一致
```

`screenplay` / `novel` 已通过 `chains/shared/streaming-text-executor.ts`
走对了（`:84` 的 `input.run?.documentTarget ? documentWorkingText(...) : renderContextDocuments(...)`）；
`storyboard` 因为要做 shotId 补齐自己实现了一遍，就是在这里分的岔。
把三者收进同一个骨架，这类错误在类型层面就写不出来。

配套：`StoryboardTab` 切回表格视图时清除 `selection` state。

### 4.3 分镜按镜差量

有了 `[sh_xxxx]`，`revise` 模式的输出协议改成「只返回你改动的 `#shot` 块」，
落地按 shotId merge 而不是整篇 replace。三重收益：

- token 降一个量级（改 2 镜不用重写 40 镜）；
- 模型没有机会「顺手重写」没让它改的镜头；
- **shotId 丢失的风险从 N 个镜头收敛到你改的那几个**——今天全靠输出协议
  那句「id 必须原样保留」，模型不听就全断，`ensureStoryboardShotIds`
  只补缺不能恢复。

### 4.4 覆盖前给 diff

`saveFromRun` 今天是无条件 force write（不带 `expectedVersion`）。虽然进了
`story_document_revisions` 可回滚，但 UI 上看不到「这次改了什么」。
`revise` 落地前出 diff；有了按镜差量，diff 天然就是「哪几镜变了」，
不是字符级噪音。

## 5. 链路交接（handoff）

用户在 cut 阶段说「第 3 镜应该是特写」——stage binding 会发给
`storyboard_to_video`，但正确答案是改**分镜文档**（`writing.storyboard`）。
镜头内容归分镜表，生成措辞归视频链路，用户分不清也不该分。

提示词包「失败回退」已有类似规则（「发现剧情问题时如实指出，让用户回到
剧本链路修改」），但只是让模型说一句话。升级成结构化交接：

```ts
ChatMessagePart += {
  type: 'handoff',
  chainKey: ChainKey,        // 建议转到哪条链路
  reason: string,            // 为什么
  suggestedText?: string,    // 带过去的原话
}
```

UI 渲染成「转到分镜阶段修改」按钮，点了直接带原话跳过去。

## 6. 一次性修正 → 持久规则

「人物老是正对镜头」这个抱怨有个特点：**它不是这一集的问题，是这条链路
的问题。**

而 `production.storyboard_to_video.md` 里**已经写了**一整节「人物站位、
朝向与视线」，明确要求「不直面镜头」并给了负向约束——它还是发生了。
说明这条约束在当前 pack 里的位置/措辞不够强，或被后文稀释了。

只做一次性 instruction 修正，下一集还要再说一遍。**多轮交互的价值不在
于这一轮改对了，在于系统学会了。**

地基现成：`promptModulesService` 已经是可编辑的中间层。

```text
revise 跑完
  → 诊断命中的是「系统性偏差」（同一类问题命中 ≥ N 项）
  → 提示：「这条约束要固化进 production.storyboard_to_video 的提示词模块吗？」
  → 一键把本次修正写成一条 prompt module，之后每一集自动生效
```

顺带解开「提示词」这个词的歧义。中文里「提示词出现一些问题」可能指：

- **生成出来的镜头提示词** → `revise`
- **系统提示词 / 提示词包** → 该去改 prompt module

系统同时有这两层，用户不会分。上面的流程把二者串成一条路径：先治标
（revise 这一集），再问要不要治本（固化进 pack）。用户不用理解架构分层。

## 7. 运行去重

`useStageRunActivity`（`use-stage-run-activity.ts`）已实现，接到
`StoryboardTab` 与 `EpisodeCanvasStageBar` 的按钮 disabled 上。今天只
disable 在 `stageAction.isRunning`（createMessage 的 HTTP 请求，几十毫秒），
连点两次会排队跑两轮。

## 8. 编译前置检查（preflight）

`storyboard_to_video` 今天允许在资产一张图都没出的时候直接开跑，全程不
吭声，事后只在 plan 卡片角落显示「阻塞 N」——**而那时钱已经花了**
（N 次模型调用 + 可能已提交的视频任务）。

工作台四阶段 script → assets → storyboard → cut 隐含了顺序，但
`episode-stage.ts` 的 `episodeStageStates` 只负责**显示**状态，不拦截。

### 8.1 在派发 intent 之前跑一次静态预检

预检不调模型，只做本地统计，因此零成本：

```ts
interface CompilePreflight {
  shotCount: number
  /** 分镜正文引用到、但当前无可用图的资产 */
  imagelessAssets: Array<{ refKey: string; name: string; assetType: StoryAssetType }>
  /** 已有成片、本轮会被标记 outputStale 的镜头数 */
  staleAfterRun: number
  estimatedModelCalls: number
}
```

`imagelessAssets` 的判定复用 `resolveAssetImage`（02 §7）：四级阶梯全部
落空即为无图。这保证预检口径与真正编译时的口径**逐字一致**——预检说有图，
编译就一定拿得到图。

### 8.2 拦截策略

| 条件 | 行为 |
|---|---|
| `imagelessAssets` 为空 | 直接跑，不打扰 |
| 有无图资产 | 阻塞式确认：「本集还有 8 个资产没有参考图（李华、城楼、断箭…）。先去资产阶段生成？」，给「去资产阶段」与「仍然继续」两个出口 |
| `staleAfterRun > 0` | 在确认框里一并说明：「其中 4 镜已有成片，本轮会标记为待更新」 |

「仍然继续」必须保留——先出一版粗剪看节奏是正当用法，系统不该替用户
做这个决定，只该保证他**知情**。

### 8.3 与两段式 revise 的确认框合并

`revise` 的诊断结果（§3.2）与本预检输出同一个确认界面：影响范围 + 成本
+ 已有成片的影响。两者不要做成两个弹窗。
