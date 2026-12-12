/** 验证节点表单提案的状态派生、应用与撤销。 */
import { describe, expect, test } from 'bun:test'
import type { NodeFormChange } from '@mina/contracts/modules/canvas/node-form-revise'

import { applyNodeFormChanges, createNodeFormSnapshot, nodeFormChangeState } from './node-form-assistant'

const task = {
  kind: 'image_generation' as const,
  model: 'dev-image',
  params: { count: 1, size: '1024x1024' },
  prompt: 'before',
  provider: 'dev',
}

const slots = {
  inputImages: [{
    id: 'slot_1', order: 0, required: true, slot: 'inputImages' as const,
    source: { kind: 'image' as const, metadata: { private: true }, type: 'external_url' as const, url: 'https://signed.example/secret' },
  }],
}

describe('node form assistant client domain', () => {
  test('snapshot strips external URLs and hashes current truth', () => {
    const value = createNodeFormSnapshot({ mediaSlots: slots, nodeId: 'node_1', task, workflowId: 'workflow_1' })
    expect(value.baseHash.startsWith('nfs_')).toBe(true)
    expect(value.mediaSlots[0]?.source).toEqual({ kind: 'image', type: 'external_url' })
    expect(JSON.stringify(value)).not.toContain('signed.example')
  })

  test('applies prompt, param and media changes as one pure patch', () => {
    const changes: NodeFormChange[] = [
      { after: 'after', before: 'before', field: 'prompt', id: 'prompt', reason: 'clearer' },
      { after: { present: true, value: 2 }, before: { present: true, value: 1 }, field: 'param', id: 'count', key: 'count', reason: 'variants' },
      { after: [], before: ['slot_1'], field: 'media', id: 'media', op: 'remove', reason: 'remove', slot: 'inputImages' },
    ]
    const result = applyNodeFormChanges(task, slots, changes)
    expect(result.task.prompt).toBe('after')
    expect(result.task.params.count).toBe(2)
    expect(result.mediaSlots.inputImages).toEqual([])
    expect(nodeFormChangeState(changes[0]!, result.task, result.mediaSlots)).toBe('applied')
  })

  test('marks a proposal stale after unrelated manual divergence', () => {
    const change: NodeFormChange = { after: 'after', before: 'before', field: 'prompt', id: 'prompt', reason: 'clearer' }
    expect(nodeFormChangeState(change, { ...task, prompt: 'manual' }, slots)).toBe('stale')
  })

  test('adds and reverts a server-compiled story asset media item', () => {
    const change: NodeFormChange = {
      after: {
        item: {
          mediaKind: 'image',
          mediaObjectId: 'media_hero',
          refKey: 'img_hero',
          slotItemId: 'slot_item_ai_hero',
        },
        present: true,
      },
      before: { present: false },
      field: 'media_add',
      id: 'add-hero',
      reason: 'identity reference',
      slot: 'inputImages',
    }
    const applied = applyNodeFormChanges(task, slots, [change])
    const added = applied.mediaSlots.inputImages?.at(-1)
    expect(added).toBeDefined()
    expect(added?.id).toBe('slot_item_ai_hero')
    expect(added?.source).toEqual({
      mediaObjectId: 'media_hero',
      type: 'media_object',
    })
    expect(nodeFormChangeState(change, applied.task, applied.mediaSlots)).toBe('applied')
    const reverted = applyNodeFormChanges(applied.task, applied.mediaSlots, [{
      ...change,
      after: change.before,
      before: change.after,
    }])
    expect(reverted.mediaSlots.inputImages?.some((item) => item.id === 'slot_item_ai_hero')).toBe(false)
  })
})
