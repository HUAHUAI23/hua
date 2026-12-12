# 02 · 规则领域与执行引擎

## 1. 四层模型

| 对象 | 内容 | 维护者 |
|---|---|---|
| Evaluator | 确定性算子或专用计算，版本、输入能力、参数 schema | 开发者 |
| RuleRevision | 名称、用途、类别、算子引用、默认参数、适用条件、解释模板 | 内置包/账号 |
| RuleBinding | 明确目标、规则修订、参数覆盖、检查时机、流程策略 | Playbook 阶段配置 |
| ValidationPlan | 本次时机下解析出的有效规则、必需契约、目标和依赖 | 服务端派生并冻结 |

模块 `kind` 仍描述创作职责；`modelTier` 仍用于模型选择。两者不决定检查类别、严重程度或必需性。`moduleKey` 在规则目录中仅是推荐来源，可为空或包含多个值。

### 1.1 建议契约（领域形状，不是现有接口）

```ts
type RuleCategory = 'method' | 'quality'
type CheckEffect = 'advisory' | 'review' | 'required'
type CheckWhen = 'after_write' | 'before_consume' | 'before_finalize' | 'on_demand'

interface RuleRevision {
  ruleId: string
  revision: number
  engine: 'deterministic' | 'llm'
  category: RuleCategory
  evaluator: { key: string; version: string }
  compatibleDocTypes: string[]
  defaultParams: Record<string, unknown>
  applicability?: Condition
  documentation: RuleDocumentation
}

interface RuleBinding {
  id: string
  ruleRef: { ruleId: string; revision: number }
  target: ArtifactSelector
  when: CheckWhen[]
  steps?: number[]
  params: Record<string, unknown>
  effect: 'advisory' | 'review'
  repair: 'none' | 'bounded'
  enabled: boolean
  addedFromModuleKey?: string
}
```

`required` 仅由服务端系统契约和已解析消费者能力生成，普通规则绑定不能自称系统检查。LLM 绑定服务端强制 `advisory + none`，UI 不提供改成 required/review 的选项。用户要求看完 AI 建议再继续时，使用独立的人为检查点设置。

`RuleDocumentation` 至少有本地化 name、summary、whatItChecks、limitations、examples、parameterHelp、targetLabel；内置文案用 i18n key，账号文案按编辑语言保存。规则函数不直接拼接产品最终文案，返回 messageKey/params 与证据；保留调试 fallback。

## 2. 系统契约目录

系统检查不是账号规则库中的可删除行。按文档协议和当前消费者需要派生：

- 允许写入的文档/小节、集号、补丁目标和输出数量。
- 必要小节可解析、稳定 ID 唯一、人物引用存在、当前集状态归属正确。
- AI 不删除已确立人物/伏笔，不改受锁定字段；明确的人工编辑按已有编辑权限处理，仍检查引用和解析有效性。
- 当前批次的必要集记录齐全、到最终批次时总集数闭合。
- 读取者明确声明的必要字段或能力已具备。
- 提交时的并发版本及依赖版本与检查一致。

系统契约必须带检查时机和写入者类别，不能在第一步就要求所有未来小节完整，也不能把“每场必须有对白”等创作偏好提升为通用数据契约。

## 3. 选择器与适用条件

`ArtifactSelector` 是有限结构，不开放任意对象求值：

```json
{
  "artifact": "document",
  "docType": "episode_screenplay",
  "sectionIds": ["sec_screenplay"],
  "scope": "current_cursor",
  "projection": "screenplay.action_lines"
}
```

第一版选择器覆盖 section body、metadata field、record field、record count、screenplay action/dialogue/OS、phase spans，以及声明的已确认规划产物。所有 key 由选择器目录校验；用户在下拉框选择，不填写 `/sec_*` 或任意表达式。

条件支持有限的 `all/any/not/eq/in/exists`，限制深度、节点数与输入大小。建议初始上限：深度 4、32 个节点、单规则参数 16 KB、每阶段最多 100 个可选绑定。参数限制在 contracts 与保存预检共用。

适用性来自确认的配置/上游元数据：例如 `rhythmPlan.mode`、冲突区间、钩子类型。`payoffEnabled` 仅作为简化兼容投影，不能表达全部新版节奏。生成器自己在候选稿写入 false 或换模式，不能关闭已启用的检查。结果规则如下：

| 状况 | 结果 |
|---|---|
| 确认条件为 false | `not_applicable`，记录原因 |
| 规则还未到执行时机 | `deferred`，显示计划中的时机 |
| 到时机仍缺少必要输入 | 依赖诊断，required 消费者不能继续；不能当作通过 |
| 已有目标中必需字段为空 | `fail`，由对应必填/契约检查说明 |
| 不支持的选择器/规则/参数 | `error: configuration`，不调用模型修稿 |

M11 这类“逐记录检查”不能因数组为空而声称范围检查通过。应先明确记录集合是否必须存在：尚未产出时 deferred；当前消费者必需时由 records-present 契约报错，范围检查标为依赖未满足。

## 4. 参数解析与提示一致性

有效参数顺序：算子必要默认 → 固定 RuleRevision 默认 → Binding 参数覆盖。当前阶段应用新配置时，产生一份完整新的有效配置，不添加无限叠加的临时层。系统契约不可被覆盖。

参数须做运行时检查：有限数值、min≤max、非负长度、容差范围、比例项数量、总和及每项范围。比例容差明确为“百分点”，避免“5%”解释不一致。词表去重并拒绝空串，支持追加和排除；英文匹配边界、中文子串策略分别显式记录。

由同一 `ResolvedConstraint` 产生三种输出：验证参数、模型约束摘要、UI 参数说明。协议文本保留机器语法，数值目标由约束渲染器填充。方法原文中重复的数值要求改成引用“本次有效约束”，不能只在提示末尾增加一行相反要求。

相同 `ruleRef + target + when + steps` 重复添加时：有效配置一致则合并来源；不一致则保存时报冲突，要求明确保留一个绑定。不同规则对同一目标的区间明显冲突，也应在预检提示；一般语义矛盾不声称可被程序完全发现。

## 5. 纯执行引擎

执行顺序：加载不可变配置 → 检查规则/算子可解析 → 构造目标与依赖快照 → 一次解析每份文档 → 适用性 → 运行算子 → 归一结果 → 排序/去重 → 策略决策。

确定性输入包含稿件哈希、依赖版本、规则修订、参数哈希、解析器/计数口径/算子版本和 locale。函数不读当前时间、网络、随机数或进程可变配置。跨集窗口使用当前集及明确数量的相邻集，要求集号连续；不扫描未来集或把不连续记录当作连续窗口。

结果至少包括：`checkId`、`bindingId`、`ruleRef`/`contractKey`、`status`、`category`、`origin`、`location`、`actual`、`expected`、`evidence`、`messageKey`、`params`、`fixes`、`normalizedDistance?`。`fixes` 改为 0–3 项建议，不再强制编造两个修复选项。

`location` 使用 artifact/document/section/record/field 及可验证字符范围；人类可读位置由 UI 投影。Unicode 非空白字符计数沿用现有行为时必须注明标点计入；英文按字符还是词计数由规则版本明确选择，不能由 locale 悄悄改变已保存规则。

运行结果 `pass/fail/not_applicable/deferred/error` 与流程策略分离。`error` 包含配置/执行/依赖原因；异常不得伪装成 pass 或自动吞掉未知规则。

## 6. 25 条旧规则迁移清单

下表描述 **v2 默认配置**；旧快照保留 legacy 行为，显式采用 v2 后生效。旧 ID 保留 alias，不在首轮移除。

| 旧 ID | v2 检查/拆分 | 默认处理与时机 |
|---|---|---|
| m05.archetype-parts-complete | archetype.parts：数量/非空；原型是否选得好另属 AI 评审 | 方法 review；原型选定后 |
| m10.dehydration-redlines | synopsis.padding：正文词表、上下文例外 | 质量 advisory；梗概修改后/定稿 |
| m10.length-band | synopsis.length：字符范围 | advisory；默认 600–800，可调 |
| m11.pointer-range | outline.anchor-format + outline.pointer-range | 解析/必需字段由契约；范围为方法 review，默认 -100..100 |
| m12.sequence-completeness | outline.sequence-count + record uniqueness | 默认方法 10 条；唯一 ID 为契约，数量按方法/消费者检查 |
| m13.eight-elements-complete | protagonist.required-elements | 方法 review；具体消费者依赖字段在消费前 required |
| m14.arc-nodes | outline.arc-nodes | 方法 review；默认节点 7/8，参数与序列范围一致 |
| m15.pointers-zeroed | outline.crisis-pointers | 方法 review；默认危机序列7、R/E≤10，不描述成精确等于0 |
| m15.tension-collapse | outline.tension-collapse | 方法 review；T≤20、TC≥80，说明两者关系，避免重复诊断 |
| m16.golden-30 | outline.opening-length-share | advisory；前三序列正文占比默认≥25%，不声称能计算剧情密度 |
| m18.three-goals-present | outline.event-goals | 方法 review；按已产出的事件检查必填，因果质量另评 |
| m20.emotional-stillwater | outline.tension-flat-window | advisory；连续窗口默认3，容差可调 |
| m21.episode-allocation | plan.cursor-coverage + plan.event-allocation-preference | 当前游标覆盖/总量闭合 required；新版按M21弹性区间大3–10/中2–3/小1集建议，旧3/2/1只保留legacy |
| m21.milestones | plan.commercial-windows | advisory；只在对应窗口已可计划时检查，9..min(11,total) |
| m22.qdn-enum | beatsheet.qdn | 方法 review；启用 QDN 消费者时合法三元组为读取契约 |
| m23.beat-ratio | beatsheet.rhythm-plan | advisory；标准模式默认30/5/15/50，变奏/铺垫模式采用确认的分段预算 |
| m24.loop-complete | beatsheet.expectation-loop | 方法 review；按Loop_Status选择1/2、3/4或四节点，不强制蓄能/释放集补齐全部四段 |
| m26.hook-present | beatsheet.hook-definition | 方法 review；下游要求钩子时检查存在/合法类型 |
| m26.hook-monotony | beatsheet.hook-window | advisory；连续4集，限定历史/当前集 |
| m29.beatsheet-shape | beatsheet.sections + subtext-present + flow-length | 前两项按消费者契约；长度150–200为 advisory |
| m31.fingerprint-drift | screenplay.voice-signals | advisory；只看说话人物，口头禅缺失不等价人物失真 |
| m33.novelese | screenplay.action-wordlist | advisory；对白/OS不扫描，无法可靠分类时提示不确定 |
| m34.phase-word-ratio | screenplay.rhythm-budget + segment-coverage | advisory；按确认的节奏模式和冲突区间计数，边界覆盖另报 |
| m40.tail-cutoff | screenplay.hook-marker + tail-decompression | 标记按交付契约；情绪回落词表 advisory，仅真正结尾范围 |
| m41.screenplay-format | screenplay.parseability + layout-preference | 机读协议 required；强制所有剧本必须有对白不再作为通用契约 |

拆分规则保留 `legacyIds` 和来源映射，历史 UI 能显示原代码。不能只修改 descriptor 的 severity；旧函数内的 severity 也不能成为新策略来源。

节奏检查以有序 segment ID 为单位：ID 唯一、引用存在、范围合法；**阶段类别允许重复和重排**，按已确认模式校验拓扑，不能要求永远一个 P/I/V/S。新版 M34 的音符重组是 P/V/I/S，假终止含两次 S，嵌套循环含多轮。只统计标记之间的部分会漏掉前缀；冲突区间内未覆盖正文必须可见，不能通过缩小分母伪造比例。冲突外正文单独统计，不要求全篇等于一个爽点。标准、变奏和铺垫模式的预算口径见 [07 §5](07-method-upgrade.md#5-节奏预算与正文协议)。

M24 从旧字符串解析为结构化节点时保留原文，不把模糊内容自动推断成已满足。M23的跨集Loop_Status与M34的集内编曲分别表达；蓄能集跳过翻盘/结算，释放集跳过建立/放大预期，符合原文。六维状态增量保留为计划，数值/枚举可精确检查，但“资源增长是否真实”属于内容审核。

### 6.1 首版账号可创建的规则种类

算子目录至少提供：长度区间、数值范围、字段存在、记录数量/枚举、字面词表、集合覆盖/引用、连续窗口，以及节奏预算这一专用算子。账号可组合“对象 + 已有算子 + 参数 + 条件 + 处理方式”新建规则，例如对白禁用词检查；不需要发布 API。重复新增的能力是规则定义，不是运行用户代码。

用户不能提交 JS、SQL、任意正则或网络请求；新算子由开发者注册版本并提供参数 schema、兼容目标和解释器。不是所有检查都能归纳为一个通用函数：语言指纹和节奏仍可用专用算子，但共用执行、解释、配置和策略接口。

## 7. 规则保存、发布与删除

账号可新建确定性规则和 AI 评审规则，生命周期为 draft → active → retired。修改 active 创建新 revision，已有绑定固定 revision。内置规则可复制为账号规则；不能改动系统契约目录。

删除前查询 Playbook 阶段绑定、旧模块引用和活跃运行配置。默认有活跃方法引用时返回引用列表；用户可通过批量解除绑定并归档的事务操作删除。历史快照引用不要求清除，继续按冻结版本执行。运行时算子版本未退役前必须可加载。

规则升级不改变已启动阶段；“应用到当前待审稿”见 [03](03-runtime-and-recovery.md)。导出包包含完整规则修订与绑定；外部导入禁止覆盖同 ID 不同内容，必须重映射账号 ID。未知算子版本应在导入预检阻止激活，不留到模型执行后才失败。
