import type { MinaLocale } from '@mina/i18n'
import { seedanceDurationLimit } from '../../compiler/shot-timing'

/** Runtime facts for model-specific prompt modules. Creative rules stay
 * in the prompt pack; never infer the current video model from history. */
export const videoGenerationContextText = (
  target: { model: string; providerName: string; aspectRatio?: string | undefined; defaultDurationSeconds?: number | undefined },
  locale: MinaLocale,
  /** The clip lengths the model offers, read from the model itself; told for models without a tuned note of their own. */
  range?: { min: number; max: number } | undefined,
): string => [
  locale === 'zh-Hans' ? '## 当前视频生成目标' : '## Current video generation target',
  `${target.providerName} / ${target.model}`,
  ...(target.defaultDurationSeconds && target.defaultDurationSeconds > 0
    ? [`${locale === 'zh-Hans' ? '未指定时长时的默认值' : 'Default when duration is unspecified'}: ${target.defaultDurationSeconds}s`]
    : []),
  ...(seedanceDurationLimit(target.model)
    ? [locale === 'zh-Hans'
      ? `当前模型每条视频 4–${seedanceDurationLimit(target.model)} 秒。分镜单元可包含同一叙事任务内的多个机位和切点；写清每段画面与声音，所有区间累计不得超过总时长。台词按中文约 4–5 字/秒、英文约 2.5–3 词/秒估算，另留动作与停顿；超载时拆分，不能加速念词。`
      : `Each video supports 4–${seedanceDurationLimit(target.model)} seconds. One production unit may contain motivated camera setups and cuts within its narrative task. Specify picture and sound for each segment within the total duration. Estimate dialogue at 4–5 Chinese characters or 2.5–3 English words per second plus action and pauses; split overloaded units instead of rushing speech.`]
    : []),
  ...(range && !seedanceDurationLimit(target.model)
    ? [locale === 'zh-Hans'
      ? `当前模型每条视频 ${range.min}–${range.max} 秒；每个生成单元的时长须在此范围内。`
      : `Each video supports ${range.min}–${range.max} seconds; every production unit's length must be within this range.`]
    : []),
  ...(target.aspectRatio
    ? [`${locale === 'zh-Hans' ? '画幅' : 'Aspect ratio'}: ${target.aspectRatio}`]
    : []),
].join('\n')
