import { newNodeId } from '@hua/ids'
import type { CanvasNode } from '@hua/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createPendingNodeEditStore, PendingEditSaveError } from '../src/client/pending-edits.ts'

describe.each(['text', 'image_generation', 'video_generation'] as const)('%s autosave', nodeType => {
  function data(value: string, title = 'initial'): CanvasNode['data'] {
    return nodeType === 'text'
      ? { nodeType, title, text: value }
      : { nodeType, title, prompt: value, mediaView: { versions: [] }, mediaSlots: {}, params: {} }
  }

  it.each(['keep', 'accept'])('pauses queued edits when an external delta precedes the first receipt, then %s', async choice => {
    const edits = createPendingNodeEditStore()
    const id = newNodeId()
    const receipt = Promise.withResolvers<number>()
    let seq = 0
    let mirror = data('initial')
    const deliver = (next: CanvasNode['data']) => {
      mirror = next
      edits.reconcileSeq(++seq)
    }
    const read = () => edits.mergeNode({
      id, createdBy: 'person', frame: { position: { x: 0, y: 0 } }, data: mirror,
    })?.data
    const persist = vi.fn(async (next: CanvasNode['data']) => {
      deliver(next)
      return seq === 1 ? receipt.promise : seq
    })
    const submit = (next: CanvasNode['data']) =>
      edits.submit(id, next, persist, () => mirror, () => seq, vi.fn())
    const first = submit(data('mine'))
    await Promise.resolve()
    expect(read()).toEqual(data('mine'))
    const second = submit(data('draft'))
    const run = edits.flush(id)
    expect(read()).toEqual(data('draft'))
    deliver(data('external', 'renamed'))
    expect(read()).toEqual(data('external', 'renamed'))
    expect(edits.conflict(id)?.stored).toBe('draft')
    receipt.resolve(1)
    await Promise.all([first, second])
    await expect(run).rejects.toThrow(PendingEditSaveError)
    expect(persist).toHaveBeenCalledTimes(1)
    deliver(data('', 'latest'))
    expect(read()).toEqual(data('', 'latest'))
    expect(edits.conflict(id)?.stored).toBe('draft')
    await expect(edits.flush(id)).rejects.toThrow(PendingEditSaveError)
    edits.setConflict(id, undefined)
    if (choice === 'keep') await submit(data('draft', 'latest'))
    await edits.flush(id)
    expect(persist).toHaveBeenCalledTimes(choice === 'keep' ? 2 : 1)
    expect(mirror).toEqual(data(choice === 'keep' ? 'draft' : '', 'latest'))
  })

  it('keeps a queued title change while the field waits for a choice', async () => {
    const edits = createPendingNodeEditStore()
    const id = newNodeId()
    let mirror = data('before')
    const receipt = Promise.withResolvers<number>()
    const persist = vi.fn().mockReturnValueOnce(receipt.promise).mockResolvedValue(3)
    let seq = 0
    const submit = (next: CanvasNode['data']) =>
      edits.submit(id, next, persist, () => mirror, () => seq, vi.fn())
    const first = submit(data('mine'))
    await Promise.resolve()
    const second = submit(data('', 'renamed'))
    mirror = data('external')
    seq = 2
    receipt.resolve(1)
    await Promise.all([first, second])
    expect(persist).toHaveBeenLastCalledWith(data('external', 'renamed'), mirror)
    expect(edits.conflict(id)?.stored).toBe('')
    await expect(edits.flush(id)).rejects.toThrow(PendingEditSaveError)
  })
})
