import { describe, expect, it } from 'bun:test'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import { scriptReplayReset } from './event-replay'

const event = (sequence: number, scriptId = 'script'): ScriptRunEvent => ({ id: `event-${sequence}`, scriptId, sequence,
  type: 'step.started', payload: {}, createdAt: '2026-10-16T00:00:00.000Z' })
const reset = (events: unknown[] = []): ScriptRunEvent => ({ ...event(4), type: 'stream.reset',
  payload: { streamEpoch: 'epoch', replayFloor: 3, events } })

describe('script process replay reset', () => {
  it('moves the cursor to the committed watermark, retaining valid events below a pruning hole', () => {
    expect(scriptReplayReset(reset([event(1),event(3)]))).toEqual({ epoch: 'epoch', floor: 3, sequence: 4, events: [event(1),event(3)] })
    expect(scriptReplayReset({ ...reset(), sequence: 0, payload: { streamEpoch: 'empty', replayFloor: 0, events: [] } })?.events).toEqual([])
  })
  it('excludes nested resets, other scripts, future events and malformed rows', () => {
    expect(scriptReplayReset(reset([event(1),reset(),event(2,'other'),event(5),{}]))?.events).toEqual([event(1)])
    expect(scriptReplayReset({ ...reset(), payload: { streamEpoch: 'epoch', replayFloor: 5 } })).toBeUndefined()
    expect(scriptReplayReset({ ...reset(), payload: { replayFloor: 3 } })).toBeUndefined()
  })
})
