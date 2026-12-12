import type { FreeChatPack, FreeChatPreset, FreeChatPresetSummary } from '@mina/contracts/modules/free-chat'

export const PRESET_DRAG_TYPE = 'application/x-mina-free-chat-preset'
export interface PresetDrag { presetId: string; packId: string }

export const parsePresetDrag = (value: string): PresetDrag | undefined => {
  if (value.length > 2_000) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || !('presetId' in parsed) || !('packId' in parsed)) return undefined
    if (typeof parsed.presetId !== 'string' || !parsed.presetId || typeof parsed.packId !== 'string' || !parsed.packId) return undefined
    return { presetId: parsed.presetId, packId: parsed.packId }
  } catch { return undefined }
}

export const canTransferPreset = (packs: readonly FreeChatPack[], drag: PresetDrag | undefined, targetId: string): boolean => {
  if (!drag || drag.packId === targetId) return false
  const source = packs.find(pack => pack.id === drag.packId)
  const target = packs.find(pack => pack.id === targetId)
  return source?.source === 'user' && target?.source === 'user' && Boolean(source.presets.some(preset => preset.id === drag.presetId && !preset.hidden))
}

/** A move response is authoritative; pack lists retain only lightweight preset summaries. */
export const transferPresetInPacks = (packs: FreeChatPack[], saved: FreeChatPreset): FreeChatPack[] => {
  const { systemPrompt: _body, lanesOnOlderRevision: _olderLanes, ...summary } = saved
  return packs.map(pack => {
    const presets: FreeChatPresetSummary[] = pack.presets.filter(preset => preset.id !== saved.id)
    if (pack.id === saved.packId) presets.push(summary)
    return { ...pack, presets: presets.sort((left, right) => left.sortOrder - right.sortOrder) }
  })
}
