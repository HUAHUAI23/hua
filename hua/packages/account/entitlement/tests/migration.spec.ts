import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { expect, it } from 'vitest'
import * as entitlement from '../src/index.ts'

it('registers a strict local cache once across plugin reloads and separates public and private rows', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  try {
    ctx.provide('huaDb', database)
    const plugin = ctx.plugin(entitlement)
    await plugin
    const insert = (kind: string, user: string, account: string): void => {
      database.transaction(tx => tx.run('INSERT INTO cloud_cache VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [uuidv7(), 'prod', user, account, kind, 'data', 1, 1]))
    }
    insert('catalog', '', '')
    insert('balance', 'user', 'account')
    insert('entitlement', 'user', 'account')
    expect(() => { insert('entitlement', 'user', 'account') }).toThrow(/UNIQUE/)
    expect(() => { insert('other', 'user', 'account') }).toThrow(/CHECK/)
    expect(() => { insert('catalog', 'user', 'account') }).toThrow(/CHECK/)
    expect(() => { insert('balance', '', 'account') }).toThrow(/CHECK/)
    expect(() => { insert('entitlement', 'user', '') }).toThrow(/CHECK/)
    expect(() => { insert('entitlement', '', '') }).toThrow(/CHECK/)
    await plugin.dispose()
    await ctx.plugin(entitlement)
    database.read(tx => {
      expect(tx.get("SELECT strict FROM pragma_table_list WHERE name = 'cloud_cache'")?.strict).toBe(1)
      expect(tx.all("SELECT version FROM hua_migrations WHERE module = 'entitlement'")).toEqual([{ version: 1 }])
      expect(tx.all('SELECT id FROM cloud_cache')).toHaveLength(3)
      expect(tx.all('SELECT * FROM cloud_outbox')).toEqual([])
    })
  } finally {
    await ctx.fiber.dispose()
    cleanup()
  }
})
