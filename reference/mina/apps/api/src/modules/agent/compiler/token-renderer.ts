import type { PlanPromptMention } from '@mina/contracts/modules/agent/plan-graph'
import type { MinaLocale } from '@mina/i18n'

import type { AudioReference, PackedReferenceSlots, ResolvedPromptReference, VisualReference } from './compiler-types'

export interface RenderedPrompt {
  mentions: PlanPromptMention[]
  prompt: string
}

interface SlotToken {
  refKey: string
  slotItemKey: string
  token: string
}

const localeToken = (locale: MinaLocale, kind: 'audio' | 'image' | 'video', order: number): string => {
  if (locale === 'zh-Hans') {
    return kind === 'audio' ? `音频${order}` : kind === 'video' ? `视频${order}` : `图${order}`
  }
  return kind === 'audio' ? `audio${order}` : kind === 'video' ? `video${order}` : `image${order}`
}

/** The reference clips that become video inputs: only a stored file can; the rest are left out of the prompt. */
export const slottedVideos = (videos: readonly ResolvedPromptReference[]): Array<{ ref: ResolvedPromptReference; mediaObjectId: string }> =>
  videos.flatMap(ref => ref.source.type === 'media_object' ? [{ ref, mediaObjectId: ref.source.mediaObjectId }] : [])

const visualReplacement = (locale: MinaLocale, ref: VisualReference, token: string): string => {
  if (locale === 'zh-Hans') {
    return ref.asset ? `${ref.asset.name}(${token})` : token
  }
  return ref.asset ? `${ref.asset.name} (${token})` : token
}

const audioReplacement = (locale: MinaLocale, ref: AudioReference, token: string): string => {
  if (locale === 'zh-Hans') {
    return ref.asset ? `${ref.asset.name}，声音参考${token}` : `声音参考${token}`
  }
  return ref.asset ? `${ref.asset.name}, voice ref ${token}` : `voice ref ${token}`
}

const tokenMaps = (packed: PackedReferenceSlots, locale: MinaLocale): {
  audioTokens: SlotToken[]
  visualTokens: SlotToken[]
} => ({
  audioTokens: packed.audios.map((ref, index) => ({
    refKey: ref.refKey,
    slotItemKey: `slot-audio-${index + 1}`,
    token: localeToken(locale, 'audio', index + 1),
  })),
  visualTokens: packed.visuals.map((ref, index) => ({
    refKey: ref.refKey,
    slotItemKey: `slot-image-${index + 1}`,
    token: localeToken(locale, 'image', index + 1),
  })),
})

export const renderPromptTokens = (
  text: string,
  packed: PackedReferenceSlots,
  locale: MinaLocale,
): RenderedPrompt => {
  const { audioTokens, visualTokens } = tokenMaps(packed, locale)
  let prompt = text

  for (const [index, ref] of packed.visuals.entries()) {
    const slot = visualTokens[index]
    if (!slot) {
      continue
    }
    const referencePattern = new RegExp(`\\s*@${escapeRegex(ref.refKey)}\\b`, 'g')
    const replacement = visualReplacement(locale, ref, slot.token)
    if (ref.asset) {
      const combinedPattern = new RegExp(`${escapeRegex(ref.asset.name)}\\s*@${escapeRegex(ref.refKey)}\\b`, 'g')
      prompt = prompt.replace(combinedPattern, replacement)
    }
    prompt = prompt.replace(referencePattern, `(${slot.token})`)
  }

  for (const [index, ref] of packed.audios.entries()) {
    const slot = audioTokens[index]
    if (!slot) {
      continue
    }
    if (ref.asset) {
      const speakerPattern = new RegExp(`${escapeRegex(ref.asset.name)}\\s*@${escapeRegex(ref.refKey)}\\b`, 'g')
      prompt = prompt.replace(speakerPattern, audioReplacement(locale, ref, slot.token))
    }
    const referencePattern = new RegExp(`\\s*@${escapeRegex(ref.refKey)}\\b`, 'g')
    prompt = prompt.replace(referencePattern, `(${audioReplacement(locale, ref, slot.token)})`)
  }

  // Reference clips: each stored clip reads as its video input; one that has no input is dropped.
  const videos = slottedVideos(packed.videos)
  const videoTokens: SlotToken[] = videos.map(({ ref }, index) => ({ refKey: ref.refKey, slotItemKey: `slot-video-${index + 1}`, token: localeToken(locale, 'video', index + 1) }))
  for (const [index, { ref }] of videos.entries()) {
    const token = videoTokens[index]!.token
    prompt = prompt.replace(new RegExp(`\\s*@${escapeRegex(ref.refKey)}\\b`, 'g'), locale === 'zh-Hans' ? `（参考${token}）` : ` (reference ${token})`)
  }
  for (const ref of packed.videos) {
    if (ref.source.type !== 'media_object') prompt = prompt.replace(new RegExp(`\\s*@${escapeRegex(ref.refKey)}\\b`, 'g'), '')
  }

  for (const truncated of packed.truncatedRefs) {
    prompt = prompt.replace(new RegExp(`\\s*@${escapeRegex(truncated.refKey)}\\b`, 'g'), '')
  }

  if (locale === 'zh-Hans') {
    prompt = prompt.replace(/(图\d+\))\s+([\u4e00-\u9fff])/g, '$1$2')
  }

  return {
    mentions: [
      ...visualTokens.map((token) => ({
        slotItemKey: token.slotItemKey,
        token: token.token,
      })),
      ...audioTokens.map((token) => ({
        slotItemKey: token.slotItemKey,
        token: token.token,
      })),
      ...videoTokens.map((token) => ({
        slotItemKey: token.slotItemKey,
        token: token.token,
      })),
    ],
    prompt,
  }
}

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
