import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { runAttachmentMigrationCli } from '../../test/db/run-attachment-migration'
import { upgradeAttachmentTexts } from '../../db/upgrade-attachment-texts'
import { migrateScriptAttachmentTexts } from '../../db/upgrade-script-attachment-texts'
import { DrizzleAttachmentTextRepository } from '../media/attachment-text.drizzle-repository'
import { attachmentTextHash } from '../media/attachment-text.repository'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { scriptValidationSnapshot } from './validation/runtime'
import { defaultScriptValidationSettings } from './validation/defaults'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { inlineScriptAttachments, scriptAttachmentIdentities } from './script-attachment-storage'
import { checkHash } from './validation/core'
import type { ScriptAttachment, ScriptGenerationRoundRecord } from '@mina/contracts/modules/screenwriting'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `script_attachments_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('script attachment migration and durable projections', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, runtime: DrizzleScreenwritingRuntimeRepository, repository: DrizzleScreenwritingRepository, texts: DrizzleAttachmentTextRepository
  const timestamp = new Date().toISOString()
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 3, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'media_objects', 'scripts', 'script_sessions', 'script_session_messages',
      'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_generation_configs', 'script_generation_rounds', 'script_generation_targets', 'script_generation_target_chunks', 'script_delivery_checks'])
    await upgradeAttachmentTexts(client)
    const db = drizzle({ client }) as MinaDbClient
    runtime = new DrizzleScreenwritingRuntimeRepository(db)
    repository = new DrizzleScreenwritingRepository(db)
    texts = new DrizzleAttachmentTextRepository(db)
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('a', 'user-a', 'A', 'a'), ('b', 'user-b', 'B', 'b')`
    await client`INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention)
      VALUES ('media-a', 'a', 'file', 'ready', 'test', 'a', 'local:a', 'user_upload', 'chat_attachment', 'project_scoped'),
      ('media-b', 'b', 'file', 'ready', 'test', 'b', 'local:b', 'user_upload', 'chat_attachment', 'project_scoped')`
  })
  beforeEach(async () => {
    await client`TRUNCATE scripts, script_sessions, script_stage_runs, script_step_runs, script_generation_configs, script_generation_rounds, script_delivery_checks, script_session_messages, attachment_texts CASCADE`
    for (const accountId of ['a', 'b']) {
      await repository.createScript({ accountId, id: `script-${accountId}`, title: 'Synthetic script', locale: 'en', timestamp })
      await runtime.ensureSession({ accountId, id: `session-${accountId}`, scriptId: `script-${accountId}`, stage: 1, timestamp })
      await runtime.createStageRun({ accountId, id: `stage-${accountId}`, scriptId: `script-${accountId}`, sessionId: `session-${accountId}`, stage: 1, status: 'running', timestamp })
    }
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  const attachment = (text = '参考😀'.repeat(20000), accountId = 'a'): ScriptAttachment => ({ kind: 'text', mediaObjectId: `media-${accountId}`,
    name: 'reference.pdf', mimeType: 'application/pdf', contentHash: attachmentTextHash(`source-${accountId}`), byteSize: 123456, text, pages: 2 })
  const message = async (id: string, item = attachment(), accountId = 'a') => runtime.appendMessage({ id, accountId, sessionId: `session-${accountId}`, timestamp,
    role: 'user', kind: 'user_note', body: { type: 'text', text: 'Keep the original intent.', attachments: [item], inputScope: { stage: 1, step: 1, requestId: 'request' } } })
  const round = async (items = [attachment()]) => (await runtime.validation.begin({ accountId: 'a', stageRunId: 'stage-a', requestId: 'request',
    requestHash: checkHash({ attachments: items }), inputHash: checkHash({ attachments: items, other: 'stable' }), attachments: items,
    userNotes: 'Keep the original intent.', snapshot: scriptValidationSnapshot(resolveScriptPlaybook('en')),
    settings: defaultScriptValidationSettings, timestamp, expectedStateRevision: 1 })).round!

  test('moves the same source from session and round once, preserves request hashes and restores all other JSON exactly', async () => {
    const originalMessage = await message('m1'), originalRound = await round()
    await client`UPDATE script_generation_rounds SET record = record || '{"legacyExtra":{"preserve":true}}'::jsonb`
    const originalRecord = (await client<{ record: ScriptGenerationRoundRecord & { legacyExtra: unknown } }[]>`SELECT record FROM script_generation_rounds`)[0]!.record
    const result = await migrateScriptAttachmentTexts(client, 'separate', { batchSize: 1 })
    expect(result.map(item => item.changed)).toEqual([1, 1])
    expect((await client`SELECT count(*)::int AS count FROM attachment_texts`)[0]!.count).toBe(1)
    const migratedMessage = (await runtime.listMessages({ accountId: 'a', sessionId: 'session-a', limit: 50 })).items[0]!
    const migratedRound = (await runtime.validation.read('a', 'stage-a')).round!
    const saved = migratedRound.attachments![0]!
    expect(saved).not.toHaveProperty('text')
    expect(saved.textRef!.characters).toBe(80000)
    expect(migratedMessage.body).toMatchObject({ attachments: [saved] })
    expect(migratedRound.requestHash).toBe(originalRound.requestHash)
    expect(migratedRound.inputHash).toBe(originalRound.inputHash)
    const restoredBody = await texts.read('a', 'media-a', saved.textRef!, saved.contentHash)
    expect(inlineScriptAttachments([{ ...saved, ...restoredBody }])).toEqual(originalRound.attachments!)
    expect(checkHash(scriptAttachmentIdentities([saved]))).toBe(checkHash(scriptAttachmentIdentities(originalRound.attachments!)))
    const beforeBytes = Buffer.byteLength(JSON.stringify({ message: originalMessage, round: originalRound }))
    const afterBytes = Buffer.byteLength(JSON.stringify({ message: migratedMessage, round: migratedRound }))
    expect(afterBytes).toBeLessThan(beforeBytes / 10)
    console.log('SCRIPT_ATTACHMENT_STORAGE_OBSERVATION', JSON.stringify({ messages: 1, rounds: 1, charactersPerAttachment: 80000,
      beforeJsonBytes: beforeBytes, afterJsonBytes: afterBytes, bodyRows: 1, limitation: 'Synthetic uncompressed JSON; round target bodies are not split by this migration.' }))
    expect((await migrateScriptAttachmentTexts(client, 'separate')).map(item => item.changed)).toEqual([0, 0])
    expect((await migrateScriptAttachmentTexts(client, 'restore')).map(item => item.changed)).toEqual([1, 1])
    expect(await runtime.findMessage('a', 'script-a', 'm1')).toEqual(originalMessage)
    expect((await client`SELECT record FROM script_generation_rounds`)[0]!.record).toEqual(originalRecord)
    expect((await migrateScriptAttachmentTexts(client, 'restore')).map(item => item.changed)).toEqual([0, 0])
  })

  test('new writes drop hydrated bodies at repository boundaries, and ownership scopes a single-message lookup', async () => {
    const item = attachment('new snapshot')
    const textRef = await texts.save({ accountId: 'a', mediaObjectId: item.mediaObjectId, sourceHash: item.contentHash,
      parserKey: 'document-text-v1:pdf', document: { text: item.text!, pages: item.pages! } })
    const persisted = await message('new', { ...item, textRef })
    const persistedRound = await round([{ ...item, textRef }])
    expect(persisted.body).toMatchObject({ attachments: [{ textRef }] })
    expect(JSON.stringify(persisted)).not.toContain('new snapshot')
    expect(persistedRound.attachments![0]).not.toHaveProperty('text')
    expect(await runtime.findMessage('b', 'script-a', 'new')).toBeUndefined()
    expect(await runtime.findMessage('a', 'script-b', 'new')).toBeUndefined()
    expect(await runtime.findMessage('a', 'script-a', 'new')).toEqual(persisted)
    expect((await migrateScriptAttachmentTexts(client, 'restore')).map(item => item.changed)).toEqual([1, 1])
    expect((await runtime.findMessage('a', 'script-a', 'new'))?.body).toMatchObject({ attachments: [item] })
  })

  test('fails an entire page on source ownership mismatch, preserves the original array, and can resume', async () => {
    await message('a', attachment('valid'))
    await message('b', attachment('foreign', 'b'))
    await expect(migrateScriptAttachmentTexts(client, 'separate')).rejects.toThrow('messages row b')
    expect((await client`SELECT count(*)::int AS count FROM attachment_texts`)[0]!.count).toBe(0)
    expect((await runtime.findMessage('a', 'script-a', 'a'))?.body).toMatchObject({ attachments: [{ text: 'valid' }] })
    await client`UPDATE script_session_messages SET body = jsonb_set(body, '{attachments}', ${JSON.stringify([attachment('fixed')])}::jsonb) WHERE id = 'b'`
    expect((await migrateScriptAttachmentTexts(client, 'separate', { batchSize: 1 }))[0]!.changed).toBe(2)
  })

  test('a later round failure keeps completed message pages recoverable and never alters round hashes', async () => {
    const original = await message('a')
    const generation = await round([{ ...attachment(), pages: undefined, text: '' }])
    await expect(migrateScriptAttachmentTexts(client, 'separate')).rejects.toThrow('rounds row')
    expect((await runtime.findMessage('a', 'script-a', 'a'))?.body).toMatchObject({ attachments: [{ textRef: expect.any(Object) }] })
    expect((await runtime.validation.read('a', 'stage-a')).round).toEqual(generation)
    await migrateScriptAttachmentTexts(client, 'restore')
    expect(await runtime.findMessage('a', 'script-a', 'a')).toEqual(original)
  })

  test('restore rejects changed source hashes or missing/corrupt bodies without erasing the reference', async () => {
    await message('a')
    await migrateScriptAttachmentTexts(client, 'separate')
    await client`UPDATE attachment_texts SET source_hash = ${'f'.repeat(64)}`
    await expect(migrateScriptAttachmentTexts(client, 'restore')).rejects.toThrow('messages row a')
    await client`UPDATE attachment_texts SET source_hash = ${attachment().contentHash}, text = 'wrong'`
    await expect(migrateScriptAttachmentTexts(client, 'restore')).rejects.toThrow('messages row a')
    expect((await runtime.findMessage('a', 'script-a', 'a'))?.body).toMatchObject({ attachments: [{ textRef: expect.any(Object) }] })
  })

  test('CLI refuses body migration without the stopped-writers flag and restores through the real command entrypoint', async () => {
    if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('CLI test requires the isolated offline launcher')
    const original = await message('cli-message')
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    const invoke = (...args: string[]) => runAttachmentMigrationCli(scoped.toString(), ...args)
    const refused = await invoke('--backfill-script')
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stderr).toContain('Stop writers')
    expect(await runtime.findMessage('a', 'script-a', 'cli-message')).toEqual(original)
    const migrated = await invoke('--backfill-script', '--writers-stopped')
    expect(migrated.exitCode).toBe(0)
    expect((await runtime.findMessage('a', 'script-a', 'cli-message'))?.body).toMatchObject({ attachments: [{ textRef: expect.any(Object) }] })
    const restored = await invoke('--restore-script', '--writers-stopped')
    expect(restored.exitCode).toBe(0)
    expect(await runtime.findMessage('a', 'script-a', 'cli-message')).toEqual(original)
  }, 15000)
})
