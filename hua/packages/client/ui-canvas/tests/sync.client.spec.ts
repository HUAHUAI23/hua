import { expect, it, onTestFinished, vi } from 'vitest'
import * as Y from 'yjs'
import { newCanvasId } from '@hua/ids'
import { Mirror } from '../src/client/mirror.ts'
import { synchronize } from '../src/client/sync.ts'

it('acknowledges contiguous updates, resumes at a fresh snapshot on gaps and stops retrying a closed stream', async () => {
  const host = new Y.Doc()
  const mirror = new Mirror()
  onTestFinished(() => { host.destroy(); mirror.dispose() })
  const send = vi.fn()
  const dispose = vi.fn()
  const publish = vi.fn()
  const status = vi.fn()
  const update = Y.encodeStateAsUpdate(host)
  const encoded = Buffer.from(update).toString('base64')
  let seq = 0
  const opened: number[] = []
  await synchronize({
    snapshot: async () => ({ ok: true, value: { seq, update } }),
    follow: (_id, cursor) => {
      opened.push(cursor)
      return {
        send, dispose, end: vi.fn(),
        async *[Symbol.asyncIterator]() {
          if (cursor === 0) {
            yield { seq: 1, update: encoded }
            seq = 3
            yield { seq, update: encoded }
          }
        },
      }
    },
  }, newCanvasId(), mirror, new AbortController().signal, publish, status)
  expect(send.mock.calls).toEqual([[{ appliedSeq: 1 }]])
  expect(opened).toEqual([0, 3])
  expect(dispose).toHaveBeenCalledTimes(2)
  expect(status).toHaveBeenLastCalledWith(true)
  expect(mirror.seq).toBe(3)
})

it('ignores late snapshots after leaving a canvas', async () => {
  const mirror = new Mirror()
  onTestFinished(() => { mirror.dispose() })
  const abort = new AbortController()
  const publish = vi.fn()
  const status = vi.fn()
  const follow = vi.fn()
  const run = synchronize({
    snapshot: async () => ({ ok: true, value: { seq: 0, update: Uint8Array.of(0, 0) } }),
    follow,
  }, newCanvasId(), mirror, abort.signal, publish, status)
  abort.abort()
  await run
  expect(publish).not.toHaveBeenCalled()
  expect(follow).not.toHaveBeenCalled()
  expect(status).not.toHaveBeenCalled()
})
