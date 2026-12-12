import { createHash } from 'node:crypto'
import type { FreeChatPackExport, FreeChatPack } from '@mina/contracts/modules/free-chat'

import type { PackRecord, PresetRecord } from '../free-chat.repository'
import { compiledPresets } from './generated'

export const SYSTEM_FREE_CHAT_PACK_ID = 'free_chat_pack_system'
export const isSystemPresetId = (id: string): boolean => id.startsWith('free_chat_system_preset_')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const timestamp = '2026-10-25T00:00:00.000Z'

export interface FreeChatSystemPackReader {
  freeChatOverride(): Promise<FreeChatPackExport | undefined>
}

/** Shared defaults are resolved on the server; lanes freeze their selected content separately. */
export class FreeChatSystemPack {
  constructor(private readonly defaults?: FreeChatSystemPackReader) {}

  async resolve(accountId: string): Promise<{ pack: PackRecord; presets: PresetRecord[] }> {
    const promoted = await this.defaults?.freeChatOverride()
    const entries = promoted?.presets ?? compiledPresets
    const pack: PackRecord = { id: SYSTEM_FREE_CHAT_PACK_ID, accountId, name: promoted?.pack.name ?? '',
      description: promoted?.pack.description ?? '', isDefault: false, sortOrder: -1, updatedAt: timestamp }
    const presets = entries.map((entry, index): PresetRecord => ({ ...entry, accountId, packId: pack.id,
      id: `free_chat_system_preset_${digest(entry.name).slice(0, 24)}`,
      revision: parseInt(digest(entry.name + '\u0000' + entry.systemPrompt).slice(0, 7), 16) + 1,
      sortOrder: index, deleted: false, updatedAt: timestamp }))
    return { pack, presets }
  }

  async view(accountId: string, readable: boolean): Promise<FreeChatPack> {
    const { pack, presets } = await this.resolve(accountId)
    return { id: pack.id, name: pack.name, description: pack.description, isDefault: false, sortOrder: -1,
      source: 'system', exportable: readable, updatedAt: pack.updatedAt,
      presets: presets.map(({ systemPrompt: _body, accountId: _account, deleted: _deleted, ...preset }) => ({ ...preset, hidden: !readable })) }
  }

  async findPreset(accountId: string, id: string): Promise<PresetRecord | undefined> {
    return (await this.resolve(accountId)).presets.find(preset => preset.id === id)
  }
}
