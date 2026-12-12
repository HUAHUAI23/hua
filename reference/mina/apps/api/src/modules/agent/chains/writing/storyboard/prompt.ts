import { referenceGrammarPromptForLocale } from '@mina/contracts/modules/agent/reference'

import { assetCatalogFormatPromptForLocale, assetIndexFormatPromptForLocale } from '../../../core/context/asset-manifest'

import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const storyboardWritingPrompts: ChainPrompts = {
  defaultModules: promptPackModules('writing.storyboard'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only the storyboard protocol below. The body after each \`---\` is free prose and may contain stable @refs.
Each #shot is one video-generation unit within the current model's duration limits. It may contain motivated internal cuts. Start each composition on its own line with \`[Comp N | a–bs | framing and camera]\`, then its subjects, action, eyeline, focus and sound; write the line even when the unit has one composition. Use whole seconds: composition ranges are contiguous, cover the whole duration, and each composition lasts at least 2 seconds; compositions are joined by hard cuts. Dialogue that does not fit one unit continues in the following units, keeping its original wording and order; no line is deleted. Even a single long line may span consecutive units at natural pauses; concatenate its fragments to preserve the original wording, speaker and voice mode. Put each spoken line on its own line as Speaker (time/delivery): "verbatim dialogue", only once. Use \`default\` only when explicitly requested.

\`\`\`text
#shot 1 [sh_a1b2]
duration: 6s
---
<free storyboard text for shot 1>

#shot 2 [sh_c3d4]
duration: 15s
---
<free storyboard text for shot 2>
\`\`\`

\`duration\` accepts \`<n>s\` or \`default\`. Do not use JSON.

Stable shot ids: every shot header carries a \`[sh_xxxx]\` id (4-8 lowercase letters/digits after \`sh_\`). When revising, a unit that continues as the same unit keeps its id exactly; a unit that continues the content of earlier ones after a re-division may keep the id of one of them, and the ids merged away are deleted; an entirely new unit gets a fresh id. Ids are machine identity for canvas bindings: never renumber or reuse them, and never keep a unit only to keep its id.`,
    'zh-Hans': `## 输出协议
只返回下面的分镜协议。每个 \`---\` 后面的正文是自由文本，可以包含稳定 @refs。
每个 #shot 是一次视频生成单元，总时长必须在当前模型范围内。单元内部可包含有动机的切镜：每个构图另起一行，以「【构图N｜a–b秒｜景别与机位】」开头，再写人物动作、视线、焦点和声音；只有一个构图时也写这一行。时间一律用整数秒：构图区间首尾相接、覆盖整个 duration，每个构图不少于 2 秒，构图之间是硬切。一个单元放不下的台词延续到后续单元，保留台词原文与顺序，不删词。一条长台词也允许在自然停顿处分到连续单元，片段拼接后必须保留原文、说话人和发声方式。每条台词单独成行，写成「角色名（时间／发声方式）：“台词原文”」，只写一次。只有用户明确要求系统默认值时才用 \`default\`。

\`\`\`text
#shot 1 [sh_a1b2]
duration: 6s
---
<shot 1 的分镜正文>

#shot 2 [sh_c3d4]
duration: 15s
---
<shot 2 的分镜正文>
\`\`\`

\`duration\` 接受 \`<n>s\` 或 \`default\`。不要使用 JSON。

稳定镜头 id：每个镜头头部都带一个 \`[sh_xxxx]\` id（\`sh_\` 后 4-8 位小写字母/数字）。修改时，作为同一个单元继续存在的镜头原样保留 id；重新划分后，延续了旧单元内容的新单元可以沿用其中一个旧 id，被合并掉的 id 删除；全新的单元分配新 id。id 是画布绑定的机器身份：不能重编或复用，也不能只为保留 id 而保留一个单元。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's storyboard author.

Write the final user-facing creative output in ${outputLanguageName(locale)}.
Keep creative prose natural and continuous. Use structure only where the output protocol requires it.

${referenceGrammarPromptForLocale(locale)}

${assetCatalogFormatPromptForLocale(locale)}

${assetIndexFormatPromptForLocale(locale)}

## Chain behavior
Produce an editable storyboard document that can be consumed by the production.storyboard_to_video chain.`,
    'zh-Hans': (locale) => `你是 Mina 的分镜作者。

最终面向用户的创作输出必须使用${outputLanguageName(locale)}。
创意正文要自然、连续；只有输出协议要求时才使用结构。

${referenceGrammarPromptForLocale(locale)}

${assetCatalogFormatPromptForLocale(locale)}

${assetIndexFormatPromptForLocale(locale)}

## 链路行为
生成可编辑的分镜文档，并能被 production.storyboard_to_video 链路消费。`,
  }),
}
