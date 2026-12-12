import { expect, test } from 'bun:test'
import { CreateChatMessageSchema } from '../src/modules/chat/chat.schemas'
import { NodeFormMediaSourceSchema } from '../src/modules/canvas/node-form-revise.schemas'

test('node-form chat accepts attached references and both node-output resolution modes', () => {
  const sources = [
    { type: 'media_object', mediaObjectId: 'reference-1' },
    { type: 'media_object', mediaObjectId: 'reference-2' },
    { type: 'media_object', mediaObjectId: 'reference-3' },
    { type: 'external_url', kind: 'image', url: 'https://private.example/signed' },
    { type: 'node_output', nodeId: 'upstream-1', resolve: 'current_media' },
    { type: 'node_output', nodeId: 'upstream-2', resolve: 'run_output',
      selector: { resourceKind: 'image', role: 'generated_image', index: 0 } },
  ]
  const message = CreateChatMessageSchema.parse({
    chainKey: 'production.node_form_revise', parts: [{ type: 'text', text: '如何优化' }],
    formTarget: { baseHash: 'nfs_00000001', workflowId: 'workflow', nodeId: 'shot',
      kind: 'video_generation', provider: 'volcengine', model: 'seedance', prompt: 'A quiet room', params: { durationSeconds: 12 },
      mediaSlots: sources.map((source, order) => ({ source, order, slot: 'referenceImages', slotItemId: `ref-${order}` })),
    },
  })
  expect(message.formTarget?.mediaSlots).toHaveLength(6)
  expect(message.formTarget?.mediaSlots[3]?.source).not.toHaveProperty('url')
})

test('invalid node-output selectors return validation failures, never schema construction errors', () => {
  for (const source of [
    { type: 'node_output', nodeId: 'upstream', resolve: 'run_output' },
    { type: 'node_output', nodeId: 'upstream', resolve: 'unknown' },
    { type: 'media_object', mediaObjectId: '' },
  ]) expect(NodeFormMediaSourceSchema.safeParse(source).success).toBe(false)
})
