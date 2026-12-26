/** 作品域还没有发布过方法时，新建作品使用的内置方法。阶段划分取自 mina 默认短剧方法的骨架。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContextRef, MethodDefinition, MethodId, StageId, StepDefinition, StepId } from '@hua/playbooks/types'
import type { PlaybooksLocaleKey, TranslateFn } from './locales.ts'

/** 选择器中代表尚未发布的内置方法。发布后由 Host 分配实际 ID。 */
export const BUILTIN_METHOD_ID = brandString<MethodId>('builtin')

const stage = {
  synopsis: brandString<StageId>('synopsis'),
  outline: brandString<StageId>('outline'),
  beats: brandString<StageId>('beats'),
  script: brandString<StageId>('script'),
}
const step = {
  synopsis: brandString<StepId>('synopsis'),
  outline: brandString<StepId>('outline'),
  beats: brandString<StepId>('beats'),
  script: brandString<StepId>('script'),
}

/** 内置方法的首批集数，也是原文没有写明集数时的默认值。 */
export const BUILTIN_BATCH_SIZE = 3

/**
 * @param t - 当前界面语言的字典，决定标题、写作指令和写作语言。
 * @returns 梗概、大纲、分集细纲、分集正文四步方法。
 */
export function builtinMethod(t: TranslateFn): MethodDefinition {
  const define = (
    id: keyof typeof step, title: PlaybooksLocaleKey, instruction: PlaybooksLocaleKey,
    scope: StepDefinition['scope'], context: readonly ContextRef[],
  ): StepDefinition => ({ id: step[id], title: t(title), instruction: t(instruction), scope, context })
  const use = (id: keyof typeof step): ContextRef => ({ kind: 'step', stageId: stage[id], stepId: step[id] })
  return {
    name: t('builtinName'),
    language: t('localeTag') === 'en' ? 'en' : 'zh-Hans',
    formatVersion: 1,
    delivery: { stageId: stage.script, stepId: step.script },
    stages: [
      {
        id: stage.synopsis, title: t('builtinSynopsis'),
        steps: [define('synopsis', 'builtinSynopsis', 'builtinSynopsisGuide', 'series', [{ kind: 'source' }])],
      },
      {
        id: stage.outline, title: t('builtinOutline'),
        steps: [define('outline', 'builtinOutline', 'builtinOutlineGuide', 'series', [{ kind: 'source' }, use('synopsis')])],
      },
      {
        id: stage.beats, title: t('builtinBeats'),
        episodic: { batchSize: BUILTIN_BATCH_SIZE, resumeStep: step.beats, continuity: 1 },
        steps: [define('beats', 'builtinBeats', 'builtinBeatsGuide', 'episode', [use('outline'), { kind: 'continuity', count: 1 }])],
      },
      {
        id: stage.script, title: t('builtinScript'),
        episodic: { batchSize: BUILTIN_BATCH_SIZE, resumeStep: step.script, continuity: 1, follows: stage.beats },
        steps: [define('script', 'builtinScript', 'builtinScriptGuide', 'episode', [
          { kind: 'follows_delivery', stageId: stage.beats }, { kind: 'continuity', count: 1 }, use('outline'),
        ])],
      },
    ],
  }
}
