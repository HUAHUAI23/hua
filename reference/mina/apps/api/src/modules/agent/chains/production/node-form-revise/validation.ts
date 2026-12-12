/** 将模型提案编译为受模型能力、参数结构和资产白名单约束的变更。 */
import type {
  NodeFormChange,
  NodeFormMediaItem,
  NodeFormParamValue,
  NodeFormProposal,
  NodeFormSnapshot,
} from '@mina/contracts/modules/canvas/node-form-revise'
import type { MediaSlotName } from '@mina/contracts/modules/media'
import type { MediaObjectKind } from '@mina/contracts/modules/media/media-object'

import type { ModelRegistry } from '../../../../tasks/models/model-registry'
import type { ModelSpec } from '../../../../tasks/models/model-spec'
import type { RawNodeFormChange, RawNodeFormResponse } from './schema'

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right)
const value = (params: Record<string, unknown>, key: string): NodeFormParamValue =>
  Object.hasOwn(params, key)
    ? { present: true, value: params[key] as Extract<NodeFormParamValue, { present: true }>['value'] }
    : { present: false }

const schemaKeys = (spec: ModelSpec): Set<string> => {
  const shape = (spec.paramsSchema as { shape?: unknown }).shape
  return new Set(shape && typeof shape === 'object' ? Object.keys(shape) : [])
}

export interface NodeFormAssetMediaReference {
  mediaKind: Extract<MediaObjectKind, 'audio' | 'image'>
  mediaObjectId: string
  refKey: string
}

const slotKind = (slot: MediaSlotName): MediaObjectKind => {
  if (slot === 'referenceAudios') return 'audio'
  if (slot === 'referenceVideos') return 'video'
  return 'image'
}

const stableId = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

const mediaAfter = (
  snapshot: NodeFormSnapshot,
  rawChanges: RawNodeFormChange[],
  assetMedia: readonly NodeFormAssetMediaReference[],
): { changes: NodeFormChange[]; items: NodeFormMediaItem[] } => {
  let items = [...snapshot.mediaSlots]
  const changes: NodeFormChange[] = []
  for (const raw of rawChanges) {
    if (raw.field !== 'media') continue
    const beforeItems = items.filter((item) => item.slot === raw.slot).sort((a, b) => a.order - b.order)
    const before = beforeItems.map((item) => item.slotItemId)
    const allowed = new Set(before)
    if (new Set(raw.after).size !== raw.after.length || raw.after.some((id) => !allowed.has(id))) continue
    if (raw.op === 'reorder' && (raw.after.length !== before.length || before.some((id) => !raw.after.includes(id)))) continue
    if (raw.op === 'remove' && raw.after.length >= before.length) continue
    if (same(before, raw.after)) continue
    const byId = new Map(beforeItems.map((item) => [item.slotItemId, item]))
    const nextSlot = raw.after.flatMap((id, order) => {
      const item = byId.get(id)
      return item ? [{ ...item, order }] : []
    })
    items = [...items.filter((item) => item.slot !== raw.slot), ...nextSlot]
    changes.push({ ...raw, before })
  }
  const assetByRef = new Map(assetMedia.map((reference) => [reference.refKey, reference]))
  for (const raw of rawChanges) {
    if (raw.field !== 'media_add') continue
    const refKey = raw.refKey.replace(/^@/, '')
    const reference = assetByRef.get(refKey)
    if (!reference || slotKind(raw.slot) !== reference.mediaKind) continue
    const currentSlot = items.filter((item) => item.slot === raw.slot).sort((left, right) => left.order - right.order)
    if (currentSlot.some((item) =>
      item.source.type === 'media_object' && item.source.mediaObjectId === reference.mediaObjectId)) continue
    const slotItemId = `slot_item_ai_${stableId(`${raw.slot}:${reference.refKey}:${raw.id}`)}`
    const item: NodeFormMediaItem = {
      mediaKind: reference.mediaKind,
      order: currentSlot.length,
      slot: raw.slot,
      slotItemId,
      source: { mediaObjectId: reference.mediaObjectId, type: 'media_object' },
    }
    items = [...items, item]
    changes.push({
      after: {
        item: {
          mediaKind: reference.mediaKind,
          mediaObjectId: reference.mediaObjectId,
          refKey: reference.refKey,
          slotItemId,
        },
        present: true,
      },
      before: { present: false },
      field: 'media_add',
      ...(raw.groupId ? { groupId: raw.groupId } : {}),
      id: raw.id,
      reason: raw.reason,
      slot: raw.slot,
    })
  }
  return { changes, items }
}

const supportsMedia = (spec: ModelSpec, items: NodeFormMediaItem[]): boolean => {
  const counts = new Map<MediaSlotName, number>()
  for (const item of items) {
    const kind = item.mediaKind ?? (item.source.type === 'external_url' ? item.source.kind : undefined)
    if (kind && kind !== slotKind(item.slot)) return false
    counts.set(item.slot, (counts.get(item.slot) ?? 0) + 1)
  }
  for (const [slot, count] of counts) {
    const capability = spec.capabilities.media[slot]
    if (typeof capability === 'boolean') {
      if (!capability || count > 1) return false
      continue
    }
    if (!capability || count > capability.max || count < (capability.min ?? 0)) return false
  }
  return true
}

const modelSpec = (registry: ModelRegistry, ref: NodeFormSnapshot | Extract<RawNodeFormChange, { field: 'model' }>['after']): ModelSpec | undefined => {
  try {
    return registry.get(ref.kind, ref.provider, ref.model)
  } catch {
    return undefined
  }
}

/** 把创作输出编译成经过白名单约束且完整回填 before 的提案。 */
export const compileNodeFormProposal = (
  registry: ModelRegistry,
  snapshot: NodeFormSnapshot,
  response: RawNodeFormResponse,
  assetMedia: readonly NodeFormAssetMediaReference[] = [],
): NodeFormProposal | undefined => {
  if (!response.proposal) return undefined
  const unique = [...new Map(response.proposal.changes.map((change) => [change.id, change])).values()]
  const media = mediaAfter(snapshot, unique, assetMedia)
  const changes: NodeFormChange[] = [...media.changes]

  const prompt = unique.findLast((change): change is Extract<RawNodeFormChange, { field: 'prompt' }> => change.field === 'prompt')
  if (prompt && prompt.after !== snapshot.prompt) changes.unshift({ ...prompt, before: snapshot.prompt })

  const rawModel = unique.find((change): change is Extract<RawNodeFormChange, { field: 'model' }> => change.field === 'model')
  const currentSpec = modelSpec(registry, snapshot)
  let targetSpec = currentSpec
  let modelChange: Extract<NodeFormChange, { field: 'model' }> | undefined
  if (rawModel && rawModel.after.kind === snapshot.kind) {
    const candidate = modelSpec(registry, rawModel.after)
    if (candidate && supportsMedia(candidate, media.items) && !same(rawModel.after, {
      kind: snapshot.kind, model: snapshot.model, provider: snapshot.provider,
    })) {
      targetSpec = candidate
      const targetKeys = schemaKeys(candidate)
      modelChange = {
        ...rawModel,
        before: { kind: snapshot.kind, model: snapshot.model, provider: snapshot.provider },
        groupId: rawModel.groupId ?? `model:${rawModel.id}`,
        resetParamKeys: Object.keys(snapshot.params).filter((key) => !targetKeys.has(key)),
      }
    }
  }
  if (!targetSpec || !supportsMedia(targetSpec, media.items)) {
    return undefined
  }

  const keys = schemaKeys(targetSpec)
  const targetParams: Record<string, unknown> = modelChange
    ? { ...(targetSpec.publicDescriptor?.defaults ?? {}) }
    : { ...snapshot.params }
  if (modelChange) {
    for (const [key, entry] of Object.entries(snapshot.params)) {
      if (keys.has(key)) targetParams[key] = entry
    }
  }
  const rawParamReasons = new Map<string, RawNodeFormChange>()
  for (const raw of unique) {
    if (raw.field !== 'param' || !keys.has(raw.key)) continue
    rawParamReasons.set(raw.key, raw)
    if (raw.after.present) targetParams[raw.key] = raw.after.value
    else delete targetParams[raw.key]
  }
  const parsedParams = targetSpec.paramsSchema.safeParse(targetParams)
  if (parsedParams.success) {
    if (modelChange) changes.push(modelChange)
    const finalParams = parsedParams.data
    for (const key of new Set([...Object.keys(snapshot.params), ...Object.keys(finalParams)])) {
      const before = value(snapshot.params, key)
      const after = value(finalParams, key)
      if (same(before, after)) continue
      const raw = rawParamReasons.get(key)
      changes.push({
        after,
        before,
        field: 'param',
        ...(raw?.groupId
          ? { groupId: raw.groupId }
          : modelChange
            ? { groupId: modelChange.groupId }
            : {}),
        id: raw?.id ?? `model-param-${key}`,
        key,
        reason: raw?.reason ?? modelChange?.reason ?? 'Align parameters with the proposed model.',
      })
    }
  }
  return changes.length > 0
    ? { baseHash: snapshot.baseHash, changes: changes.slice(0, 24), summary: response.proposal.summary }
    : undefined
}
