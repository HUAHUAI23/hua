/** 验证节点表单提案的确定性编译与资产白名单约束。 */
import { describe, expect, test } from 'bun:test'

import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import { DevImageSpec } from '../../../../tasks/models/dev/image.spec'
import { ModelRegistry } from '../../../../tasks/models/model-registry'
import { compileNodeFormProposal } from './validation'

const snapshot = (): NodeFormSnapshot => ({
  baseHash: 'nfs_00000001',
  kind: 'image_generation',
  mediaSlots: [
    { order: 0, slot: 'inputImages', slotItemId: 'slot_1', source: { mediaObjectId: 'media_1', type: 'media_object' } },
    { order: 1, slot: 'inputImages', slotItemId: 'slot_2', source: { mediaObjectId: 'media_2', type: 'media_object' } },
  ],
  model: 'dev-image',
  nodeId: 'node_1',
  params: { count: 1, size: '1024x1024' },
  prompt: 'old prompt',
  provider: 'dev',
  workflowId: 'workflow_1',
})

const registry = () => {
  const value = new ModelRegistry()
  value.register(new DevImageSpec())
  return value
}

describe('compileNodeFormProposal', () => {
  test('backfills factual before values and validates params', () => {
    const proposal = compileNodeFormProposal(registry(), snapshot(), {
      reply: 'Done',
      proposal: {
        summary: 'Prompt and count',
        changes: [
          { after: 'new prompt', field: 'prompt', id: 'prompt', reason: 'Clearer' },
          { after: { present: true, value: 4 }, field: 'param', id: 'count', key: 'count', reason: 'More variants' },
        ],
      },
    })
    expect(proposal?.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ after: 'new prompt', before: 'old prompt', field: 'prompt' }),
      expect.objectContaining({ before: { present: true, value: 1 }, field: 'param', key: 'count' }),
    ]))
  })

  test('allows only remove/reorder of existing media ids', () => {
    const proposal = compileNodeFormProposal(registry(), snapshot(), {
      reply: 'Media',
      proposal: {
        summary: 'Media cleanup',
        changes: [
          { after: ['slot_1'], field: 'media', id: 'remove', op: 'remove', reason: 'One reference', slot: 'inputImages' },
          { after: ['slot_1', 'invented'], field: 'media', id: 'invent', op: 'reorder', reason: 'Bad', slot: 'inputImages' },
        ],
      },
    })
    expect(proposal?.changes).toHaveLength(1)
    expect(proposal?.changes[0]).toMatchObject({ after: ['slot_1'], before: ['slot_1', 'slot_2'] })
  })

  test('drops out-of-range and unknown parameter proposals', () => {
    const proposal = compileNodeFormProposal(registry(), snapshot(), {
      reply: 'No unsafe changes',
      proposal: {
        summary: 'Unsafe params',
        changes: [
          { after: { present: true, value: 99 }, field: 'param', id: 'count', key: 'count', reason: 'Too high' },
          { after: { present: true, value: true }, field: 'param', id: 'ghost', key: 'ghost', reason: 'Unknown' },
        ],
      },
    })
    expect(proposal).toBeUndefined()
  })

  test('resolves only allow-listed story asset refs into media additions', () => {
    const proposal = compileNodeFormProposal(registry(), snapshot(), {
      reply: 'Add the selected character reference.',
      proposal: {
        summary: 'Add character reference',
        changes: [
          { field: 'media_add', id: 'add', reason: 'Keep identity stable', refKey: 'img_hero', slot: 'inputImages' },
          { field: 'media_add', id: 'invented', reason: 'Unsafe', refKey: 'img_missing', slot: 'inputImages' },
        ],
      },
    }, [{ mediaKind: 'image', mediaObjectId: 'media_hero', refKey: 'img_hero' }])
    expect(proposal?.changes).toHaveLength(1)
    expect(proposal?.changes[0]).toMatchObject({
      after: {
        item: { mediaKind: 'image', mediaObjectId: 'media_hero', refKey: 'img_hero' },
        present: true,
      },
      before: { present: false },
      field: 'media_add',
      slot: 'inputImages',
    })
  })
})
