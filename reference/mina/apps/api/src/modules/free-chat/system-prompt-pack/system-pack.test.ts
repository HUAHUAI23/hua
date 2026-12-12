import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { FREE_CHAT_LIMITS, FreeChatPackExportSchema } from '@mina/contracts/modules/free-chat'

import type { AuthActor } from '../../accounts/auth-context'
import type { FreeChatRepository } from '../free-chat.repository'
import { createFreeChatRoutes, type FreeChatRouteDeps } from '../free-chat.routes'
import { FreeChatPresetsService } from '../services/presets.service'
import { FreeChatLanesService } from '../services/lanes.service'
import { FreeChatSystemPack, SYSTEM_FREE_CHAT_PACK_ID } from './index'

const repository = { listPacks: async () => ({ packs: [{ id: 'personal', isDefault: true }], presets: [] }) } as unknown as FreeChatRepository
const service = new FreeChatPresetsService(repository)

describe('free chat system defaults', () => {
  test('all 19 source files retain their full content and fit the new limit', async () => {
    const directory = new URL('./sources/', import.meta.url)
    const files = readdirSync(directory).filter(file => file.endsWith('.md')).sort()
    const { presets } = await service.system.resolve('account')
    expect(presets).toHaveLength(19)
    expect(presets.map(preset => preset.name)).toEqual(files.map(file => file.slice(0, -3)))
    files.forEach((file, index) => expect(presets[index]!.systemPrompt).toBe(readFileSync(new URL(file, directory), 'utf8')))
    expect(Math.max(...presets.map(preset => preset.systemPrompt.length))).toBeGreaterThan(140_000)
    expect(FreeChatPackExportSchema.safeParse(await service.exportPack('account', SYSTEM_FREE_CHAT_PACK_ID, true)).success).toBe(true)
    expect(FREE_CHAT_LIMITS.systemPromptChars).toBe(200_000)
  })

  test('the system pack is available to every account without content in its public view', async () => {
    for (const account of ['first', 'second']) {
      const system = (await service.listPacks(account))[0]!
      expect(system.source).toBe('system')
      expect(system.presets).toHaveLength(19)
      expect(system.exportable).toBe(false)
      expect(system.presets.every(preset => preset.hidden)).toBe(true)
      expect(JSON.stringify(system)).not.toContain('systemPrompt')
    }
  })

  test('system bodies, exports and duplication require permission; mutations remain forbidden', async () => {
    const preset = (await service.system.resolve('account')).presets[0]!
    await expect(service.getPreset('account', preset.id)).rejects.toMatchObject({ status: 403 })
    await expect(service.exportPack('account', SYSTEM_FREE_CHAT_PACK_ID)).rejects.toMatchObject({ status: 403 })
    await expect(service.duplicatePreset('account', preset.id, 'personal')).rejects.toMatchObject({ status: 403 })
    expect((await service.getPreset('account', preset.id, true)).systemPrompt).toBe(preset.systemPrompt)
    await expect(service.updatePreset('account', preset.id, { systemPrompt: 'replace' })).rejects.toMatchObject({ status: 403 })
    await expect(service.deletePreset('account', preset.id)).rejects.toMatchObject({ status: 403 })
    await expect(service.updatePack('account', SYSTEM_FREE_CHAT_PACK_ID, { name: 'rename' })).rejects.toMatchObject({ status: 403 })
    expect(() => service.reorderPacks('account', [SYSTEM_FREE_CHAT_PACK_ID])).toThrow()
  })

  test('a lane freezes the system content before a platform update', async () => {
    let body = 'First published content'
    const system = new FreeChatSystemPack({ freeChatOverride: async () => ({ version: 'mina.free-chat-pack.v1', pack: { name: 'Published', description: '' },
      presets: [{ name: 'Writer', summary: '', systemPrompt: body }] }) })
    const presets = new FreeChatPresetsService(repository, system)
    type Args = ConstructorParameters<typeof FreeChatLanesService>
    const lanes = new FreeChatLanesService(repository, {} as Args[1], {} as Args[2], {} as Args[3], {} as Args[4], async () => undefined, presets)
    const preset = (await system.resolve('account')).presets[0]!
    const frozen = await lanes.compose('account', undefined, { presetId: preset.id, carry: { mode: 'none' } }, 'zh-Hans')
    body = 'New published content'
    const current = (await system.resolve('account')).presets[0]!
    expect(current.id).toBe(preset.id)
    expect(current.revision).not.toBe(preset.revision)
    expect(frozen.lane.systemPreset?.systemPrompt).toBe('First published content')
    expect(frozen.lane.presetRevision).toBe(preset.revision)
  })

  test('HTTP reads honor current permission, including grant and revoke on the same session', async () => {
    let allowed = false
    const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>()
    app.use('*', async (c, next) => { c.set('mina.auth.actor', { accountId: 'account', userId: 'user', role: 'user', aiProcessVisible: allowed }); await next() })
    app.onError((error, c) => c.json({ error: 'Forbidden' }, (error as { status?: 403 }).status ?? 500))
    app.route('/', createFreeChatRoutes({ presets: service } as FreeChatRouteDeps))
    const preset = (await service.system.resolve('account')).presets[0]!
    expect((await app.request(`/presets/${preset.id}`)).status).toBe(403)
    expect((await app.request(`/packs/${SYSTEM_FREE_CHAT_PACK_ID}/export`)).status).toBe(403)
    allowed = true
    const granted = await app.request(`/presets/${preset.id}`)
    expect(granted.status).toBe(200)
    expect(granted.headers.get('Cache-Control')).toBe('no-store')
    allowed = false
    expect((await app.request(`/presets/${preset.id}`)).status).toBe(403)
  })
})
