import { expect, test } from 'bun:test'
import type { ModelCallProgress } from '@mina/contracts/schemas/model-call'
import { createModelProgressPublisher } from './model-progress-publisher'

const progress = (count: number): ModelCallProgress => ({ modelState: 'text', modelCallStartedAt: 0, modelObservedAt: count,
  modelLastProgressAt: count, modelTextCharacters: count, modelReasoningEvents: 0, modelProgressEvents: count })

test('slow persistence retains the newest progress without concurrent writes or an unbounded backlog', async () => {
  let release!: () => void, active = 0, maximum = 0
  const seen: number[] = []
  const publisher = createModelProgressPublisher(async value => {
    maximum = Math.max(maximum, ++active); seen.push(value.modelTextCharacters)
    if (seen.length === 1) await new Promise<void>(resolve => { release = resolve })
    active--
  }, () => { throw new Error('Unexpected failure') })
  publisher.publish(progress(1))
  for (let i = 2; i <= 100; i++) publisher.publish(progress(i))
  release(); await publisher.flush()
  expect(seen).toEqual([1, 100]); expect(maximum).toBe(1)
})
test('a progress store failure cancels the owner and is observed before the task finishes', async () => {
  const failure = new Error('owner lost'), stopped: unknown[] = []
  const publisher = createModelProgressPublisher(async () => { throw failure }, error => stopped.push(error))
  publisher.publish(progress(1))
  await expect(publisher.flush()).rejects.toBe(failure)
  expect(stopped).toEqual([failure])
})

test('cancellation settles a flush even when persistence hangs and discards queued observations', async () => {
  const controller = new AbortController(), stopped = new Error('cancelled')
  let release!: () => void
  const seen: number[] = []
  const publisher = createModelProgressPublisher(async value => {
    seen.push(value.modelTextCharacters)
    await new Promise<void>(resolve => { release = resolve })
  }, () => {})
  publisher.publish(progress(1)); publisher.publish(progress(2))
  const flush = publisher.flush(controller.signal)
  controller.abort(stopped); publisher.stop()
  await expect(flush).rejects.toBe(stopped)
  release(); await publisher.flush()
  publisher.publish(progress(3)); await publisher.flush()
  expect(seen).toEqual([1])
})
