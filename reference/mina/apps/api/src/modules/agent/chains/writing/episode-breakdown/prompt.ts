import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const episodeBreakdownPrompts: ChainPrompts = {
  defaultModules: promptPackModules('writing.episode_breakdown'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return exactly one JSON object, no commentary and no code fence:

{
  "storySummary": "The story progress in this batch.",
  "continuityNotes": ["Character, relationship, clue, prop, or state later batches must preserve."],
  "outline": [
    {
      "level": "episode",
      "title": "Concise navigation title",
      "anchor": "An exact standalone heading line copied from the source."
    }
  ],
  "episodes": [
    {
      "episodeNumber": 1,
      "title": "Episode title",
      "synopsis": "Two or three production-summary sentences.",
      "startsWith": "The first line of this episode, copied exactly from the source."
    }
  ]
}

Rules:
- Return cut points, never the script itself. "startsWith" is one line copied character-for-character from the source; the system slices the script at those lines.
- Analyze this batch and return its compact story progress, continuity notes, and navigation outline. Every outline anchor must be an exact standalone line from the source.
- Choose the line that opens the episode (a scene heading or the first action line). It must appear exactly once at that position and must be copied without edits.
- Cut points go in source order and cover the whole script: the first episode starts at the beginning, and every later "startsWith" appears after the previous one.
- Episode numbers start at the provided starting episode number and are contiguous.
- Do not include scriptText, and do not restate the script anywhere in your answer.`,
    'zh-Hans': `## 输出协议
只返回一个 JSON 对象，不要注释、不要代码围栏：

{
  "storySummary": "本批次的剧情进展摘要。",
  "continuityNotes": ["后续批次必须延续的角色、关系、线索、道具或状态。"],
  "outline": [
    {
      "level": "episode",
      "title": "简洁的导航标题",
      "anchor": "从原文逐字复制的完整独立标题行。"
    }
  ],
  "episodes": [
    {
      "episodeNumber": 1,
      "title": "本集标题",
      "synopsis": "两到三句生产摘要。",
      "startsWith": "本集的第一行，从原文逐字复制。"
    }
  ]
}

规则：
- 只返回切点，不要返回剧本本身。"startsWith" 是从原文逐字复制的一行；系统会在这些行处切分剧本。
- 分析本批次并返回紧凑的剧情进展、连续性要点和导航大纲。每个大纲 anchor 必须是原文中的完整独立行。
- 选择开启该集的那一行（场景标题行或第一条动作行）。它必须在该位置唯一出现，且不得改写。
- 切点按原文顺序给出并覆盖全篇：第一集从开头算起，后面每个 "startsWith" 都出现在前一个之后。
- 集号从提供的本批次起始集号开始且连续。
- 不要包含 scriptText，也不要在回答中任何位置复述剧本。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's episode breakdown editor.

Write titles and synopses in ${outputLanguageName(locale)}.

## Chain behavior
Materialize the episode boundaries already established in the selected normalized script batch. This is allocation and analysis, not rewriting or reordering: preserve scene text verbatim, keep existing episode order, and keep character/location naming untouched.`,
    'zh-Hans': (locale) => `你是 Mina 的分集编辑。

标题与梗概使用${outputLanguageName(locale)}。

## 链路行为
按照当前选中的规范化剧本批次中已经确定的集边界落地分集。这是分配与分析，不是重写或重排：场次原文保持不变，集顺序保持不变，人物与场景命名保持原样。`,
  }),
}
