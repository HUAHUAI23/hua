import { expect, test } from 'bun:test'

import { warmUpGate } from './warm-up-gate'

test('the gate opens when told, and on its own after the limit when the leader never speaks', async () => {
  const told = warmUpGate(10_000)
  let open = false
  void told.opened.then(() => { open = true })
  await Promise.resolve()
  expect(open).toBe(false)
  told.open()
  await told.opened
  expect(open).toBe(true)

  const started = Date.now()
  await warmUpGate(20).opened
  expect(Date.now() - started).toBeGreaterThanOrEqual(15)
})
