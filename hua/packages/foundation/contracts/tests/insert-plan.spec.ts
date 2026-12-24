import { newCanvasId, newNodeId, uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import { InsertPlanResultSchema, PlanNodeReceiptSchema } from '../src/index.ts'

const created = { key: 's01-image', nodeId: newNodeId(), action: 'created' }
const updated = {
  key: 's01-video', nodeId: newNodeId(), action: 'updated', staleOutput: true, skipReason: 'prompt_edited',
}
const skipped = {
  key: 's02-video', nodeId: newNodeId(), action: 'skipped', staleOutput: false, skipReason: 'unchanged',
}
const identity = { kind: 'shot', documentId: uuidv7(), shotId: 's01' }
const first = { identity, inputFingerprint: 'a'.repeat(64), groupId: newNodeId(), nodes: [created, updated] }
const second = { identity: { ...identity, shotId: 's02' }, inputFingerprint: 'b'.repeat(64), nodes: [skipped] }
const receipt = { canvasId: newCanvasId(), seq: 42, items: [first, second], orphanNodeIds: [newNodeId()] }

describe('plan insertion receipts', () => {
  it('round-trips shot bindings, partial prompt skips, stale outputs and orphans', () => {
    const parsed = InsertPlanResultSchema.parse(receipt)
    expect(parsed).toEqual(receipt)
    expect(InsertPlanResultSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
  })

  it('reports the managed section of an episode plan with its own node ID', () => {
    const sectionNodeId = newNodeId()
    expect(InsertPlanResultSchema.parse({ ...receipt, sectionNodeId }).sectionNodeId).toBe(sectionNodeId)
    expect(InsertPlanResultSchema.safeParse({ ...receipt, sectionNodeId: first.groupId }).success).toBe(false)
  })

  it.each([
    { ...skipped, skipReason: undefined },
    { ...skipped, skipReason: 'invalid' },
    { ...updated, skipReason: 'unchanged' },
    { ...updated, staleOutput: undefined },
    { ...created, staleOutput: true },
    { ...created, nodeId: 's01-image' },
  ])('rejects invalid node outcomes %j', node => {
    expect(PlanNodeReceiptSchema.safeParse(node).success).toBe(false)
  })

  it.each([
    { items: [first, { ...second, identity }] },
    { items: [first, { ...second, nodes: [{ ...skipped, key: created.key }] }] },
    { items: [first, { ...second, nodes: [{ ...skipped, nodeId: updated.nodeId }] }] },
    { orphanNodeIds: [first.groupId] },
    { orphanNodeIds: [updated.nodeId] },
  ])('rejects conflicting node or shot mappings %j', patch => {
    expect(InsertPlanResultSchema.safeParse({ ...receipt, ...patch }).success).toBe(false)
  })
})
