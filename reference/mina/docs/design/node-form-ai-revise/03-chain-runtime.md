# 03 — 链路与服务端

## 1. 新链包 `production.node_form_revise`

沿用「一个链 = 一个目录 + chains/index.ts 里一行」的既有约定：

```
apps/api/src/modules/agent/chains/production/node-form-revise/
├── chain.ts       执行器
├── prompt.ts      systemProtocol / outputProtocol / defaultModules
├── schema.ts      输出协议的 zod + jsonProtocolParser
├── validation.ts    ★ 确定性校验层（本方案的核心）
├── schema.test.ts
└── validation.test.ts
apps/api/src/modules/agent/chains/prompt-pack/{en,zh-Hans}/production.node_form_revise.md
```

### 定义

```ts
const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: false,        // 媒体来自 formTarget，不是消息附件
    canvasNodes: false,        // 快照已是真值，且草稿态不在 Yjs 里
    generationProfile: false,  // 本轮只以真实表单与模型 schema 为准
    history: true,             // ★ 多轮记忆
    storyAssets: true,         // 选择当前作用域资产，并只允许引用清单中的 @ref
    styleProfile: false,       // 不让隐式风格档案覆盖节点当前意图
  },
  family: 'production',
  key: 'production.node_form_revise',
  resultKind: 'form_changes',
  titleMessageKey: 'agent_chain_production_node_form_revise_title',
  descriptionMessageKey: 'agent_chain_production_node_form_revise_description',
}
```

## 2. 执行器流程

```ts
createExecutor: (deps) => async (input) => {
  const snapshot = requireFormTarget(input)                 // run 上持久化的表单快照
  const spec = deps.modelRegistry.get(snapshot.kind, snapshot.provider, snapshot.model)

  // ① 合法参数空间：从模型自己的 zod schema 生成 JSON Schema
  const paramsJsonSchema = z.toJSONSchema(spec.paramsSchema, { io: 'input' })

  // ② 同 kind 候选模型清单；媒体兼容性由确定性编译层再次裁决
  const candidates = deps.modelRegistry.list()
      .filter((s) => s.key.kind === snapshot.kind && satisfiesMedia(s.capabilities, snapshot.mediaSlots))

  // ③ 选择并填充当前 episode/workflow 作用域故事资产
  const assets = await selectAndHydrateAssets(context, request, snapshot.prompt)

  // ④ 视觉预算：当前输出 → 上游/直接输入 → 故事资产
  const mediaContent = await boundedVisualContent(snapshot, assets)

  // ⑤ 本链的历史（thread 内只有本链，historyForChain 仍然兜底）
  const historyMessages = await configuredChainModelMessages(deps, input, {
    chainKey, defaultHistoryEnabled: true, excludeLatestUser: true, includeAttachments: false,
  })

  const userText = renderFormContext(locale, {
    snapshot, paramsJsonSchema, candidates, styleProfile: context.styleProfile,
    request: latestUserText(input.history),
  })

  // ⑥ 生成 → 解析 → 修复轮（房子里的既有回路）
  const completion = await runProtocolCompletion(deps, { data:{chainKey}, input, stepId:'form_revise' }, {
    content: [{ type:'text', text: userText }, ...mediaContent],
    historyMessages, system, parse: parseNodeFormReviseResult,
    buildRepairPrompt: (raw, errors) => ...,
  })

  // ⑦ ★ 确定性校验层：资产 ref 也必须从本轮白名单解析
  const proposal = compileNodeFormProposal(deps.modelRegistry, snapshot, completion.value, assets.mediaRefs)

  return {
    parts: [
      { type: 'text', text: completion.value.reply },
      ...(proposal ? [{ type: 'node_form_proposal', ...proposal }] : []),
    ],
    status: 'sent',
  }
}
```

## 3. 输出协议（`prompt.ts` 的 `outputProtocol`）

自然语言回复和结构化提案使用两个明确分帧。`<reply>` 可安全流式展示，只有完整、合法的
`<proposal>` JSON 才进入提案卡；模型只需要产出 `after` 与 `reason`：

```text
<reply>面向用户的自然语言说明（会作为聊天正文流式呈现）</reply>
<proposal>{
  "summary": "修改摘要",
  "changes": [
    { "field": "prompt", "after": "<完整的新提示词>", "reason": "为什么" },
    { "field": "param", "key": "aspect_ratio", "after": "16:9", "reason": "为什么" },
    { "field": "param", "key": "seed", "after": null, "reason": "清掉固定种子" },
    { "field": "model", "after": { "provider": "google", "model": "gemini-3-pro-image" }, "reason": "为什么" },
    { "field": "media", "op": "reorder", "slot": "reference_images", "after": ["si_2","si_1"], "reason": "为什么" }
    { "field": "media_add", "slot": "referenceImages", "refKey": "img_character_1", "reason": "保持角色一致" }
  ]
}</proposal>
```

写进提示词的硬规则：

1. `prompt.after` 必须是**完整**提示词，不是补丁片段（diff 由服务端/前端算，模型不擅长写 diff）。
2. `param.key` 只能取自给定 JSON Schema 的属性名；值必须满足该属性的类型/枚举/范围。
3. `model.after` 只能取自给定候选清单。
4. `media` 只能 `remove` / `reorder` 已列出的 `slotItemId`；新增必须使用 `media_add`，
   且 `refKey` 必须来自本轮故事资产清单。模型无权直接提供 `mediaObjectId`。
5. 只在真的需要改时才产出 `changes`；纯提问/纯解释就只给 `reply`，`changes: []`。
6. 协议最多接收 24 条变更；每条 `reason` 一句话，说清"为什么"而不是复述"改成了什么"。

## 4. 确定性校验层 `validation.ts`（本方案不可省的一环）

对应设计备忘录里的「自由创作层 + 确定性编译层」。模型自由提案，这一层保证**落到表单
上的东西一定合法**：

| 检查 | 处理 |
|---|---|
| `param.key` 不在当前（或提案切换后的）模型 schema 内 | 丢弃该条，计入 `dropped` |
| 参数值不满足 schema | 整体参数校验失败后不产出该批参数变更，不猜测或强制转换 |
| **整体参数** 合成后 `spec.paramsSchema.safeParse` 失败 | 整批 param 变更丢弃（避免落一半） |
| `model.after` 不在注册表 / 与媒体槽能力不兼容 | 丢弃 |
| 模型切换：算出 `resetParamKeys` = 旧参数中新 schema 不接受的键 | 写进 change，UI 直接警示 |
| `media.after` 含未知 slotItemId、或 `remove` 后低于 `capabilities.media.*.min` | 丢弃 |
| `media_add.refKey` 不在本轮资产白名单，或媒体类型与目标槽不匹配 | 丢弃 |
| 合成后的最终媒体数量超出模型槽能力 | 整个提案不产出，避免留下不可运行表单 |
| `prompt.after` 为空、或与 `before` 相同 | 丢弃（空变更是噪音） |
| `after === before`（任意字段） | 丢弃 |
| 变更条数 > 24 | 截断 |

`before` 在这一层从 `snapshot` 回填，`id` 在这一层生成（`${field}:${key ?? ''}` 的稳定形式，
同一字段跨轮次 id 一致，便于前端做"这条又提了一次"的合并展示）。

全部丢弃时不产出提案 part，只留 `reply`——**宁可没有提案，也不给一个会把表单改坏的提案。**

## 5. 可信输出与视频上下文

`ChatService` 会先删除客户端提供的 `resolvedMediaObjectId`、`visualContext` 和
`outputContext`，再由 `WorkflowNodeFormContextResolver` 从实时 Yjs 节点、节点任务链接和
账号内媒体对象重新组装：

- 当前节点：当前固定结果（有效时）或最近成功任务的 config、资源结构与可用视觉帧。
- 上游节点：按 `current_media` / `run_output + selector` 解析实际资源，而不是只看边。
- 视频任务：复用输出后处理已保存的 `first_frame`、`video_cover`、`last_frame`，并通过
  `selectedResource` 精确定位当前卡片实际选中的输出视频。
- 时间采样：当前实际输出视频优先，其次是上游/直接输入视频；按 Agent 配置的秒数读取
  PTS（默认 2 秒，范围 1–10 秒），短视频补尾部，长视频超过预算时自动扩大有效间隔。
- 视觉总预算最多 6 张；存在视频时至少预留 3 张，其余仍按“当前输出 → 输入/上游 →
  故事资产”排序并去重。单视频 64 MiB、每个 ffmpeg/ffprobe 命令 15 秒超时。
- 时间采样帧只在本轮模型请求和最多 16 项、5 分钟的账号隔离内存缓存中存在，不写入
  媒体库；失败只保留来源结构描述。
- 每张图片前都插入唯一的多语言“视觉材料”标签，明确来源、帧角色、节点/槽位、task、
  asset ref 与 media id；标签和紧随其后的图片构成一对一绑定，不再让模型依赖裸图片顺序猜测。
- 临时抽帧使用实际 `t=秒数` 与“代表帧 1/N”编号，不冒充首/中/尾帧；标签同时声明
  时间戳只表示帧顺序和位置，离散图片不包含完整时间线、连续运动和声音信息。

因此视频节点发送给 AI 的不仅是表单参数，也包括**可用的当前输出与输入视觉信息**；但不会
假装通过离散帧理解了整段视频时序，也不会向不确定支持视频的模型无条件传整段文件。

## 6. 服务端读写路径的改动

| 文件 | 改动 |
|---|---|
| `chat.service.ts` | `createMessage` 接受 `formTarget`，与 `documentTarget` 同级写入 run；不做隐式推断 |
| `chat.drizzle-repository.ts` | run 的 `form_target` 列读写；重试时原样复用 |
| `chat.repository.ts` / `chat-mappers.ts` | 类型透传 |
| `assistant-responder.ts` | `GenerateAssistantMessageInput` 增加 `formTarget` |
| `chat.routes.ts` | thread 查询/创建支持 `nodeId`；`purpose='node_form'` 的 find-or-create |
| `messages.ts` 的 `historyPartText` | 新 part 文本化为摘要及各字段 `after`；不含图片字节，模型必须与当轮快照比较后判断是否应用 |
| `chains/index.ts` | 注册新链 |

### 历史文本化的分寸

新 part 在历史里保留提案摘要与字段 `after`，模型靠**当轮快照**知道现状，并把当前值与
历史 before/after 对照，从而推断已接受、未接受、部分接受或之后又被手改。历史不回放
图片字节，当前轮视觉输入仍受单轮预算约束。

## 7. 计费与追踪

零额外工作：走 `streamChainText` 就自动获得 LLM trace（`llm_calls`）、
step 事件（`chat_run_steps` + WS 实时）、错误分类与重试、owner-pays 计费归属。
这也是**不自建轻量端点**的主要理由。
