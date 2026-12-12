# 04 — 文档协议、校验器与连续性投影

> 修订（2026-09-03）：本篇定义的协议**必须发给写它的模型**。v1 把 25 个确定性
> 校验器建好了，却从未告诉模型这些元数据行的存在——每个 deliverable section 的
> `placeholder` 都是空串，装配器也不发送它。结果是模型写出漂亮的散文、
> 校验器读不到 `archetype_parts` / `R` / `E` / `qdn`，修复回环空转两次后挂起，
> 而这是编剧改多少遍措辞都修不好的。
>
> 现在：每个 section 的 `placeholder` 写明它的机读形状（元数据行、`#seq` /
> `#ep` / `#char` / `#thread` 记录、字数带），装配器把它随本步的 `outputs`
> 一起发给模型，输出协议里再声明一次"这些行会被确定性审计器读回去"。
> `placeholder` **只发给模型，不写进文档骨架**——它是契约，不是正文。

> 确定性审计要求结构化数据；引入第二个事实源是禁止的。
> 解法：**结构化数据活在文档里，由共享 parser 解析成投影。**

## 1. 通用规则

### 1.1 Section 锚点

每类交付文档由方法包的 `deliverable` 骨架定义段落，标题行携带稳定 id：

```markdown
## 一、商业定位与受众画像 [sec_audience]
```

- id 语法 `sec_[a-z0-9_]{3,24}`，由骨架写死（不是随机生成），文档内唯一。
- 阶段启动时整份骨架建好，空段落写占位提示行（模型会替换）。
- 步骤写入 = parser 定位该段 `[start, end)` → 定点 splice → 提案。
- **用户手工删掉锚点** = 该段变成「未绑定」，UI 给「重建此段」按钮，
  不报错、不阻断。

### 1.2 记录块

段落内部的结构化条目统一形态：

```text
#<kind> <序号> [<稳定id>]
<key>: <value>
---
<正文>
```

- `kind` ∈ `seq`（序列）/ `ep`（集）/ `char`（人物）/ `thread`（伏笔）；
- 稳定 id 首轮生成时分配（`sq_` / `ep_` / `ch_` / `th_` + 4–8 位小写字母数字），
  输出协议要求：保留现有 id、新条目分配新 id、删除的条目连行删除；
- 模型漏发 id 时由确定性归一补发，不打断流程；
- parser 容忍缺 id（显示「未绑定」）与未知 key（忽略并告警一次）。

### 1.3 不可见标记

只服务于校验、不该被人读的元数据用 HTML 注释，Markdown 预览里不可见、
diff 里可见（这是好事：改配比要能被看见）：

```text
<!-- phase: pressure -->     四阶段边界（M34 字数配比校验）
<!-- totem: 断刃 -->          图腾道具出现点（M32 / 连续性投影）
```

导出到制片工作台时由 `stripScriptMarkers(content)` 剥掉——交出去的必须是
干净的可生产剧本。

## 2. 六类文档

### 2.1 `synopsis_package`（S1）

```markdown
## 一、商业定位与受众画像 [sec_audience]
audience: 掌控者型            <!-- M01 枚举 -->
channel: 求必得               <!-- M02 枚举 -->
drive: 事件驱动               <!-- M06 枚举 -->
archetype: 金羊毛型           <!-- M04 枚举 -->
archetype_parts: 路径关卡 / 互补团队 / 最终成长   <!-- M05 三要素，逐个必须非空 -->
logline: 一句话卖点

## 二、主角4维人设卡 [sec_protagonist]
（人物记录块，与 story_bible 的人物块同构；S1 步 3 同时写入两处）

## 三、宏观戏剧张力设计 [sec_tension]
card_game: 爽感局             <!-- M08 枚举 -->
trigger: 开篇戏剧扳机

## 四、脱水版故事梗概正文 [sec_synopsis]
（600–800 字）
```

### 2.2 `outline_package`（S2）

```markdown
## 一、总目标与双指针定锚 [sec_anchor]
R0: -60
E0: 80

## 二、10序列骨架 [sec_sequences]
#seq 7 [sq_x7k2]
name: 危机
R: 0
E: 0
size: 大
---
致命打击降临，希望破灭…

## 三、主角8要素 [sec_eight]
## 四、人物关系网与对抗矩阵 [sec_matrix]
## 五、三维目标分解表 [sec_goals]
## 六、大中小事件分类 [sec_events]
```

### 2.3 `story_bible`（跨阶段）

原方法的最大缺口——S4 只读当集细纲，人物口头禅与图腾道具跨集无保障——
在这里正面解决。Bible 是一份**普通文档**：可版本、可 diff、可人工编辑、
可被 AI 增量补写。

```markdown
## 人物 [sec_characters]
#char 1 [ch_a1b2]
name: 林玄
exterior: 粗鲁屠夫
interior: 心思细腻爱写诗
conflict: …
harmony: …
vocabulary: 屠刀 / 斤两 / 火候        <!-- M31 语言指纹：身份决定的词汇库 -->
syntax: 短句，少用连词，命令式
catchphrases: 「切了。」 / 「肉不骗人。」   <!-- 跨集必须稳定 -->
signature_actions: 拇指抹刀背           <!-- M36 招牌动作 -->
totems: 断刃                            <!-- M32 图腾道具 -->
locked: name, catchphrases              <!-- 人工锁定字段，AI 增量不得覆盖 -->
---
人物小传

## 伏笔台账 [sec_threads]
#thread 3 [th_c9d1]
raised_at: 4
due_by: 18
resolved_at:
---
断刃上的刻字

## 世界规则 [sec_rules]
```

写入时机：S1 步 3（人设卡）、S2 步 4（对抗矩阵扩充配角）、
S4 步 2（语言指纹与图腾细化）、S4 步 6（按本集定稿登记伏笔埋设与回收）。
步骤 6 必须输出完整伏笔台账、保留稳定 `thread id`，且与当集正文在同一个
Checkpoint 中确认。**人工修订优先级最高**：`locked` 列出的字段
AI 只能读不能改；未锁定字段的自动更新走"追加优先、覆盖需在提案里显式可见"。

### 2.4 `episode_plan`（S3 步 1）与 `episode_beatsheet`（S3 步 2–6）

```markdown
<!-- episode_plan -->
## 宏观分集表 [sec_plan]
total: 40
#ep 12 [ep_x7k2]
size: 大                       <!-- 大3/中2/小1 排产 -->
sequence: 7
milestone: paid_hook | golden_hook | none
---
本集要覆盖的事件

<!-- episode_beatsheet（每集一份） -->
## 本集元数据 [sec_meta]
sequence: 7
size: 大
qdn: [-Q, +D, +N]             <!-- M22，8 选 1 -->
loop: 建立→放大→超越→完成      <!-- M24 期待四循环 -->
hook: 反转                     <!-- M26 四大阻断武器 -->
ratio: 30/5/15/50              <!-- M23 爽感配比 -->

## 微观博弈与视听意图 [sec_subtext]
## 脱水剧情流 [sec_flow]         （150–200 字）
```

### 2.5 `episode_screenplay`（S4）

标准剧本格式正文。方法元数据只以不可见标记存在（§1.3），不加记录块——
这份文本要能直接交给制片工作台，必须干净。

## 3. Parser 与投影

```ts
// packages/contracts/src/modules/screenwriting/script-protocol.ts
export interface ScriptSection { id: SectionId; title: string; start: number; end: number; body: string }
export interface ScriptRecord  { kind: string; no: number; id?: string; meta: Record<string, string>; body: string }

export const parseScriptDocument = (text: string):
  { sections: ScriptSection[]; records: ScriptRecord[]; markers: ScriptMarker[]; warnings: string[] }

export const projectSynopsis   = (parsed) => SynopsisProjection
export const projectOutline    = (parsed) => OutlineProjection      // sequences[].R/E、八要素、矩阵
export const projectBible      = (parsed) => BibleProjection        // 人物 craft、伏笔台账
export const projectPlan       = (parsed) => EpisodePlanProjection  // 每集 size/sequence/milestone
export const projectBeatsheet  = (parsed) => BeatsheetProjection    // qdn/loop/hook/ratio
export const projectScreenplay = (parsed) => ScreenplayProjection   // phase 段落字数、totems、台词行

export const stripScriptMarkers = (text: string): string
export const assembleScript = (episodes: Array<{ number: number; title: string; content: string }>,
                               startNumber: number): string   // 导出/导入用，确定性重编号
```

放 contracts 的理由：web 侧要用它渲染段落导航、高亮未绑定条目、画 R/E 曲线、
实时算 S4 配比条；api 侧要用它跑校验器。**两端必须是同一份实现。**
`start/end` 是字符偏移，直接用于定点 splice。

## 4. 确定性校验器注册表

`apps/api/src/modules/screenwriting/validators/registry.ts` —— 纯函数，
禁止 import 任何模型 SDK，全部有单测。

| validator id | 模块 | 判定 | severity |
|---|---|---|---|
| `m05.archetype-parts-complete` | M05 | 原型三要素逐个非空 | block |
| `m10.dehydration-redlines` | M10 | 梗概正文命中微表情 / 寒暄词表 | block |
| `m10.length-band` | M10 | 脱水正文 600–800 字 | warn |
| `m11.pointer-range` | M11 | 所有 R/E ∈ [-100,100] | block |
| `m12.sequence-completeness` | M12 | 序列 1–10 齐全且功能不重复 | block |
| `m13.eight-elements-complete` | M13 | 8 要素全部非空 | block |
| `m14.arc-nodes` | M14 | 负价值观破碎点=序列7、正价值观觉醒=序列8 | block |
| `m15.pointers-zeroed` | M15 | 序列7 `R≤10 && E≤10` | block |
| `m15.tension-collapse` | M15 | `T_crisis≤20 && TC≥80` | block |
| `m16.golden-30` | M16 | 前 30% 序列篇幅占比达标 | warn |
| `m18.three-goals-present` | M18 | 每事件三维目标皆非空 | block |
| `m20.emotional-stillwater` | M20 | 连续三事件无 R/E 起伏 | warn |
| `m21.episode-allocation` | M21 | 大3中2小1 的整数分配 == 总集数 | block |
| `m21.milestones` | M21 | 第1–3 集有 golden_hook、第9–11 集有 paid_hook | warn |
| `m22.qdn-enum` | M22 | QDN 三元组 ∈ 8 种合法组合 | block |
| `m23.beat-ratio` | M23 | 集内配比 30/5/15/50，误差 ≤5% | block |
| `m24.loop-complete` | M24 | 期待四循环四段齐全 | block |
| `m26.hook-present` | M26 | 集尾 hook ∈ 四大武器且非空 | block |
| `m26.hook-monotony` | M26 | 连续 ≥4 集同一武器 | warn |
| `m29.beatsheet-shape` | M29 | 三段齐全、脱水流 150–200 字 | block |
| `m31.fingerprint-drift` | M31 | 本集台词未用任何 catchphrase，或出现不属其词汇库的书面语 | warn |
| `m33.novelese` | M33 | 命中「觉得 / 感到 / 心里 / 非常生气」等解说词表 | block |
| `m34.phase-word-ratio` | M34 | 四阶段字数占比 30/5/15/50，误差 ≤5% | block |
| `m40.tail-cutoff` | M40 | 集尾存在钩子且未进入「贤者时间」 | block |
| `m41.screenplay-format` | M41 | 场景标题 / 动作 / 对白三类行结构可解析 | block |

词表放 `validators/wordlists/<locale>.ts`；模块可以通过 `params.wordlistAppend`
**追加**条目，不能删内建条目。

判官层（L3）后期上线：`validators/judges/` 下每个判官一份评分卡 + 固定少样本，
覆盖 M09 底层逻辑、M18 动机成立性、M05 零件合理性、M37 表里对冲。

## 5. 连续性投影

```ts
export interface ContinuityProjection {
  pointerTrack: Array<{ episode: number; R: number; E: number; sequenceNo?: number }>
  emotionCurve: Array<{ episode: number; qdn: QdnCode; intensity: number }>
  hooksUsed: Array<{ episode: number; weapon: '危机' | '悬念' | '反转' | '情感' }>
  openThreads: Array<{ id: string; raisedAt: number; dueBy?: number; resolvedAt?: number }>
  totemAppearances: Array<{ totem: string; episodes: number[] }>
  phaseRatios: Array<{ episode: number; pressure: number; ignite: number; win: number; show: number }>
  fingerprintUsage: Array<{ episode: number; characterId: string; catchphraseHits: number }>
}
```

**它是投影，不是事实源**：由 `story_bible` + 已写入的 `episode_plan` /
`episode_beatsheet` + 已定稿 `episode_screenplay` 解析重建；空骨架和未定稿正文
不参与诊断。人物指纹也只对本集实际出现且配置了口头禅的人物计数。缓存一行
（`script_id` PK + `source_hash` + `payload`），`source_hash` = 参与计算的
文档 `(id, version)` 列表的哈希；不匹配即重算。
`POST /api/scripts/:id/continuity/rebuild` 全量重算，
**验收要求：重建结果与增量结果一致**（08 篇 DoD）。

### 5.1 S4 的注入形态

```text
volatile.bible = {
  cast:        本集出场人物的 craft 字段（只带出场的）
  openThreads: 未回收且 dueBy ≤ 当前集 + 3 的伏笔
  recentHooks: 最近 4 集的 hook 武器
}
volatile.seam = {
  previousTailLines: 上一集正文末 ~20 行
  openHook:          上一集集尾钩子
}
```

规模与集号无关——这是「第 20 集与第 2 集同量级」的实现方式。

## 6. 体检：写完之前就能报出的问题

全部从投影计算，不额外调模型：

| 体检项 | 判据 |
|---|---|
| 钩子连用 | 连续 ≥4 集同一阻断武器 |
| 情绪死水 | emotionCurve 连续三集无起伏 |
| 伏笔逾期 | `due_by` 早于当前已完成进度且仍未回收 |
| 双指针轨迹异常 | 序列7 未归零 / 连续三集 R/E 无波动 |
| 配比失衡 | 某集 phaseRatios 偏离 30/5/15/50 >5% |
| 语言漂移 | 本集实际出场、配置过口头禅的人物 `catchphraseHits = 0` |

体检位于设定集页，只有 S3 阶段门已经回答、集记录已经创建后才出现；S1/S2
没有跨集事实，不显示体检页签，也不请求诊断接口。「重新体检」只在该页签内部，
明确它是只读重建而不是写作步骤。这是系统化相对人肉流程的真正增量：
**在 40 集写完之前就知道哪里塌了。**
