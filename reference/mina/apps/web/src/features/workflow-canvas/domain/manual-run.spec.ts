import { expect, test } from 'bun:test'
import { ManualRunChanged, manualRun } from './manual-run'
import { ApiClientError } from '../../../lib/http'

test('five clicks, lost response and retry share one operation, deliberate rerun gets another', async () => {
  const calls: string[] = []
  const run = () => manualRun('workflow', 'shot', async id => {
    calls.push(id)
    if (calls.length === 1) throw new Error('lost response')
    return 'shot'
  })
  const results = await Promise.allSettled(Array.from({ length: 5 }, run))
  expect(results.every(r => r.status === 'rejected')).toBe(true)
  expect(calls).toHaveLength(1)
  await run()
  await run()
  expect(calls[0]).toBe(calls[1])
  expect(calls[1]).not.toBe(calls[2])
})

test('rejection releases a request key', async () => {
  const calls: string[] = []
  for (const error of [new ApiClientError(422, 'invalid', undefined, 'invalid'), new ManualRunChanged(), new ManualRunChanged()]) {
    const result = await manualRun('wf', 'card', async id => {
      calls.push(id)
      throw error
    }).catch(reason => reason)
    expect(result).toBe(error)
  }
  expect(calls[1]).not.toBe(calls[2])
  expect(calls[0]).not.toBe(calls[1])
})
