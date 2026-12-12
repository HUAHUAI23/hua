/** 计算节点表单提案状态，并把可接受变更写入真实表单值。 */
import {
  nodeFormSnapshotHash,
  type NodeFormChange,
  type NodeFormMediaItem,
  type NodeFormSnapshot,
} from '@mina/contracts/modules/canvas/node-form-revise'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots } from '@mina/contracts/modules/media'

import type { NodeTaskFormValue } from '../forms/model-form-utils'

const stable = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`)
    .join(',')}}`
}

const equal = (left: unknown, right: unknown): boolean => stable(left) === stable(right)

const safeMediaItem = (item: NodeMediaSlotItem): NodeFormMediaItem => ({
  order: item.order,
  slot: item.slot,
  slotItemId: item.id,
  source: item.source.type === 'external_url'
    ? { kind: item.source.kind, type: 'external_url' }
    : item.source,
})

export const createNodeFormSnapshot = (input: {
  mediaSlots: NodeMediaSlots
  nodeId?: string | undefined
  nodeTitle?: string | undefined
  task: NodeTaskFormValue
  workflowId: string
}): NodeFormSnapshot => {
  const mediaSlots = Object.values(input.mediaSlots)
    .flatMap((items) => items ?? [])
    .map(safeMediaItem)
    .sort((left, right) => left.slot.localeCompare(right.slot) || left.order - right.order)
  const hashable = {
    kind: input.task.kind,
    mediaSlots,
    model: input.task.model,
    params: input.task.params,
    prompt: input.task.prompt,
    provider: input.task.provider,
  }
  return {
    ...hashable,
    baseHash: nodeFormSnapshotHash(hashable),
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.nodeTitle ? { nodeTitle: input.nodeTitle } : {}),
    workflowId: input.workflowId,
  }
}

const paramValue = (params: Record<string, unknown>, key: string) =>
  Object.hasOwn(params, key) ? { present: true as const, value: params[key] } : { present: false as const }

const mediaIds = (slots: NodeMediaSlots, slot: MediaSlotName): string[] =>
  [...(slots[slot] ?? [])].sort((left, right) => left.order - right.order).map((item) => item.id)

const mediaAddValue = (
  slots: NodeMediaSlots,
  change: Extract<NodeFormChange, { field: 'media_add' }>,
) => {
  const expected = change.after.present ? change.after.item : change.before.present ? change.before.item : undefined
  if (!expected) return { present: false as const }
  const item = (slots[change.slot] ?? []).find((candidate) =>
    candidate.id === expected.slotItemId &&
    candidate.source.type === 'media_object' &&
    candidate.source.mediaObjectId === expected.mediaObjectId)
  return item ? { item: expected, present: true as const } : { present: false as const }
}

export type NodeFormChangeState = 'applied' | 'pending' | 'stale'

export const nodeFormChangeState = (
  change: NodeFormChange,
  task: NodeTaskFormValue,
  mediaSlots: NodeMediaSlots,
): NodeFormChangeState => {
  const current = change.field === 'prompt'
    ? task.prompt
    : change.field === 'model'
      ? { kind: task.kind, model: task.model, provider: task.provider }
      : change.field === 'param'
        ? paramValue(task.params, change.key)
        : change.field === 'media_add'
          ? mediaAddValue(mediaSlots, change)
          : mediaIds(mediaSlots, change.slot)
  if (equal(current, change.after)) return 'applied'
  if (equal(current, change.before)) return 'pending'
  return 'stale'
}

export const applyNodeFormChanges = (
  task: NodeTaskFormValue,
  mediaSlots: NodeMediaSlots,
  changes: readonly NodeFormChange[],
): { mediaSlots: NodeMediaSlots; task: NodeTaskFormValue } => {
  const nextTask: NodeTaskFormValue = { ...task, params: { ...task.params } }
  const nextSlots: NodeMediaSlots = structuredClone(mediaSlots)
  for (const change of changes) {
    if (change.field === 'prompt') {
      nextTask.prompt = change.after
      continue
    }
    if (change.field === 'model') {
      nextTask.kind = change.after.kind
      nextTask.model = change.after.model
      nextTask.provider = change.after.provider
      for (const key of change.resetParamKeys) delete nextTask.params[key]
      continue
    }
    if (change.field === 'param') {
      if (change.after.present) nextTask.params[change.key] = change.after.value
      else delete nextTask.params[change.key]
      continue
    }
    if (change.field === 'media_add') {
      const current = nextSlots[change.slot] ?? []
      if (!change.after.present) {
        nextSlots[change.slot] = current
          .filter((item) => change.before.present ? item.id !== change.before.item.slotItemId : true)
          .map((item, order) => ({ ...item, order }))
        continue
      }
      const proposed = change.after.item
      const withoutProposed = current.filter((item) => item.id !== proposed.slotItemId)
      const added: NodeMediaSlotItem = {
        id: proposed.slotItemId,
        order: withoutProposed.length,
        required: true,
        slot: change.slot,
        source: { mediaObjectId: proposed.mediaObjectId, type: 'media_object' },
      }
      nextSlots[change.slot] = [
        ...withoutProposed,
        added,
      ].map((item, order) => ({ ...item, order }))
      continue
    }
    const byId = new Map((nextSlots[change.slot] ?? []).map((item) => [item.id, item]))
    nextSlots[change.slot] = change.after.flatMap((id, order) => {
      const item = byId.get(id)
      return item ? [{ ...item, order }] : []
    })
  }
  return { mediaSlots: nextSlots, task: nextTask }
}
