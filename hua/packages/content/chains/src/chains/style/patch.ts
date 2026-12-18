/** 风格档案字段级合并与变更追踪纯逻辑，移植自 mina 的 style/bind/patch.ts。 */
import type { StyleProfileInput, StylePromptProfile } from '@hua/style-profiles'
import type { StyleBindPatch, StyleBindResult } from './schema.ts'

/** 风格档案中可被模型提炼或修订的原子字段键，按展示顺序排列。 */
export type StyleField =
  | 'summary'
  | 'image.prompt'
  | 'image.negativePrompt'
  | 'video.prompt'
  | 'video.negativePrompt'
  | 'referenceNotes'

/** style 链产出的完整可变档案字段。 */
export interface StyleProfileFields {
  readonly summary: string
  readonly image: StylePromptProfile
  readonly video: StylePromptProfile
  readonly referenceNotes: readonly string[]
}

/** 合并补丁后的完整档案与实际发生变化的字段列表。 */
export interface AppliedStylePatch {
  /** 本次运行实际改写的字段，按档案展示顺序排列。 */
  readonly changed: readonly StyleField[]
  readonly profile: StyleProfileFields
}

function sameNotes(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((note, index) => note === right[index])
}

function mediumProfile(prompt: string, negativePrompt: string | undefined): StylePromptProfile {
  return negativePrompt ? { prompt, negativePrompt } : { prompt }
}

function applyMedium(
  current: StylePromptProfile,
  patch: StyleBindPatch['image'],
  medium: 'image' | 'video',
  changed: StyleField[],
): StylePromptProfile {
  if (!patch) return mediumProfile(current.prompt, current.negativePrompt)
  const prompt = patch.prompt ?? current.prompt
  if (prompt !== current.prompt) changed.push(`${medium}.prompt`)
  // 缺省表示保留原值，显式 null 表示清空该避用元素。
  const negativePrompt = patch.negativePrompt === undefined
    ? current.negativePrompt
    : patch.negativePrompt ?? undefined
  if (negativePrompt !== current.negativePrompt) changed.push(`${medium}.negativePrompt`)
  return mediumProfile(prompt, negativePrompt)
}

function firstBind(patch: StyleBindPatch): AppliedStylePatch | undefined {
  const imagePrompt = patch.image?.prompt
  const videoPrompt = patch.video?.prompt
  if (!patch.summary || !imagePrompt || !videoPrompt) return undefined
  const imageNegative = patch.image?.negativePrompt ?? undefined
  const videoNegative = patch.video?.negativePrompt ?? undefined
  const notes = patch.referenceNotes ? [...patch.referenceNotes] : []
  return {
    changed: [
      'summary',
      'image.prompt',
      ...(imageNegative ? ['image.negativePrompt' as const] : []),
      'video.prompt',
      ...(videoNegative ? ['video.negativePrompt' as const] : []),
      ...(notes.length > 0 ? ['referenceNotes' as const] : []),
    ],
    profile: {
      summary: patch.summary,
      image: mediumProfile(imagePrompt, imageNegative),
      video: mediumProfile(videoPrompt, videoNegative),
      referenceNotes: notes,
    },
  }
}

/**
 * 将首次提炼的完整结果归一为档案字段和变更列表。
 * @param current - 空档案，固定为 `undefined`。
 * @param patch - 通过 `StyleBindResultSchema` 校验的完整风格结果。
 * @returns 完整档案字段与写入字段列表。
 */
export function applyStyleBindPatch(current: undefined, patch: StyleBindResult): AppliedStylePatch
/**
 * 将修订补丁按字段级覆盖到冻结的当前档案上；省略字段原样保留。
 * @param current - 报价时冻结的当前风格档案。
 * @param patch - 通过协议解析的差量补丁。
 * @returns 合并后的完整档案与实际改写字段。
 */
export function applyStyleBindPatch(
  current: Pick<StyleProfileInput, 'summary' | 'image' | 'video' | 'referenceNotes'>,
  patch: StyleBindPatch,
): AppliedStylePatch
/**
 * 将风格补丁按字段级覆盖到冻结的当前档案上；省略字段原样保留，无当前档案时要求补丁能构成完整档案。
 * @param current - 报价时冻结的当前风格档案，空档案传 `undefined`。
 * @param patch - 通过协议解析的完整档案或差量补丁。
 * @returns 合并后的完整档案与实际改写字段；空档案且补丁不完整时返回 `undefined`。
 */
export function applyStyleBindPatch(
  current: Pick<StyleProfileInput, 'summary' | 'image' | 'video' | 'referenceNotes'> | undefined,
  patch: StyleBindPatch,
): AppliedStylePatch | undefined
export function applyStyleBindPatch(
  current: Pick<StyleProfileInput, 'summary' | 'image' | 'video' | 'referenceNotes'> | undefined,
  patch: StyleBindPatch,
): AppliedStylePatch | undefined {
  if (!current) return firstBind(patch)
  const changed: StyleField[] = []
  const summary = patch.summary ?? current.summary
  if (summary !== current.summary) changed.push('summary')
  const image = applyMedium(current.image, patch.image, 'image', changed)
  const video = applyMedium(current.video, patch.video, 'video', changed)
  const currentNotes = current.referenceNotes ?? []
  const referenceNotes = patch.referenceNotes ? [...patch.referenceNotes] : [...currentNotes]
  if (!sameNotes(referenceNotes, currentNotes)) changed.push('referenceNotes')
  return { changed, profile: { summary, image, video, referenceNotes } }
}
