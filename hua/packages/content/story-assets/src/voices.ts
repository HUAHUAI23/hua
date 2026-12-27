/** Shared voice ordering and legacy single-voice edits. */
import type { MediaObjectId } from '@hua/ids'
import { AssetError, type AssetDetail, type VoiceAction } from './contract.ts'

/** @param current - primary first. @param next - legacy replacement or clear. @returns Remaining voices. */
export function replacePrimary(current: readonly MediaObjectId[], next: MediaObjectId | null | undefined) {
  if (next === undefined || current[0] === next) return current
  if (next === null) return []
  return [next, ...current.slice(1).filter(id => id !== next)]
}

/** @param asset - character. @param id - audio. @param action - requested edit. @returns Unchanged array on retry. */
export function editVoices(asset: AssetDetail, id: MediaObjectId, action: VoiceAction) {
  if (asset.type !== 'character') throw new AssetError('HUA_ASSET_INVALID_INPUT')
  const current = asset.voices
  if (action === 'bind') return current.includes(id) ? current : [...current, id]
  if (!current.includes(id)) throw new AssetError('HUA_ASSET_INVALID_INPUT')
  const rest = current.filter(item => item !== id)
  if (action === 'remove') return rest
  return current[0] === id ? current : [id, ...rest]
}
