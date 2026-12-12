import { expect, test } from 'bun:test'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import { ScriptEventStream } from './script-event-stream'

const event = (sequence: number): ScriptRunEvent => ({ id: `event-${sequence}`, scriptId: 'script',
  sequence, type: 'stage.started', createdAt: new Date(0).toISOString(), payload: {} })

test('replays bounded pages and collapses 10000 live notifications while a reader is paused', async () => {
  const hold = Promise.withResolvers<boolean>()
  let blocked = true, reads = 0, projected = 0
  const sent: number[] = [], limits: number[] = []
  const rows = Array.from({ length: 123 }, (_, i) => event(i + 1))
  const stream = new ScriptEventStream({ sinceSequence: 0, pageSize: 20,
    async read(after, limit) { reads++; limits.push(limit); return rows.filter(row => row.sequence > after).slice(0, limit) },
    async project(row) { projected++; return row },
    ready: () => blocked ? hold.promise : Promise.resolve(true),
    send: row => sent.push(row.sequence), fail: error => { throw error },
  })
  const work = stream.wake()
  let reused = true
  for (let i = 0; i < 10_000; i++) reused &&= stream.wake() === work
  expect(reused).toBe(true)
  expect(reads).toBe(0); expect(projected).toBe(0)
  blocked = false; hold.resolve(true); await work
  expect(sent).toEqual(rows.map(row => row.sequence))
  expect(reads).toBe(7); expect(limits.every(limit => limit === 20)).toBe(true)
  rows.push(event(124)); await stream.wake()
  expect(sent.at(-1)).toBe(124)
  await stream.close()
})

test('a live commit racing an empty read gets another page and no event is lost', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const rows: ScriptRunEvent[] = [], sent: number[] = []
  let first = true
  const stream = new ScriptEventStream({ sinceSequence: 0,
    async read(after, limit) {
      if (first) { first = false; entered.resolve(); await release.promise; return [] }
      return rows.filter(row => row.sequence > after).slice(0, limit)
    }, project: async row => row, ready: async () => true, send: row => sent.push(row.sequence), fail: error => { throw error },
  })
  const work = stream.wake(); await entered.promise
  rows.push(event(1)); void stream.wake(); release.resolve(); await work
  expect(sent).toEqual([1]); await stream.close()
})

test('close waits for active projection and prevents late delivery; reconnect uses last client sequence', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const sent: number[] = [], cursors: number[] = []
  const stream = new ScriptEventStream({ sinceSequence: 42,
    async read(after) { cursors.push(after); return [event(43)] },
    async project(row) { entered.resolve(); await release.promise; return row },
    ready: async () => true, send: row => sent.push(row.sequence), fail: error => { throw error },
  })
  void stream.wake(); await entered.promise
  const closed = stream.close(); release.resolve(); await closed
  expect(sent).toEqual([]); expect(cursors).toEqual([42])
  await stream.wake(); expect(cursors).toEqual([42])
})

test('failed projection closes the stream without skipping its event or leaking private payload', async () => {
  const errors: unknown[] = [], sent: number[] = []
  const stream = new ScriptEventStream({ sinceSequence: 0, read: async () => [event(1)],
    project: async () => { throw new Error('lookup failed') }, ready: async () => true,
    send: row => sent.push(row.sequence), fail: error => errors.push(error),
  })
  await stream.wake(); await stream.wake()
  expect(errors).toHaveLength(1); expect(sent).toEqual([]); await stream.close()
})

test('reset packets replace a stale cursor and use the new epoch and replay floor on the next read', async () => {
  const cursors: unknown[][] = [], sent: ScriptRunEvent[] = []
  let read = 0
  const reset: ScriptRunEvent = { ...event(4), type: 'stream.reset', payload: { streamEpoch: 'new-epoch', replayFloor: 3, events: [event(2)] } }
  const stream = new ScriptEventStream({ sinceSequence: 100, streamEpoch: 'old-epoch', replayFloor: 1,
    async read(...cursor) { cursors.push(cursor); return read++ === 0 ? [reset] : read === 2 ? [event(5)] : [] },
    project: async row => row, ready: async () => true, send: row => sent.push(row), fail: error => { throw error },
  })
  await stream.wake(); await stream.wake()
  expect(cursors).toEqual([[100,50,'old-epoch',1], [4,50,'new-epoch',3]])
  expect(sent.map(row => [row.type,row.sequence])).toEqual([['stream.reset',4],['stage.started',5]])
  await stream.close()
})

const observation = (observed: number, finished = false): ScriptRunEvent => ({ ...event(0), id: `progress-${observed}-${finished}`,
  type: 'stream.progress', payload: { phase: 'model_progress', stepRunId: 'step', modelCallId: 'call',
    modelCallStartedAt: 0, modelObservedAt: observed, modelCallFinished: finished } })

test('10000 observations coalesce under backpressure without event reads or cursor advancement', async () => {
  const hold = Promise.withResolvers<boolean>(), sent: ScriptRunEvent[] = [], cursors: number[] = []
  let blocked = false
  const stream = new ScriptEventStream({ sinceSequence: 42, read: async cursor => { cursors.push(cursor); return [] },
    readObservations: async () => [observation(1)], ready: () => blocked ? hold.promise : Promise.resolve(true),
    project: async row => row, send: row => sent.push(row), fail: error => { throw error },
  })
  await stream.wake(); sent.length = 0
  blocked = true
  for (let i = 2; i <= 10001; i++) stream.observe(observation(i))
  // Explicit wake represents a periodic poll; it must not replace the queued
  // live observation with its older durable snapshot.
  const work = stream.wake(); blocked = false; hold.resolve(true); await work
  expect(sent.map(row => [row.type, row.sequence, row.payload.modelObservedAt])).toEqual([['stream.progress',42,10001]])
  expect(cursors).toEqual([42,42])
  stream.observe(observation(10002))
  await Bun.sleep(70)
  expect(cursors).toEqual([42,42])
  expect(sent.at(-1)?.payload.modelObservedAt).toBe(10002)
  await stream.wake(); expect(cursors.at(-1)).toBe(42)
  await stream.close()
})

test('snapshot reconnect, terminal deduplication and reset do not alter the event cursor', async () => {
  const sent: ScriptRunEvent[] = []
  let current = observation(10), reset = false
  const stream = new ScriptEventStream({ sinceSequence: 7, read: async () => reset ? [{ ...event(7), type: 'stream.reset',
    payload: { streamEpoch: 'new', replayFloor: 0, events: [] } }] : [], readObservations: async () => [current],
    ready: async () => true, project: async row => row, send: row => sent.push(row), fail: error => { throw error },
  })
  await stream.wake(); await stream.wake(); expect(sent).toHaveLength(1)
  current = observation(10, true); await stream.wake(); expect(sent).toHaveLength(2)
  current = observation(11); await stream.wake(); expect(sent).toHaveLength(2)
  reset = true; current = observation(10, true); await stream.wake()
  expect(sent.slice(-2).map(row => row.type)).toEqual(['stream.reset','stream.progress'])
  await stream.close()
})

test('idle probes read nothing until the durable cursor or a progress snapshot changes', async () => {
  const rows = [event(1)], sent: string[] = [], reads: Array<[number, string | undefined]> = []
  let observationReads = 0
  const observation = (observed: number): ScriptRunEvent => ({ id: `progress-${observed}`, scriptId: 'script', sequence: 1, type: 'stream.progress',
    createdAt: new Date(observed).toISOString(), payload: { phase: 'model_progress', stepRunId: 'step', modelCallId: 'call',
      modelCallStartedAt: 1, modelObservedAt: observed, modelCallFinished: observed === 3 } })
  let latest = observation(2)
  const stream = new ScriptEventStream({ sinceSequence: 0,
    async read(after, limit, epoch) { reads.push([after, epoch]); return rows.filter(row => row.sequence > after).slice(0, limit) },
    async readObservations() { observationReads++; return [latest] },
    project: async row => row, ready: async () => true, send: row => sent.push(row.id), fail: error => { throw error },
  })
  await stream.wake()
  expect(sent).toEqual(['event-1', 'progress-2'])
  const settle = () => new Promise(resolve => setTimeout(resolve, 80))
  // Baseline after the opening read, then repeated unchanged probes: no reads.
  stream.probe({ stream: { lastSequence: 1, replayFloor: 0, epoch: 'epoch-a' }, progressAt: 't1' })
  for (let i = 0; i < 5; i++) stream.probe({ stream: { lastSequence: 1, replayFloor: 0, epoch: 'epoch-a' }, progressAt: 't1' })
  await settle()
  expect(reads).toHaveLength(1); expect(observationReads).toBe(1)
  // A missed terminal observation is recovered from its newer durable snapshot.
  latest = observation(3)
  stream.probe({ stream: { lastSequence: 1, replayFloor: 0, epoch: 'epoch-a' }, progressAt: 't2' })
  await settle()
  expect(reads).toHaveLength(1); expect(observationReads).toBe(2); expect(sent.at(-1)).toBe('progress-3')
  // A missed durable event advances the cursor and is replayed.
  rows.push(event(2))
  stream.probe({ stream: { lastSequence: 2, replayFloor: 0, epoch: 'epoch-a' }, progressAt: 't2' })
  await settle()
  expect(sent.at(-1)).toBe('event-2')
  // A rotated epoch is read with the learned old epoch so the server can reset.
  stream.probe({ stream: { lastSequence: 2, replayFloor: 0, epoch: 'epoch-b' }, progressAt: 't2' })
  await settle()
  expect(reads.at(-1)).toEqual([2, 'epoch-a'])
  // Deleted or foreign scripts produce no probe result and no read.
  const count = reads.length
  stream.probe(undefined); await settle()
  expect(reads).toHaveLength(count)
  await stream.close()
})
