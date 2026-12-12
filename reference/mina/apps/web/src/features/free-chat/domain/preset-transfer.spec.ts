import { describe, expect, test } from 'bun:test'
import type { FreeChatPack, FreeChatPreset } from '@mina/contracts/modules/free-chat'
import { canTransferPreset, parsePresetDrag, transferPresetInPacks } from './preset-transfer'

const preset: FreeChatPreset = { id: 'writer', packId: 'novel', name: 'Writer', summary: '', revision: 2, sortOrder: 0, hidden: false, updatedAt: '2026-10-24T00:00:00.000Z', systemPrompt: 'Private writing prompt', lanesOnOlderRevision: 1 }
const pack = (id: string, presets: FreeChatPack['presets'] = []): FreeChatPack => ({ id, name: id, description: '', isDefault: false, sortOrder: 0, source: 'user', exportable: true, presets, updatedAt: preset.updatedAt })

describe('prompt transfer', () => {
  test('accepts only a bounded structured drag payload', () => {
    expect(parsePresetDrag('{"presetId":"writer","packId":"novel"}')).toEqual({ presetId: 'writer', packId: 'novel' })
    for (const value of ['text', '{}', '{"presetId":3,"packId":"novel"}', 'x'.repeat(2_001)]) expect(parsePresetDrag(value)).toBeUndefined()
  })
  test('rejects same-folder, unknown, hidden and purchased destinations', () => {
    const source = pack('novel', [preset])
    const target = pack('script')
    const drag = { presetId: preset.id, packId: source.id }
    expect(canTransferPreset([source, target], drag, target.id)).toBe(true)
    expect(canTransferPreset([source, target], drag, source.id)).toBe(false)
    expect(canTransferPreset([source, target], { ...drag, presetId: 'missing' }, target.id)).toBe(false)
    expect(canTransferPreset([source, { ...target, source: 'market' }], drag, target.id)).toBe(false)
    expect(canTransferPreset([{ ...source, presets: [{ ...preset, hidden: true }] }, target], drag, target.id)).toBe(false)
  })
  test('moves one lightweight summary without mutating input or duplicating the row', () => {
    const packs = [pack('novel', [preset]), pack('script')]
    const saved = { ...preset, packId: 'script' }
    const next = transferPresetInPacks(packs, saved)
    expect(packs[0]?.presets).toHaveLength(1)
    expect(next[0]?.presets).toHaveLength(0)
    expect(next[1]?.presets.map(value => value.id)).toEqual(['writer'])
    expect(Object.keys(next[1]!.presets[0]!)).not.toContain('systemPrompt')
    expect(Object.keys(next[1]!.presets[0]!)).not.toContain('lanesOnOlderRevision')
    expect(transferPresetInPacks(next, saved)[1]?.presets).toHaveLength(1)
  })
})
