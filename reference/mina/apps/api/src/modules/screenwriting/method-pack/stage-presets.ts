import type { PlaybookStage, ScriptStagePreset } from '@mina/contracts/modules/screenwriting'
import { normalizeScriptStage } from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'

/**
 * Stage templates. A template only fills in an ordinary stage; nothing in the
 * engine knows which template a stage came from. Episode outlines and episode
 * scripts are two such templates, chosen when a method is composed.
 */
export interface StageTemplateInput {
  stage: number
  title: string
  docType: string
  instruction?: string
  openingMessage?: string
}

const zhOf = (locale: MinaLocale) => locale === 'zh-Hans'

const singleStepStage = (locale: MinaLocale, input: StageTemplateInput, extra: Partial<PlaybookStage> = {}): PlaybookStage => normalizeScriptStage({
  stage: input.stage, title: input.title, locale, instruction: input.instruction ?? '', source: 'builtin',
  ...(input.openingMessage ? { openingMessage: input.openingMessage } : {}),
  deliverable: [{ id: 'sec_body', title: input.title, placeholder: '', docType: input.docType }],
  // The only step writes the stage result, so it carries the result's name.
  steps: [{ no: 1, title: input.title, modules: [], mayActivate: [], writes: [], checkpoint: 'required' }],
  ...extra,
})

/** A stage that writes one result for the whole work. */
export const blankStage = (locale: MinaLocale, stage: number, input: Partial<StageTemplateInput> = {}): PlaybookStage =>
  singleStepStage(locale, { stage, title: input.title ?? (zhOf(locale) ? `阶段 ${stage}` : `Stage ${stage}`), docType: input.docType ?? `stage_${stage}_result`,
    ...(input.instruction ? { instruction: input.instruction } : {}), ...(input.openingMessage ? { openingMessage: input.openingMessage } : {}) })

export const episodeOutlineStage = (locale: MinaLocale, stage: number): PlaybookStage => {
  const zh = zhOf(locale)
  return singleStepStage(locale, {
    stage, docType: 'episode_beatsheet', title: zh ? '分集细纲' : 'Episode outlines',
    openingMessage: zh ? '这一阶段把故事拆成分集细纲，明确每集的事件、人物选择和前后承接。准备好后，可以在下方输入要求并发送，也可以点击“运行”开始创作当前这一集。' : 'This stage breaks the story into episode outlines, with events, character choices and continuity for each episode. When ready, send your requests below or click Run to draft the current episode.',
    instruction: zh ? '围绕全剧目标和已有分集，为本批次每一集分别交付完整细纲：交代本集发生什么、人物如何选择、事件如何推进以及怎样接续下一集。结合全剧集数控制进度；如果已有整体故事，保留关键因果与结局。允许自由组织段落和形式，不必使用 QDN、四段循环、钩子类型、事件标记或固定字数。每集的归属由平台输出目标指定，不能把多集内容写进一个目标。' : 'Deliver a separate complete outline for each requested episode: events, character choices, progression and the connection to the next episode. Pace against the total episode count and preserve important causality and endings from existing story material. Use any useful format without QDN, phase ratios, hook taxonomies, markers or fixed lengths. Platform output targets determine episode ownership; do not combine episodes into one target.',
  }, { preset: 'episode_outline', episodic: { batchSize: 5, resumeStep: 1, continuity: 3 } })
}

export const episodeScriptStage = (locale: MinaLocale, stage: number): PlaybookStage => {
  const zh = zhOf(locale)
  return singleStepStage(locale, {
    stage, docType: 'episode_screenplay', title: zh ? '分集正文' : 'Episode scripts',
    openingMessage: zh ? '这一阶段创作分集正文。选择集数后点击“运行”开始，或先在聊天框说明文体、场景和修改要求再发送。' : 'This stage writes each episode’s script. Choose an episode and click “Run”, or describe style, scenes or changes in chat before sending.',
    instruction: zh ? '以已选参考（如本集细纲）和作者材料为依据，最终交付本集的完整正文。保留本集关键事件、人物动机和前后承接，场景、对白、叙述与表现形式允许自由创作，遵循作者选择的文体。无需任何平台标记或固定字符格式。如有已采用的细纲，偏离之处在本次回复中说明，不替作者修改细纲。' : 'The final stage result is a complete script for each requested episode, built from the selected references (such as the episode outline) and author material. Preserve key events, motivations and continuity. Scenes, dialogue, narration and style are free and should follow the author. No platform markers or fixed character syntax. Where an adopted outline exists, discuss departures in the conversational reply; do not rewrite it.',
  }, { preset: 'episode_script', episodic: { batchSize: 1, resumeStep: 1, continuity: 3 } })
}

export const stagePreset = (preset: ScriptStagePreset, locale: MinaLocale, stage: number): PlaybookStage =>
  preset === 'episode_outline' ? episodeOutlineStage(locale, stage) : episodeScriptStage(locale, stage)

/** The templates an author picks from when adding a stage. */
export const stageTemplates = (locale: MinaLocale, stage: number) => ({
  blank: blankStage(locale, stage),
  episode_outline: episodeOutlineStage(locale, stage),
  episode_script: episodeScriptStage(locale, stage),
})
