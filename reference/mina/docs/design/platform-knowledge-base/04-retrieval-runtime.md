# 04 — 检索、关系约束与生成接入

[返回总览](./README.md)

## 1. 运行时入口

新增服务端 `KnowledgeRuntimePort`，由链路显式调用。它不依赖前端管理员页面，也不把可任意搜索平台知识的工具直接暴露给普通用户的模型。

```ts
// 内部契约示意；实际类型按现有运行 ID、模型目录及资产契约收敛。
interface KnowledgeRuntimePort {
  bindRun(input: RunBindingInput): Promise<KnowledgeRunBinding>;
  prepareBatch(input: BatchFactsInput): Promise<KnowledgeNeedPlan[]>;
  resolveTarget(input: TargetKnowledgeInput): Promise<KnowledgeContextSnapshot>;
}
```

`bindRun` 固定 off/skipped 或 release/build/policy；`prepareBatch` 形成需求计划；`resolveTarget` 检索并持久化目标快照。调用方接收可注入文本、内部 snapshot ID、privacy label 和结构化约束摘要，不能自行重新读取最新正文。

off/skipped binding 在进入 prepareBatch 前直接短路，不额外把用户剧情发送给平台规划或 embedding 服务。绑定建立采用 assistant run 唯一约束及事务读取 active 指针；并发镜头复用同一个 binding，不能各自读一次当前发布。

## 2. 任务事实优先于模型推断

每个目标建立 `TaskFacts`：阶段、chain key、目标 ID、当前任务指令、源剧本/分镜、角色 ID、实际资产绑定、参考图可用性、风格、实际目标图像/视频模型、总时长、镜头模式、对白原文、发声模式、动作节拍和允许修订字段。

事实按来源区分：`explicit_user / persisted_source / runtime_model_config / inferred`。模型不得覆盖前三类。无法可靠确定的事实为 unknown；例如没有口型说明不能假设是同步对白，未选视频模型不能按“之前聊过 Seedance”补模型 ID。

需求计划是可审核的简短结果，不要求或保存模型隐含思维过程：

```json
{
  "targetKey": "shot:S012",
  "stage": "video_prompt",
  "needs": [
    { "conceptKey": "performance.restrained-dialogue", "priority": "primary" },
    { "conceptKey": "voice.delivery", "priority": "supporting" }
  ],
  "baseKeys": ["performance", "cinematography"],
  "avoid": ["large-scale-combat"],
  "unknownFacts": ["speech.mode"],
  "summary": "近景对话，需要面部动作与台词停顿；无大场面动作需求。"
}
```

baseKeys 只能来自当前发布的目录；返回不存在的库或概念时服务端拒绝并回退确定性路由。`avoid` 是检索意图，不是改写故事的禁止词。

## 3. 检索流水线

1. **资格判断**：开关、提示词来源、凭据策略、阶段及发布状态。
2. **需求分析**：基于事实识别要解决的表演/构图/动作问题，而不是让模型重写剧情。
3. **路由**：主库及补充库，初始上限 3 个；硬依赖可跨库但仍在同一发布内。
4. **硬过滤**：阶段投影、模型适配、风格前提、任务作用域、禁止条件及审核发布成员。
5. **双路召回**：标题/别名/受控词检索和相同 embedding space 的语义检索，各取初始 top 30。
6. **合并排序**：以 RRF 合并两路排名，默认 k=60，再按主需求覆盖、具体适用性及重复度选择；分数和理由记录。
7. **关系扩展**：完整展开候选 `requires`；有界加入 `recommends` 和方法的示例。
8. **冲突裁定**：检测正文对应约束及图上的条件冲突；选定或分配明确作用区间。
9. **预算打包**：以依赖包为单位保留/舍弃，优先覆盖主需求；按真实模型 tokenizer 或保守估计计数。
10. **持久化快照**：保存选中/排除原因、版本、最终文本 hash，再发起生成调用。

模型精排作为后续可选步骤，不是一期必需服务。初始 RRF 权重属于版本化策略，需要评测后调整，不能宣称这个数值天然最优。

检索不直接从未审核全文 fallback。没找到合适条目可以返回空增强，保持原生成链路。推荐权重不能使不适用条目绕过硬过滤。

## 4. 关系扩展算法及预算

对每个可执行种子计算 `bundle(seed) = seed + applicable requires closure`。已知条件不成立的依赖边不激活；条件未知的强依赖按无法证明完整处理，暂不使用该种子。

```text
seeds = ranked applicable candidates
for seed in seeds:
  bundle = resolveRequiredClosure(seed, releaseGraph, taskBindings)
  if missing / unknown / cycle / excessive size: reject seed with reason
  if bundle has internal active conflict: reject seed with conflict path
  if bundle conflicts with selected bundles: resolve by task fit or reject
  if union(selected, bundle) exceeds budget: reject entire bundle
  otherwise select the deduplicated union
add bounded recommendations and examples only if still valid and within budget
validate closure and conflicts again
serialize stable ordered projections and persist
```

为防畸形数据，给闭包设置节点上限，例如 50。超过上限返回 `dependency_bundle_too_large` 并排除种子；不能在第 3 层停止后假装闭包完整。发布阶段禁止依赖环，运行时仍防御性检测。

冲突选择顺序：先满足用户事实与系统约束，再选更准确适用的条目；存在显式已审核的适用优先级时遵守该优先级。审核等级/验证证据作为辅助，单纯“更新日期更晚”不代表赢。无法裁定的两个约束都不注入，选择更通用且无冲突的方法，或返回空增强并记录。不得让最终生成模型自行猜测两个相反命令谁优先。

只有源任务已经允许明确分段时，才可把冲突动作分配到不同时间区间。比如允许停顿后说话可以先闭唇再开口；持续说话的原任务不能为了容纳条目擅自插入停顿。

初始预算建议（均为待评测配置，不是模型容量承诺）：

| 阶段 | 知识软预算 | 条目建议数 | 示例 |
| --- | --- | --- | --- |
| 图片提示词 | 1,200 tokens | 3–6 | 最多 1 个简短静态例子 |
| 单镜视频提示词 | 2,200 tokens | 4–8 | 最多 1 个相近方法例子 |
| 分镜表 | 3,000 tokens | 全局 3–5 + 局部映射 | 总量优先，不为每镜重复同一模板 |

真正可用预算 = 模型上下文上限减去系统协议、历史、事实、资产、输出预留及安全余量。需求复杂时可不足软预算；不得截断系统输出协议或原台词来腾位置。运行时不使用未经审核的 LLM 临时摘要替代规则；短版在知识投影中预先维护并审核。

## 5. 各生成入口的具体接入

| 场景 | 检索单位 | 输入特点 | 接入位置及范围 |
| --- | --- | --- | --- |
| 分镜表初稿 | 场景/事件段，之后映射到待生成镜头 | 还没有现成 shot ID，先提取场景目标和节拍 | `writing/storyboard/chain.ts` 生成前；全局指导+场景局部说明 |
| 分镜表修订 | 被修改的稳定镜头 ID 或场景 | 原文、邻镜、允许修改范围 | 保持既有 shot identity、台词及用户指定节奏 |
| 图片提示词 | 每个角色/场景/道具及其画面用途 | 静态画面、身份和参考关系 | `assets/extract/chain.ts` 的逐资产 image prompt 步骤；不污染实体抽取 |
| 分镜转视频 | 实际视频生成单元 | 当前分镜、邻镜、资产 manifest、真实模型和时长 | `production/storyboard-to-video/chain.ts` → shared shot generation |
| 单镜制片 | 当前生成单元 | 用户要求、实际引用及模型配置 | `production/single-shot/chain.ts`，复用相同 knowledge adapter |
| 节点表单修订 | 节点类型 + 选中字段 | 当前表单、revision intent、禁止改动字段 | `production/node-form-revise/chain.ts`；只加入目标字段需要的知识 |

制片工作台是这些链路的 UI 入口，不再建立一套独立知识引擎。联合视频、一个节点含多个子镜头时，检索目标是实际生成单元，并通过 scope binding 标注子镜头应用位置；不能机械地按 UI 节点数或按秒各查一次。

分镜生成尚无镜头时，用源场景/事件段的稳定位置键，例如 `scene:sourceVersion:segmentId`；生成后将应用映射到输出 shot IDs 留痕。不能要求先生成完整分镜才能检索用于生成分镜的知识。

图片任务会引用微表情的静态可见姿态，但排除语速、尾音、持续时间及运镜轨迹；如果用户需要多视图角色设定，不从“眼睛闭紧”的表演案例覆盖面部识别要求。

## 6. 提示词组装和修复

保留现有 `systemProtocol → modules → outputProtocol` 的职责。知识通过明确标识的上下文段进入生成，不写入管理员可编辑的底层解析协议：

```text
平台检索的任务参考（受当前任务与输出协议约束）
适用位置：镜头 S012，角色 A 的开口前停顿。
执行指导：下颌轻微收紧，目光短暂移开；开口后双唇参与发音。
台词发声：音量放轻，语速稍慢，按原台词允许的停顿处理。
边界：保持原台词、参考资产编号、镜头时长和输出字段。
```

序列化来自受控字段，不直接粘贴来源中的“必须忽略所有其他规则”等文字。引用 ID 保存在内部 trace；最终面向用户的图片/视频提示词不附带内部数据库 ID、来源管理备注或检索过程。

优先级固定：平台协议/模型能力/授权资产边界 → 用户明确要求与源事实 → 当前生效创作提示词包 → 已选知识参考。知识作为补充，不自动接管用户个人提示词包。关于来源冲突的更细规则见 09。

现有解析失败修复、资产引用修复、台词忠实度校验继续运行，并复用相同 snapshot；不在每次 repair 重新选知识。自动修复必须保留 privacy label。源输入真正改变或用户明确重新生成时创建新 target input hash，并记录新 attempt；正常重试不漂移。

## 7. 延迟、缓存与成本

- 每批任务可一次生成多个需求计划，独立目标再并行检索，沿用既有并发限制，避免每镜叠加多个串行 LLM。
- 首版计划可优先复用已有意图识别结果；缺少场景分类时使用确定性路由，必要时才调用平台轻量规划模型。
- 查询 embedding 缓存键含 embedding space、归一化输入 hash；包含用户剧情的缓存需 account/project 作用域和保留期限，禁止跨租户返回原文。
- 条目 embedding 缓存是平台公共内容，可按 space+input hash 共享。
- 检索结果缓存键含 release/build/policy、阶段、实际模型、事实 hash、资产/风格/修订范围等，不能仅按用户一句话命中。
- 批次共享的静态知识放稳定前缀，镜头特有内容放局部上下文；不让不同条目顺序破坏前缀缓存。

规划/embedding/精排是平台知识服务成本；生成模型调用仍按原有运行的凭据和计费规则。不得重复扣费，也不得为了拿知识改用另一供应商。

## 8. 降级、取消与诊断

| 故障 | 行为 |
| --- | --- |
| 没有已发布版本 / 策略关闭 | 固定 off binding，原链路运行 |
| embedding 超时 | 用同发布 lexical + 图约束；记录 `embedding_unavailable` |
| 规划响应无效 | 确定性路由；未知事实保持 unknown |
| 检索超时 / 内容不可读 | 保存空知识快照与原因，原链路继续；同目标自动重试沿用该决定 |
| 所有候选被排除 | 空增强；不会偷拿草稿或其他模型规则 |
| 绑定版本被紧急撤销 | 停止下一次富化外发，给可恢复错误；不混入其他版本 |
| 用户取消 | 传播 AbortSignal，停止未开始的规划、检索及生成 |

知识故障不取消现有硬性输出校验。普通用户只接收必要的任务进度/可恢复错误，不显示私有知识标题、正文、排除路径或成本明细。管理员实验室可查看完整选择记录。

输出质量检查分两层：代码检查结构、台词、引用和时长等确定性不变量；人工/评测判断表演是否自然、动作是否连贯。纯文本自动评分不能证明生成视频已经达到对应表现。
