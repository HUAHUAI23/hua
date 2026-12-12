import { expect, test } from 'bun:test'
import type { Sql } from 'postgres'

import { upgradeScriptMethodBindings } from './upgrade-script-method-bindings'

const fakeClient = () => {
  const queries: string[] = []
  const client = (async (parts: TemplateStringsArray) => {
    const query = parts.join(' ')
    queries.push(query)
    return query.includes('count(*)') ? [{ count: '3' }] : { count: 3 }
  }) as unknown as Sql
  return { client, queries }
}

test('script method binding upgrade is a read-only audit by default', async () => {
  const { client, queries } = fakeClient()

  await expect(upgradeScriptMethodBindings(client)).resolves.toEqual({ candidates: 3, dryRun: true, updated: 0 })
  expect(queries).toHaveLength(1)
  expect(queries[0]).toContain('market_trial_listing_id IS NULL')
  expect(queries[0]).toContain('deleted_at IS NULL')
})

test('script method binding upgrade writes only when explicitly requested', async () => {
  const { client, queries } = fakeClient()

  await expect(upgradeScriptMethodBindings(client, { dryRun: false })).resolves.toEqual({ candidates: 3, dryRun: false, updated: 3 })
  expect(queries).toHaveLength(2)
  expect(queries[1]).toContain('UPDATE scripts')
})
