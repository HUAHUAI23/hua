import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { createTestEnvironment } from '@hua/test-support'
import { reopen } from '../../../generation/gen-tasks/tests/fixture.ts'
import { Receipts } from '../../../generation/gen-tasks/src/receipts.ts'
import { migrate, session, settle } from './fixture.ts'

it('reports undelivered results per Session until delivery is confirmed', async () => {
  const env = await createTestEnvironment()
  try {
    migrate(env.database)
    const receipts = new Receipts(env.database, 10)
    const other = SessionId('other-session')
    expect(receipts.undelivered(session)).toBe(false)
    settle(env.database)
    settle(env.database, 'succeeded', other)
    expect(receipts.undelivered(session)).toBe(true)
    const lease = receipts.claim(session, 100)!
    expect(receipts.undelivered(session)).toBe(true)
    receipts.finish(lease, 'unknown', 101)
    expect(receipts.undelivered(session)).toBe(true)
    receipts.finish(receipts.claim(session, 102)!, 'delivered', 103)
    expect(receipts.undelivered(session)).toBe(false)
    expect(receipts.undelivered(other)).toBe(true)
  } finally {
    await env.cleanup()
  }
})

it('serializes competing writers and rejects late confirmation after takeover', async () => {
  const env = await createTestEnvironment()
  try {
    migrate(env.database)
    const notice = settle(env.database)
    const other = reopen(env.databasePath, env.home)
    try {
      const first = new Receipts(env.database, 10)
      const second = new Receipts(other, 10)
      const lease = first.claim(session, 100)!
      expect(lease.notices).toEqual([notice])
      expect(second.scan(101)).toEqual({ sessions: new Set(), next: 110 })
      expect(second.claim(session, 109)).toBeUndefined()
      expect(first.renew(lease, 109)).toBe(true)
      expect(second.claim(session, 110)).toBeUndefined()
      expect(first.renew(lease, 119)).toBe(false)
      const replacement = second.claim(session, 119)!
      expect(replacement.notices).toEqual([notice])
      first.finish(lease, 'delivered', 120)
      second.finish(replacement, 'unknown', 121)
      expect(first.scan(122).sessions).toEqual(new Set([session]))
      const retry = first.claim(session, 122)!
      first.finish(retry, 'delivered', 123)
      expect(second.scan(124).sessions.size).toBe(0)
      expect(second.claim(session, 124)).toBeUndefined()
      expect(other.read(db => db.get('SELECT delivered_at,lease_owner,lease_until FROM gen_task_deliveries')))
        .toEqual({ delivered_at: 123, lease_owner: null, lease_until: null })
    } finally {
      other.close()
    }
  } finally {
    await env.cleanup()
  }
})
