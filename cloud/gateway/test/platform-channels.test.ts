import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { hasPostgres } from '../../api/test/postgres.ts'
import { ChannelKeyring } from '../src/channels/keyring.ts'
import { PlatformChannels } from '../src/channels/platform.ts'
import { channelSetting, channelSettings, putChannel } from '../src/channels/settings.ts'
import { beginSubmission, claimDue, reschedule } from '../src/db/leases.ts'
import { insertCall, insertTask, record, waitForBlockedClaim, withGateway } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)
const keys = new Map([['first', randomBytes(32)], ['second', randomBytes(32)]])
const config = { upstream: 'primary', format: 'chat', modelAliases: { sample: 'vendor' }, weight: 0n }
const replacement = { ...config, upstream: 'replacement', modelAliases: { sample: 'new' }, weight: 9007199254740993n }
const original = Buffer.from(randomBytes(32).toString('hex'))
const rotated = Buffer.from(randomBytes(32).toString('hex'))
const ttl = 60_000

postgres('only new submissions follow rotations, pinned media and LLM work survives disable and restart', () => withGateway(async db => {
  const channels = new PlatformChannels(db, new ChannelKeyring('first', keys))
  const first = await channels.create(config, original)
  expect(await channels.list()).toEqual([{ ...config, ...first }])
  const task = record()
  const call = record()
  await db.execute(insertTask(task))
  await db.execute(insertCall(call))
  const media = { kind: 'media', id: task.id } as const
  const llm = { kind: 'llm', id: call.id } as const
  const route = { ...first, submissionId: uuidv7() }
  const sender = await beginSubmission(db, media, route, ttl)
  expect(sender).not.toBeNull()
  await db.execute(sql`UPDATE gateway.gateway_tasks SET status = 'running', provider_task_id = 'receipt'`)
  expect(await reschedule(db, sender!, new Date(0))).toBe(true)

  const restarted = new PlatformChannels(db, new ChannelKeyring('second', keys))
  const second = { ...first, revision: 2n }
  const alternateId = { ...first, channelId: `{${first.channelId.toUpperCase()}}` }
  expect(await restarted.rotate(alternateId, replacement, rotated)).toEqual(second)
  expect(await restarted.list()).toEqual([{ ...replacement, ...second }])
  expect(await restarted.disable(first)).toBe(false)
  expect(await beginSubmission(db, llm, route, ttl)).toBeNull()
  const current = { ...second, submissionId: uuidv7() }
  const live = await beginSubmission(db, llm, current, ttl)
  expect(live).not.toBeNull()
  expect(await restarted.disable(second)).toBe(true)
  expect(await channels.list()).toEqual([])
  const fresh = record()
  await db.execute(insertTask(fresh))
  expect(await beginSubmission(db, { kind: 'media', id: fresh.id }, current, ttl)).toBeNull()
  expect(await restarted.rotate(second, config, original)).toBeNull()

  const poll = await claimDue(db, media, ttl)
  expect(poll).not.toBeNull()
  expect(await restarted.withCredential(sender!, async () => 'stale')).toBeNull()
  expect(await restarted.withCredential(poll!, async (channel, key) => ({
    channel, authorized: key.equals(original),
  }))).toEqual({ channel: { ...first, ...config }, authorized: true })
  expect(await restarted.withCredential(live!, async (channel, key) => ({
    channel, authorized: key.equals(rotated),
  }))).toEqual({ channel: { ...second, ...replacement }, authorized: true })
  const stored = await db.execute<{ key_version: string; key_ciphertext: Buffer }>(sql`
    SELECT key_version, key_ciphertext FROM gateway.platform_ai_channels ORDER BY revision`)
  expect(stored.map(row => row.key_version)).toEqual(['first', 'second'])
  for (const row of stored) {
    expect(row.key_ciphertext.includes(original)).toBe(false)
    expect(row.key_ciphertext.includes(rotated)).toBe(false)
  }
}))

postgres('failed rotation preserves the current channel and concurrent writers publish one successor', () => withGateway(async db => {
  const channels = new PlatformChannels(db, new ChannelKeyring('first', keys))
  const first = await channels.create(config, original)
  await expect(channels.rotate(first, { ...config, weight: -1n }, rotated)).rejects.toThrow()
  expect(await channels.list()).toEqual([{ ...config, ...first }])
  const attempts = await Promise.all([original, rotated].map(key => channels.rotate(first, replacement, key)))
  const second = { ...first, revision: 2n }
  expect(attempts.filter(Boolean)).toEqual([second])
  expect(await channels.list()).toEqual([{ ...replacement, ...second }])
}))

postgres('provider errors and public metadata disclose no credentials, even when a key is retired', () => withGateway(async db => {
  const channels = new PlatformChannels(db, new ChannelKeyring('first', keys))
  const first = await channels.create(config, original)
  const task = record()
  await db.execute(insertTask(task))
  const live = await beginSubmission(db, { kind: 'media', id: task.id }, { ...first, submissionId: uuidv7() }, ttl)
  expect(live).not.toBeNull()
  const logs = [Bun.inspect(channels), Bun.inspect(await channels.list())]
  let retained: Buffer | undefined
  const failed = channels.withCredential(live!, async (_, key) => {
    retained = key
    throw new Error('upstream echoed ' + key.toString())
  })
  await expect(failed).rejects.toThrow('HUA_GW_OUTCOME_UNKNOWN')
  logs.push(await failed.then(Bun.inspect, error => Bun.inspect(error)))
  expect(retained).toEqual(Buffer.alloc(original.length))
  const retired = new PlatformChannels(db, new ChannelKeyring('second', new Map([['second', randomBytes(32)]])))
  const missing = retired.withCredential(live!, async () => 'unexpected')
  await expect(missing).rejects.toThrow('Channel credential unavailable')
  logs.push(await missing.then(Bun.inspect, error => Bun.inspect(error)))
  expect(logs.join('\n')).not.toContain(original.toString())
  expect(logs.join('\n')).not.toContain(Bun.inspect(original))
}))

postgres('a sender racing an uncommitted disable rechecks the channel before binding', () => withGateway(async db => {
  const channels = new PlatformChannels(db, new ChannelKeyring('first', keys))
  const first = await channels.create(config, original)
  const task = record()
  await db.execute(insertTask(task))
  const ref = { kind: 'media', id: task.id } as const
  const { pending } = await db.transaction(async tx => {
    await tx.execute(sql`UPDATE gateway.platform_ai_channels SET enabled = false WHERE channel_id = ${first.channelId}`)
    const pending = beginSubmission(db, ref, { ...first, submissionId: uuidv7() }, ttl)
    await waitForBlockedClaim(tx)
    return { pending }
  })
  expect(await pending).toBeNull()
  expect(await db.execute(sql`SELECT status, channel_id FROM gateway.gateway_tasks WHERE id = ${task.id}`))
    .toMatchObject([{ status: 'held', channel_id: null }])
}))

postgres('operator settings round-trip routing metadata and resume on a new revision', () => withGateway(async db => {
  const id = uuidv7()
  const value = channelSetting.parse({
    enabled: true, upstream: 'https://primary.invalid/v1', format: 'openai-chat', key_ref: 'primary-1', weight: '5',
    models: { sample: { alias: 'vendor', weight: '0', capabilities: { max_output_tokens: 100, tools: true } } },
  })
  const bytes = Buffer.from(original)
  const credential = () => ({ keys: new ChannelKeyring('first', keys), bytes: Buffer.from(original) })
  await db.transaction(async tx => {
    await putChannel(tx, id, undefined, value, () => ({ ...credential(), bytes }))
    expect(bytes.every(byte => byte === 0)).toBe(true)
    const [first] = await channelSettings(tx)
    expect(first).toEqual({ id, version: '1', value })
    await putChannel(tx, id, first, { enabled: false }, credential)
    const [disabled] = await channelSettings(tx)
    expect(disabled).toEqual({ id, version: '1', value: { enabled: false } })
    await putChannel(tx, id, disabled, value, credential)
    expect([...(await channelSettings(tx))]).toEqual([{ id, version: '2', value }])
  })
}))
