import type { MinaLocale } from '@mina/i18n'
import type { ParsedStoryboardShot } from './compiler-types'

export const seedanceDurationLimit = (model: string): number | undefined =>
  model.includes('seedance-2-5') ? 30 : model.includes('seedance-2-0') ? 15 : undefined

/** Only enforce the model's numeric limit. Speech and acting pace are creative decisions. */
export const shotTimingErrors = (shot: ParsedStoryboardShot, model: string, locale: MinaLocale, defaultDurationSeconds?: number): string[] => {
  const duration = shot.duration?.kind === 'seconds' ? shot.duration.seconds : defaultDurationSeconds
  const limit = seedanceDurationLimit(model)
  if (!duration || !limit || duration <= limit) return []
  return [`shot.duration: ${locale === 'zh-Hans'
    ? `第 ${shot.index} 镜为 ${duration} 秒，当前模型每次最多 ${limit} 秒。请在分镜阶段拆分，保留原台词和动作顺序。`
    : `Shot ${shot.index} is ${duration}s; this model allows ${limit}s. Split the storyboard while preserving dialogue and action order.`}`]
}
