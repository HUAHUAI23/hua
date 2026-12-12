import { ensureStoryboardShotIds, mergeStoryboardByShotId, normalizeStoryboardText } from '@mina/contracts/modules/series/storyboard-protocol'
import type { MinaLocale } from '@mina/i18n'
import type { ParsedStoryboardShot } from '../../../compiler/compiler-types'
import { parseStoryboardProtocol } from '../../../compiler/envelope-parser'
import { seedanceDurationLimit, shotTimingErrors } from '../../../compiler/shot-timing'
import type { ProtocolParser } from '../../../core/runtime/protocol-completion'

interface StoryboardRepairOptions {
  raw: string
  locale: MinaLocale
  model: string
  defaultDurationSeconds?: number | undefined
  requiredIds: string[]
  reservedIds?: readonly string[]
  recoveryDraft?: string | undefined
  validateDraft: (raw: string) => string[]
}

/** One run's repair state. Only format/identity-valid candidates advance the
 * baseline; timing-valid shots are then protected from subsequent rewrites. */
export function createStoryboardRepair(options: StoryboardRepairOptions) {
  const zh = options.locale === 'zh-Hans'
  let baseline: string | undefined
  let targets: ParsedStoryboardShot[] = []
  let attempts = 0
  let rejected = false

  const parse: ProtocolParser<string> = input => {
    const raw = normalizeStoryboardText(input)
    rejected = true
    const parsed = parseStoryboardProtocol(raw)
    if (!parsed.ok || !parsed.value) return { ok: false, errors: parsed.errors.map(error => error.message) }
    let candidate = raw
    if (baseline) {
      // A differential draft may not contain the other saved shots. Their IDs
      // are still reserved; never accept a continuation that steals a binding.
      const localIds = new Set(parseStoryboardProtocol(baseline).value!.map(shot => shot.shotId))
      const reservedIds = new Set(options.reservedIds)
      const scoped: string[] = []
      let followsProtected = false
      for (const shot of parsed.value) {
        if (shot.shotId && reservedIds.has(shot.shotId) && !localIds.has(shot.shotId)) {
          followsProtected = true
          continue
        }
        if (localIds.has(shot.shotId)) followsProtected = false
        else if (followsProtected) return { ok: false, errors: ['shot.merge: New continuation shots must follow a repair target, never a protected shot.'] }
        scoped.push(shot.raw)
      }
      const missing = targets.filter(shot => !parsed.value!.some(entry => entry.shotId === shot.shotId))
      const merge = mergeStoryboardByShotId(baseline, scoped.join('\n\n'), targets.map(shot => shot.shotId!), { allowTargetedSplits: true })
      if (merge.outcome === 'invalid') return { ok: false, errors: [
        ...merge.errors.map(error => `shot.merge: ${error.message}`),
        ...missing.map(shot => `shot.identity: ${zh ? '修复拆分时必须保留原镜头 ID' : 'Preserve the original shot ID when repairing/splitting'}: ${shot.shotId}`),
      ] }
      candidate = merge.content
    }
    const shots = parseStoryboardProtocol(candidate).value!
    const errors = [
      ...options.validateDraft(candidate),
      ...options.requiredIds.filter(id => !shots.some(shot => shot.shotId === id)).map(id =>
        `shot.identity: ${zh ? '修复拆分时必须保留原镜头 ID' : 'Preserve the original shot ID when repairing/splitting'}: ${id}`),
    ]
    if (errors.length) return { ok: false, errors }

    // Give initially unbound shots an identity before asking for a patch.
    // Responses to a scoped repair must retain that identity themselves.
    candidate = ensureStoryboardShotIds(candidate)
    const identified = parseStoryboardProtocol(candidate).value!
    targets = identified.filter(shot => timingErrors(shot).length > 0)
    baseline = candidate
    rejected = false
    return targets.length
      ? { ok: false, errors: targets.flatMap(timingErrors) }
      : { ok: true, value: candidate }
  }

  function timingErrors(shot: ParsedStoryboardShot) {
    return shotTimingErrors(shot, options.model, options.locale, options.defaultDurationSeconds)
  }

  const buildRepairPrompt = (raw: string, errors: string[]): string => {
    attempts += 1
    const limit = seedanceDurationLimit(options.model)
    return [
      zh
        ? '修复分镜校验错误。完整保留原对白、说话人、发声方式、动作因果和场景。不得删词、改写台词或加速念完。只返回分镜协议。'
        : 'Repair storyboard validation errors. Preserve dialogue verbatim, speakers, voice modes, causal actions and settings. Never delete/rewrite words or rush speech. Return only storyboard protocol.',
      baseline
        ? [
            zh
              ? '本轮仅修复下列目标镜头。只返回目标 #shot 块及紧随各目标的续镜；已通过镜头由系统保留，不要输出或修改。保留目标 ID，续镜使用新的 sh_ 加 4 至 8 个小写字母或数字；镜号使用整数，系统负责重排。'
              : 'Repair ONLY the targets below. Return target #shot blocks and their immediately following continuations. The system preserves passed shots; do not return or edit them. Keep target IDs and use fresh sh_ plus 4–8 lowercase letters/digits for continuations. Use integer ordinals; the system renumbers them.',
            `Repair targets:\n${targets.map(shot => shot.raw).join('\n\n')}`,
            `Reserved shot IDs: ${[...new Set([...(options.reservedIds ?? []), ...parseStoryboardProtocol(baseline).value!.map(shot => shot.shotId)])].join(', ')}`,
          ].join('\n\n')
        : [
            zh ? '格式或身份尚不完整，本轮返回完整修复结果，不能丢弃任何原始块。' : 'Format or identity is incomplete. Return the complete repaired draft without dropping original blocks.',
            `Original storyboard:\n${options.raw}`,
            ...(options.recoveryDraft ? [`Current draft to recover:\n${options.recoveryDraft}`] : []),
          ].join('\n\n'),
      ...(rejected && raw !== options.raw ? [`Invalid repair (diagnostic only):\n${raw}`] : []),
      errors.join('\n'),
      ...(limit ? [zh ? `当前模型每镜最多 ${limit} 秒。` : `This model allows at most ${limit}s per shot.`] : []),
      zh
        ? '需要拆镜时，在自然停顿处安排续镜，并保留原台词、动作和上下文；根据表演需要自行安排节奏。'
        : 'When splitting is needed, use natural pauses and preserve dialogue, actions and context; choose pacing to suit the performance.',
    ].join('\n\n')
  }

  return {
    parse, buildRepairPrompt,
    get attempts() { return attempts },
    /**
     * The last draft whose format and identities were sound, even if some shots are still longer
     * than the model allows. Saving it keeps the writing; the long shots are named and are split
     * later (or fail on their own when compiled) instead of the whole storyboard being lost.
     */
    get bestDraft(): { content: string; overlong: Array<{ shotId?: string; index: number; message: string }> } | undefined {
      return baseline ? { content: baseline, overlong: targets.map(shot => ({
        ...(shot.shotId ? { shotId: shot.shotId } : {}), index: shot.index, message: timingErrors(shot).join(' ') })) } : undefined
    },
  }
}
