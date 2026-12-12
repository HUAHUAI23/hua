import {
  FREE_CHAT_LIMITS, FREE_CHAT_PACK_EXPORT_VERSION,
  type FreeChatPack, type FreeChatPackExport, type FreeChatPackImportPreview, type FreeChatPreset,
} from '@mina/contracts/modules/free-chat'

import { HttpError } from '../../../lib/http/http-error'
import { FreeChatSystemPack, SYSTEM_FREE_CHAT_PACK_ID, isSystemPresetId } from '../system-prompt-pack'
import type { FreeChatRepository, PresetRecord } from '../free-chat.repository'
import { defaultPackLocked, limitReached, packNotExportable, packNotFound, presetNotFound } from '../free-chat-errors'
import { packView, presetSummaryView } from './views'

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/** An imported pack never overwrites one: a clashing name is numbered instead, as `name (2)`. */
const uniqueName = (name: string, taken: ReadonlySet<string>): string => {
  let candidate = name
  for (let index = 2; taken.has(candidate.toLowerCase()); index += 1) {
    const suffix = ` (${index})`
    candidate = `${name.slice(0, FREE_CHAT_LIMITS.packNameChars - suffix.length)}${suffix}`
  }
  return candidate
}

/**
 * Prompt packs and their presets (docs/design/free-chat/01 §4): every content change writes a new
 * immutable revision, so lanes keep running the revision they started with.
 */
export class FreeChatPresetsService {
  constructor(private readonly repository: FreeChatRepository, readonly system = new FreeChatSystemPack()) {}

  async findPreset(accountId: string, id: string) {
    return isSystemPresetId(id) ? this.system.findPreset(accountId, id) : this.repository.findPreset(accountId, id)
  }

  async findPack(accountId: string, id: string) {
    return id === SYSTEM_FREE_CHAT_PACK_ID ? (await this.system.resolve(accountId)).pack : this.repository.findPack(accountId, id)
  }

  private writable(id: string): void {
    if (id === SYSTEM_FREE_CHAT_PACK_ID || isSystemPresetId(id)) throw new HttpError(403, 'SYSTEM_PROMPT_PACKAGE_READ_ONLY', 'System prompt packs are read only.')
  }

  private readable(id: string, allowed: boolean): void {
    if ((id === SYSTEM_FREE_CHAT_PACK_ID || isSystemPresetId(id)) && !allowed) throw new HttpError(403, 'SYSTEM_PROMPT_CONTENT_FORBIDDEN', 'System prompt content is private.')
  }

  async listPacks(accountId: string, readable = false): Promise<FreeChatPack[]> {
    let { packs, presets } = await this.repository.listPacks(accountId)
    if (!packs.some(pack => pack.isDefault)) {
      await this.repository.ensureDefaultPack(accountId, { id: createId('free_chat_pack'), name: '', description: '' })
      ;({ packs, presets } = await this.repository.listPacks(accountId))
    }
    return [await this.system.view(accountId, readable), ...packs.map(pack => packView(pack, presets))]
  }

  async createPack(accountId: string, input: { name: string; description: string }): Promise<FreeChatPack> {
    if (await this.repository.countPacks(accountId) >= FREE_CHAT_LIMITS.packsPerAccount) throw limitReached('packs', FREE_CHAT_LIMITS.packsPerAccount)
    return packView(await this.repository.createPack({ id: createId('free_chat_pack'), accountId, ...input }), [])
  }

  async updatePack(accountId: string, packId: string, input: { name?: string | undefined; description?: string | undefined }): Promise<FreeChatPack> {
    this.writable(packId)
    const pack = await this.repository.updatePack(accountId, packId, input)
    if (!pack) throw packNotFound()
    return packView(pack, (await this.repository.listPacks(accountId)).presets)
  }

  async deletePack(accountId: string, packId: string): Promise<void> {
    this.writable(packId)
    const pack = await this.repository.findPack(accountId, packId)
    if (!pack) throw packNotFound()
    if (pack.isDefault) throw defaultPackLocked()
    await this.repository.deletePack(accountId, packId)
  }

  reorderPacks(accountId: string, ids: readonly string[]): Promise<void> {
    ids.forEach(id => this.writable(id))
    return this.repository.reorderPacks(accountId, ids)
  }

  async getPreset(accountId: string, presetId: string, readable = false): Promise<FreeChatPreset> {
    this.readable(presetId, readable)
    const preset = await this.findPreset(accountId, presetId)
    if (!preset) throw presetNotFound()
    return this.presetView(accountId, preset)
  }

  async createPreset(accountId: string, packId: string, input: { name: string; summary: string; systemPrompt: string }): Promise<FreeChatPreset> {
    this.writable(packId)
    if (!await this.repository.findPack(accountId, packId)) throw packNotFound()
    if (await this.repository.countPresets(accountId, packId) >= FREE_CHAT_LIMITS.presetsPerPack) throw limitReached('presets', FREE_CHAT_LIMITS.presetsPerPack)
    return this.presetView(accountId, await this.repository.createPreset({ id: createId('free_chat_preset'), accountId, packId, ...input }))
  }

  async updatePreset(accountId: string, presetId: string, input: { [K in 'name' | 'summary' | 'systemPrompt' | 'packId']?: PresetRecord[K] | undefined }): Promise<FreeChatPreset> {
    this.writable(presetId)
    if (input.packId) {
      this.writable(input.packId)
      if (!await this.repository.findPack(accountId, input.packId)) throw packNotFound()
      const current = await this.repository.findPreset(accountId, presetId)
      if (current && current.packId !== input.packId && await this.repository.countPresets(accountId, input.packId) >= FREE_CHAT_LIMITS.presetsPerPack) {
        throw limitReached('presets', FREE_CHAT_LIMITS.presetsPerPack)
      }
    }
    const preset = await this.repository.updatePreset(accountId, presetId, input)
    if (!preset) throw presetNotFound()
    return this.presetView(accountId, preset)
  }

  async duplicatePreset(accountId: string, presetId: string, packId?: string | undefined, readable = false): Promise<FreeChatPreset> {
    this.readable(presetId, readable)
    const source = await this.findPreset(accountId, presetId)
    if (!source) throw presetNotFound()
    const copySuffix = ' 2'
    return this.createPreset(accountId, packId ?? source.packId, {
      name: `${source.name.slice(0, FREE_CHAT_LIMITS.presetNameChars - copySuffix.length)}${copySuffix}`,
      summary: source.summary, systemPrompt: source.systemPrompt,
    })
  }

  async deletePreset(accountId: string, presetId: string): Promise<void> {
    this.writable(presetId)
    if (!await this.repository.deletePreset(accountId, presetId)) throw presetNotFound()
  }

  async reorderPresets(accountId: string, packId: string, ids: readonly string[]): Promise<void> {
    this.writable(packId)
    if (!await this.repository.findPack(accountId, packId)) throw packNotFound()
    await this.repository.reorderPresets(accountId, packId, ids)
  }

  async exportPack(accountId: string, packId: string, readable = false): Promise<FreeChatPackExport> {
    this.readable(packId, readable)
    const resolved = packId === SYSTEM_FREE_CHAT_PACK_ID ? await this.system.resolve(accountId) : undefined
    const pack = resolved?.pack ?? await this.repository.findPack(accountId, packId)
    if (!pack) throw packNotFound()
    if (pack.marketListingId) throw packNotExportable()
    const { presets } = resolved ?? await this.repository.listPacks(accountId)
    return {
      version: FREE_CHAT_PACK_EXPORT_VERSION,
      pack: { name: pack.name, description: pack.description },
      presets: presets.filter(preset => preset.packId === packId)
        .map(preset => ({ name: preset.name, summary: preset.summary, systemPrompt: preset.systemPrompt })),
    }
  }

  async previewImport(accountId: string, data: FreeChatPackExport): Promise<FreeChatPackImportPreview> {
    const { packs } = await this.repository.listPacks(accountId)
    return {
      name: data.pack.name,
      finalName: uniqueName(data.pack.name, new Set(packs.map(pack => pack.name.toLowerCase()))),
      presets: data.presets.map(preset => ({ name: preset.name, systemChars: preset.systemPrompt.length })),
    }
  }

  async importPack(accountId: string, data: FreeChatPackExport): Promise<FreeChatPack> {
    if (await this.repository.countPacks(accountId) >= FREE_CHAT_LIMITS.packsPerAccount) throw limitReached('packs', FREE_CHAT_LIMITS.packsPerAccount)
    const preview = await this.previewImport(accountId, data)
    const pack = await this.repository.importPack({
      accountId, packId: createId('free_chat_pack'), name: preview.finalName, description: data.pack.description,
      presets: data.presets.map(preset => ({ id: createId('free_chat_preset'), name: preset.name, summary: preset.summary,
        systemPrompt: preset.systemPrompt })),
    })
    return packView(pack, (await this.repository.listPacks(accountId)).presets)
  }

  async promotableSnapshot(accountId: string, packId: string) {
    this.writable(packId)
    const pack = await this.repository.findPack(accountId, packId)
    if (!pack || pack.marketListingId) return undefined
    return this.exportPack(accountId, packId)
  }

  private async presetView(accountId: string, preset: PresetRecord): Promise<FreeChatPreset> {
    return {
      ...presetSummaryView(preset),
      systemPrompt: preset.systemPrompt,
      lanesOnOlderRevision: isSystemPresetId(preset.id) ? 0 : await this.repository.countLanesOnOlderRevision(accountId, preset.id, preset.revision),
    }
  }
}
