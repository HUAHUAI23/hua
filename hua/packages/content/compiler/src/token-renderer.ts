/** Render only the final prompt, keeping the parsed draft and its offsets intact. */
import type { ShotCapabilities, ShotSettings } from './capability.ts'
import type { ResolvedPrompt, ShotReferences } from './references.ts'
import { frameMarker } from './settings.ts'
import { packShotSlots, type PackedPrompt, type PackedShot, type PackedSlot } from './slot-packer.ts'

type Locale = 'zh-Hans' | 'en'

/** The text and one token per slot, including implicit upstream frames. */
export interface RenderedPrompt extends PackedPrompt {
  readonly prompt: string
  readonly promptMentions: readonly { readonly slotKey: string; readonly token: string }[]
}

/** Preview and report for the same input snapshot. Check the report before applying the shot. */
export interface RenderedShot extends PackedShot {
  readonly video: RenderedPrompt
  readonly keyframe?: RenderedPrompt
}

const labels = {
  'zh-Hans': { image: '图', audio: '音频', video: '视频' },
  en: { image: 'image', audio: 'audio', video: 'video' },
}

function frameLine(key: string, token: string, locale: Locale): string {
  if (key === 'prev') {
    return locale === 'zh-Hans'
      ? `(${token})是上一镜的最后一帧，本视频从这一画面开始。`
      : `(${token}) is the last frame of the previous shot. This video starts from that frame.`
  }
  return locale === 'zh-Hans'
    ? `(${token})是本镜的起幅构图，后续动作从这一画面出发。`
    : `(${token}) is this shot's opening composition. The action continues from that frame.`
}

function renderPrompt(resolved: ResolvedPrompt, packed: PackedPrompt, locale: Locale): RenderedPrompt {
  const { text, occurrences } = resolved
  const markers = Array.from(text.matchAll(frameMarker), match => ({
    refKey: match[0].slice(1), start: match.index, end: match.index + match[0].length,
  }))
  const tokens = new Map<string, { kind: PackedSlot['kind']; token: string }>()
  const frameLines: string[] = []
  const counts = { image: 0, audio: 0, video: 0 }
  const mentions = new Map<string, RenderedPrompt['promptMentions'][number]>()
  for (const { key, kind, refKeys, source } of packed.mediaSlots) {
    const token = `${labels[locale][kind]}${++counts[kind]}`
    for (const refKey of refKeys) {
      tokens.set(refKey, { kind, token })
      if (refKey === refKeys[0]) mentions.set(refKey, { slotKey: key, token })
      if (source.type !== 'media_object' && !markers.some(marker => marker.refKey === refKey)) {
        frameLines.push(frameLine(refKey, token, locale))
      }
    }
  }
  const promptMentions = resolved.bindings.flatMap(({ refKey }) => mentions.get(refKey) ?? [])

  const zh = locale === 'zh-Hans'
  const parts: string[] = []
  let cursor = 0
  for (const { start, end, refKey } of [...occurrences, ...markers].sort((a, b) => a.start - b.start)) {
    const input = tokens.get(refKey)
    const prefix = text.slice(cursor, start)
    let replacement = ''
    let join = zh || !input
    if (input?.kind === 'image') {
      replacement = `(${input.token})`
    } else if (input?.kind === 'video') {
      replacement = zh ? `（参考${input.token}）` : `(reference ${input.token})`
    } else if (input?.kind === 'audio') {
      const voice = zh ? `声音参考${input.token}` : `voice ref ${input.token}`
      const speaker = refKey.startsWith('voice_') && /[(（][^()（）\n]+$/u.test(prefix)
      replacement = speaker ? (zh ? `，${voice}` : `, ${voice}`) : `(${voice})`
      join ||= speaker
    }
    parts.push(join ? prefix.replace(/[ \t]+$/, '') : prefix, replacement)
    cursor = end
    if (zh) {
      while (text[cursor] === ' ' || text[cursor] === '\t') cursor++
    }
  }
  parts.push(text.slice(cursor))
  const prompt = [...frameLines, parts.join('')].join('\n').trim()
  return { ...packed, promptMentions, prompt }
}

/**
 * @param references Stable key bindings and unresolved diagnostics.
 * @param model Capabilities of the selected generation models.
 * @param settings Requested mode and timing.
 * @param locale Language of the final model prompts.
 * @returns Numbered prompts, slots and report without mutating the source drafts.
 */
export function renderShotPrompts(
  references: ShotReferences, model: ShotCapabilities, settings: ShotSettings, locale: Locale,
): RenderedShot {
  const packed = packShotSlots(references, model, settings)
  const video = renderPrompt(references.video, packed.video, locale)
  const keyframe = references.keyframe && packed.keyframe && renderPrompt(references.keyframe, packed.keyframe, locale)
  return { video, ...(keyframe && { keyframe }), report: packed.report }
}
