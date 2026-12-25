import { expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { ChannelKeyring } from '../src/channels/keyring.ts'
import { PlatformChannels } from '../src/channels/platform.ts'
import { ChannelSelector, supports, type Attempt, type Requirements } from '../src/channels/selection.ts'
import { claimDue, claimFreeProvider, finishWork, rebindSubmission } from '../src/db/leases.ts'
import { insertCall, insertTask, record, withGateway } from './gateway-db.ts'

const postgres = it.skipIf(!hasPostgres)
const leaseMs = 60_000
const credential = Buffer.from(randomBytes(32).toString('hex'))
const keyring = new ChannelKeyring('first', new Map([['first', randomBytes(32)]]))

type Setup = { weight?: bigint; route?: bigint; format?: string; aliases?: Record<string, string>; capabilities?: object | null }

const refused = (statusCode: number, retryAfterMs?: number) =>
  Object.assign(new Error('refused'), { statusCode, retryAfterMs })

async function gateway(db: CloudDatabase, capacity = 10) {
  const channels = new PlatformChannels(db, keyring)
  const names = new Map<string, string>()
  const selector = () => new ChannelSelector(db, channels, { leaseMs, capacity: () => capacity })
  const shared = selector()
  return {
    channels, selector,
    async add(name: string, { weight = 0n, route, format = 'chat', aliases = {}, capabilities = {} }: Setup = {}) {
      const created = await channels.create({ upstream: name, format, modelAliases: aliases, weight }, credential)
      names.set(created.channelId, name)
      if (capabilities) await db.execute(sql`
        INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
        VALUES (${uuidv7()}, ${created.channelId}, 'sample', ${JSON.stringify(capabilities)}::jsonb)`)
      if (route !== undefined) await db.execute(sql`
        INSERT INTO gateway.platform_ai_model_routes (id, model_key, channel_id, weight)
        VALUES (${uuidv7()}, 'sample', ${created.channelId}, ${route})`)
      return created
    },
    /** Submit a new held record. A provider answer that is an Error is thrown. */
    async submit(answers: Record<string, unknown> = {}, requires: Requirements = {}, kind: 'llm' | 'media' = 'llm',
      from = shared) {
      const row = record()
      await db.execute(kind === 'llm' ? insertCall(row) : insertTask(row))
      const ref = { kind, id: row.id }
      const attempts: Attempt[] = []
      const result = await from.submit({ ref, model: 'sample', formats: ['chat'], requires }, async attempt => {
        expect(attempt.key.equals(credential)).toBe(true)
        attempts.push(attempt)
        const answer = answers[attempt.route.upstream]
        if (answer instanceof Error) throw answer
        return answer ?? 'receipt'
      })
      return { ref, result, attempts, tried: attempts.map(({ route }) => route.upstream) }
    },
    cooling: async () => (await db.execute<{ channel_id: string }>(sql`
      SELECT channel_id FROM gateway.ai_route_protocol_stats WHERE cooldown_until > clock_timestamp()`))
      .map(row => names.get(row.channel_id)),
    liveSlots: async () => (await db.execute<{ holder_id: string }>(sql`
      SELECT holder_id FROM gateway.model_provider_leases WHERE lease_until > clock_timestamp()`)).map(row => row.holder_id),
  }
}

postgres('only enabled channels with the protocol and capabilities are used, under the provider alias', () => withGateway(async db => {
  const { channels, add, submit } = await gateway(db)
  await add('protocol', { format: 'responses', weight: 9n })
  await add('unlisted', { capabilities: null, weight: 9n })
  await add('small', { capabilities: { max_output_tokens: 1000, inputs: ['image'] }, weight: 9n })
  expect(await channels.disable(await add('disabled', { capabilities: { max_output_tokens: 8000, inputs: ['image'] } }))).toBe(true)
  const chosen = await add('chosen', {
    capabilities: { max_output_tokens: 8000, inputs: ['image'] }, aliases: { sample: 'vendor-model' },
  })
  const { result, attempts, tried } = await submit({}, { max_output_tokens: 4000, inputs: 'image' })
  expect(tried).toEqual(['chosen'])
  expect(attempts[0]).toMatchObject({ model: 'vendor-model', route: chosen })
  expect(result).toMatchObject({ status: 'accepted', value: 'receipt', ...chosen, lease: { version: 1n } })
  expect(await db.execute(sql`SELECT status, channel_id, submission_id FROM gateway.gateway_llm_calls`))
    .toMatchObject([{ status: 'submitting', channel_id: chosen.channelId, submission_id: attempts[0]!.submissionId }])
  expect((await submit({}, { max_output_tokens: 9000 })).result).toEqual({ status: 'unavailable', lease: null })
  expect((await submit()).attempts[0]!.route.upstream).toBe('small')
  expect(supports({ inputs: ['image', 'video'] }, { inputs: ['image', 'video'] })).toBe(true)
  expect(supports({ inputs: ['image'] }, { inputs: ['image', 'video'] })).toBe(false)
}))

postgres('a model weight overrides the channel weight and zero-weight channels only serve as standby', () => withGateway(async db => {
  const { add, submit } = await gateway(db)
  await add('muted', { weight: 100n, route: 0n })
  await add('heavy', { weight: 0n, route: 3n })
  await add('light', { weight: 1n })
  const picks: string[] = []
  for (let i = 0; i < 8; i++) picks.push(...(await submit()).tried)
  expect(picks.filter(name => name === 'heavy')).toHaveLength(6)
  expect(picks.filter(name => name === 'light')).toHaveLength(2)
  const { result, tried } = await submit({ heavy: refused(429), light: refused(429) })
  expect(tried.sort()).toEqual(['heavy', 'light', 'muted'])
  expect(tried[2]).toBe('muted')
  expect(result.status).toBe('accepted')
}))

postgres('refusals move the same hold across channels once each, then report the shared cooldown', () => withGateway(async db => {
  const { add, submit, selector, cooling, liveSlots } = await gateway(db)
  await add('primary', { weight: 5n })
  await add('backup', { weight: 1n })
  const answers = { primary: refused(429, 40_000), backup: refused(429, 20_000) }
  const { ref, result, attempts, tried } = await submit(answers, {}, 'media')
  expect(tried).toEqual(['primary', 'backup'])
  expect(attempts[0]!.submissionId).not.toBe(attempts[1]!.submissionId)
  expect(attempts[0]!.lease).toEqual(attempts[1]!.lease)
  if (result.status !== 'unavailable' || !result.lease) throw new Error('Expected a bound, unavailable submission')
  expect(result.retryAfterMs).toBeGreaterThan(10_000)
  expect(result.retryAfterMs).toBeLessThanOrEqual(20_000)
  expect(await liveSlots()).toEqual([])
  expect((await cooling()).sort()).toEqual(['backup', 'primary'])
  expect(await db.execute(sql`SELECT channel_id, submission_id FROM gateway.gateway_tasks WHERE id = ${ref.id}`))
    .toMatchObject([{ channel_id: attempts[1]!.route.channelId, submission_id: attempts[1]!.submissionId }])
  const { lease } = result
  expect(await db.transaction(tx => finishWork(tx, lease, { from: 'submitting', to: 'failed' }))).toBe(true)

  // Another instance sees the cooldown and leaves the record held.
  const waiting = await submit({}, {}, 'llm', selector())
  expect(waiting.tried).toEqual([])
  expect(waiting.result).toMatchObject({ status: 'unavailable', lease: null, retryAfterMs: expect.any(Number) })
  await db.execute(sql`UPDATE gateway.ai_route_protocol_stats SET cooldown_until = clock_timestamp()`)
  expect((await submit()).tried).toEqual(['primary'])
}))

for (const [reason, error] of [
  ['a timeout', Object.assign(new Error('late'), { name: 'TimeoutError' })],
  ['a reset connection', Object.assign(new Error('reset'), { code: 'ECONNRESET' })],
  ['an ambiguous 5xx', refused(503, 1000)],
] as const) {
  postgres(`${reason} is never sent to another channel and keeps its slot and binding`, () => withGateway(async db => {
    const { add, submit, cooling, liveSlots } = await gateway(db)
    await add('primary', { weight: 1n })
    await add('backup')
    const { ref, result, attempts, tried } = await submit({ primary: error })
    expect(tried).toEqual(['primary'])
    expect(result).toEqual({ status: 'unknown', lease: attempts[0]!.lease })
    expect(await cooling()).toEqual(['primary'])
    expect(await liveSlots()).toEqual([ref.id])
    expect(await db.execute(sql`SELECT status, submission_id FROM gateway.gateway_llm_calls`))
      .toMatchObject([{ status: 'submitting', submission_id: attempts[0]!.submissionId }])
  }))
}

postgres('a rejected request ends without trying another channel or affecting health', () => withGateway(async db => {
  const { add, submit, liveSlots } = await gateway(db)
  await add('primary', { weight: 1n })
  await add('backup')
  const { result, tried } = await submit({ primary: refused(400) })
  expect(tried).toEqual(['primary'])
  expect(result.status).toBe('rejected')
  expect(await liveSlots()).toEqual([])
  expect(await db.execute(sql`SELECT id FROM gateway.ai_route_protocol_stats`)).toHaveLength(0)
}))

postgres('a full channel is skipped without a penalty until its provider lease ends', () => withGateway(async db => {
  const { add, submit, cooling, liveSlots } = await gateway(db, 1)
  const primary = await add('primary', { weight: 1n })
  await add('backup')
  const [first, second, third] = [await submit(), await submit(), await submit()]
  expect([first.tried, second.tried, third.tried]).toEqual([['primary'], ['backup'], []])
  expect(third.result).toEqual({ status: 'unavailable', lease: null })
  expect((await liveSlots()).sort()).toEqual([first.ref.id, second.ref.id].sort())
  expect(await cooling()).toEqual([])
  await db.execute(sql`
    UPDATE gateway.model_provider_leases SET lease_until = clock_timestamp() WHERE channel_id = ${primary.channelId}`)
  expect((await submit()).tried).toEqual(['primary'])
}))

postgres('concurrent claims never exceed the channel capacity', () => withGateway(async db => {
  const channelId = uuidv7()
  const claims = await Promise.all(Array.from({ length: 20 }, () => claimFreeProvider(db, channelId, 3, uuidv7(), leaseMs)))
  expect(claims.filter(Boolean)).toHaveLength(3)
  expect(await claimFreeProvider(db, channelId, 0, uuidv7(), leaseMs)).toBeNull()
}))

postgres('concurrent senders of one record reach the provider once', () => withGateway(async db => {
  const { add, selector, liveSlots } = await gateway(db)
  await add('primary', { weight: 1n })
  await add('backup')
  const call = record()
  await db.execute(insertCall(call))
  let sent = 0
  const request = { ref: { kind: 'llm', id: call.id }, model: 'sample', formats: ['chat'], requires: {} } as const
  const results = await Promise.all([selector(), selector(), selector()].map(one => one.submit(request, async () => ++sent)))
  expect(sent).toBe(1)
  expect(results.map(({ status }) => status).sort()).toEqual(['accepted', 'superseded', 'superseded'])
  expect(await liveSlots()).toEqual([call.id])
}))

postgres('a cancelled, recovered or already accepted submission cannot move to another channel', () => withGateway(async db => {
  const { add, submit } = await gateway(db)
  await add('primary', { weight: 1n })
  const backup = await add('backup')
  const move = (lease: Attempt['lease'], previous: string) =>
    rebindSubmission(db, lease, previous, { ...backup, submissionId: uuidv7() }, leaseMs)
  for (const change of [
    sql`cancel_requested_at = now()`, sql`provider_task_id = 'receipt'`, sql`status = 'running'`,
    sql`lease_until = clock_timestamp()`,
  ]) {
    const { ref, attempts: [attempt] } = await submit({}, {}, 'media')
    expect(await move(attempt!.lease, uuidv7())).toBeNull()
    await db.execute(sql`UPDATE gateway.gateway_tasks SET ${change} WHERE id = ${ref.id}`)
    expect(await move(attempt!.lease, attempt!.submissionId)).toBeNull()
  }
  const { ref, attempts: [attempt] } = await submit({}, {}, 'media')
  await db.execute(sql`UPDATE gateway.gateway_tasks SET lease_until = clock_timestamp() WHERE id = ${ref.id}`)
  const recovered = await claimDue(db, ref, leaseMs)
  expect(await move(attempt!.lease, attempt!.submissionId)).toBeNull()
  expect(await move(recovered!, attempt!.submissionId)).toEqual(recovered)
}))

postgres('health totals are shared, and a rotation clears a cooldown that late failures cannot restore', () => withGateway(async db => {
  const { channels, add, submit, selector, cooling } = await gateway(db)
  const first = await add('primary', { weight: 1n })
  await submit()
  await submit({ primary: refused(401) }, {}, 'llm', selector())
  expect(await db.execute(sql`SELECT successes::int, failures::int, protocol FROM gateway.ai_route_protocol_stats`))
    .toMatchObject([{ successes: 1, failures: 1, protocol: 'chat' }])
  expect(await cooling()).toEqual(['primary'])
  const config = { upstream: 'primary', format: 'chat', modelAliases: {}, weight: 1n }
  const second = await channels.rotate(first, config, credential)
  expect(await cooling()).toEqual([])

  const call = record()
  await db.execute(insertCall(call))
  const late = await selector().submit(
    { ref: { kind: 'llm', id: call.id }, model: 'sample', formats: ['chat'], requires: {} },
    async () => {
      await channels.rotate(second!, config, credential)
      throw refused(401)
    })
  expect(late.status).toBe('unavailable')
  expect(await cooling()).toEqual([])
  expect((await submit()).attempts[0]!.route.revision).toBe(3n)
}))

postgres('a channel whose credential cannot be loaded is skipped without contacting the provider', () => withGateway(async db => {
  const { add, submit, cooling } = await gateway(db)
  const broken = await add('broken', { weight: 1n })
  await add('backup')
  await db.execute(sql`UPDATE gateway.platform_ai_channels SET key_version = 'retired' WHERE channel_id = ${broken.channelId}`)
  expect((await submit()).tried).toEqual(['backup'])
  expect(await cooling()).toEqual(['broken'])
}))
