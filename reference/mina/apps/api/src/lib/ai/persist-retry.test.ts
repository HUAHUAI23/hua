import { expect, test } from 'bun:test'
import { retryModelResultSave, waitForModelResultSave } from './persist-retry'

test('a serialization failure repeats only the save operation with the same generated content', async () => {
  let writes = 0
  const manuscript = '完整稿件 🐈'
  const result = await retryModelResultSave(async () => {
    if (++writes < 3) throw Object.assign(new Error('serialization failure'), { code: '40001' })
    return manuscript
  })
  expect(result).toBe(manuscript)
  expect(writes).toBe(3)
})
test('ownership and version conflicts are never retried', async () => {
  let writes = 0
  const error = Object.assign(new Error('document changed'), { code: 'SCRIPT_GENERATION_TARGET_STALE' })
  await expect(retryModelResultSave(async () => { writes++; throw error })).rejects.toBe(error)
  expect(writes).toBe(1)
})

test('an unresponsive save is bounded independently of generation and cancellation preserves the ownership error', async () => {
  await expect(waitForModelResultSave(new Promise(() => {}), undefined, 5))
    .rejects.toMatchObject({ code: 'AI_RESPONSE_PERSIST_FAILED', details: { phase: 'persist' } })
  const controller = new AbortController(), error = new Error('ownership lost')
  const pending = waitForModelResultSave(new Promise(() => {}), controller.signal)
  controller.abort(error)
  await expect(pending).rejects.toBe(error)
})
