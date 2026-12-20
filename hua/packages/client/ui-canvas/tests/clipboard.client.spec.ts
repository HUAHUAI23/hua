import { Context } from '@deepseek-ai/cordis'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import * as canvasYjs from '@hua/canvas-yjs'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createNodeClipboard, createPendingNodeEditStore, flushClipboardEdits, PendingEditSaveError } from '../src/client/pending-edits.ts'

async function groupedImage() {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    cleanup()
  })
  ctx.provide('huaDb', database)
  await ctx.plugin(canvasYjs)
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = {
    request: { namespace: 'canvas', method: 'edit', args: {} }, service: 'canvasRemote', signal,
    peer: { id: 'peer' as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
    uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
    uplink: () => (async function* () {})(),
  }
  const remote = new canvasYjs.CanvasRemoteController(ctx.extend({ invocation }), canvasYjs.Config({}))
  const canvasId = ctx.canvas.create({ title: 'Nested groups' }).id
  const origin = { author: 'person', clientId: invocation.peer.id } as const
  const { created } = ctx.canvas.apply(canvasId, [
    { op: 'add_node', tempId: 'image', node: { nodeType: 'image_generation', title: 'A', prompt: '', params: { quality: 'low' } } },
    { op: 'group', kind: 'flow_group', tempId: 'inner', memberTempIds: ['image'], nodeIds: [] },
    { op: 'group', kind: 'node_group', tempId: 'outer', memberTempIds: ['inner'], nodeIds: [] },
  ], origin)
  const read = () => ctx.canvas.read(canvasId)
  const image = read().nodes.find(node => node.id === created.image)!
  const data = image.data
  if (data.nodeType !== 'image_generation') throw new Error('Missing image')
  const edits = createPendingNodeEditStore()
  const gate = Promise.withResolvers<undefined>()
  const save = (quality: string) => edits.submit(image.id, { ...data, params: { quality } }, async next => {
    await gate.promise
    if (next.nodeType !== 'image_generation') throw new Error('Expected image')
    return ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId: image.id, patch: {
      nodeType: next.nodeType, params: next.params,
    } }], origin).seq
  }, () => data, () => 1, vi.fn())
  void save('medium')
  void save('high')
  return { edits, gate, read, created, remote, target: { canvasId }, canvas: ctx.canvas, origin }
}

it.each(['copy_nodes', 'duplicate_nodes'] as const)('waits for queued descendant edits before %s', async op => {
  const { edits, gate, read, created, remote, target } = await groupedImage()
  const nodeIds = [created.outer!]
  const copied = flushClipboardEdits(read().nodes, nodeIds, edits).then(() => {
    remote.edit(target, { op, nodeIds })
    if (op === 'copy_nodes') remote.edit(target, { op: 'paste_nodes' })
  })
  gate.resolve(undefined)
  await copied
  const images = read().nodes.filter(node => node.data.nodeType === 'image_generation')
  expect(images.map(node => node.data)).toMatchObject([
    { params: { quality: 'high' } }, { params: { quality: 'high' } },
  ])
})

it('flushes overlapping selections once and rejects capture if the last save fails', async () => {
  const { edits, gate, read, created } = await groupedImage()
  const flush = vi.spyOn(edits, 'flush')
  const ready = flushClipboardEdits(read().nodes, [created.outer!, created.image!], edits)
  gate.reject(new Error('Save failed'))
  await expect(ready).rejects.toBeInstanceOf(PendingEditSaveError)
  expect(flush).toHaveBeenCalledTimes(3)
})

it('pastes B with its parameters after the earlier selection A finishes saving last', async () => {
  const { canvas, origin, edits, gate, read, created, remote, target } = await groupedImage()
  const b = canvas.apply(target.canvasId, [{
    op: 'add_node', tempId: 'b',
    node: { nodeType: 'image_generation', title: 'B', prompt: 'Sunrise', params: { quality: 'medium' } },
  }], origin).created.b!
  const clipboard = createNodeClipboard()
  const send = vi.fn(async (id: string) => { remote.edit(target, { op: 'copy_nodes', nodeIds: [id] }) })
  const copy = (id: string) => clipboard.copy(flushClipboardEdits(read().nodes, [id], edits), () => send(id))
  const first = copy(created.image!)
  expect(await copy(b)).toBe(true)
  gate.resolve(undefined)
  expect(await first).toBe(false)
  expect(send.mock.calls).toEqual([[b]])
  expect(await clipboard.current).toBe(true)
  const pasted = remote.edit(target, { op: 'paste_nodes' })
  if (typeof pasted !== 'object') throw new Error('Missing paste receipt')
  expect(read().nodes.find(node => node.id === pasted.nodeId)?.data).toMatchObject({
    title: 'B', prompt: 'Sunrise', params: { quality: 'medium' },
  })
})
