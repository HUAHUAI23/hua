import { storyboardNodeInputDigest } from '@mina/contracts/modules/series/storyboard-video-sync'
import type { CreateRunWithSnapshotInput } from '../workflows/repositories/workflow-run.repository'
import { HttpError } from '../../lib/http/http-error'

export type ImageReceipt = 'bound' | 'pending' | 'candidate' | 'sync_failed' | 'unavailable' | 'generation_failed' | 'partial'

/** A task can outlive its sync receipt. A failed render alone still permits a retry. */
export function imageReceiptWithRuntime(saved: ImageReceipt | undefined, status: string | undefined) {
  if (status === 'queued' || status === 'preparing' || status === 'running') return 'pending'
  return saved ?? (status === 'succeeded' ? 'unavailable' : undefined)
}

/** A successful render without a usable result needs inspection before any new paid work. */
export function imageWork(receipt: ImageReceipt | undefined, hasImage: boolean, redraw = false, force = false) {
  if (receipt === 'pending') return 'wait'
  if (force) return 'generate'
  if (receipt === 'candidate' || receipt === 'sync_failed' || receipt === 'partial') return 'recover'
  if (receipt === 'bound' || receipt === 'unavailable') return hasImage ? 'reuse' : 'recover'
  return hasImage && !redraw ? 'reuse' : 'generate'
}

/** Resolve only the execution snapshot. Keep the authored canvas intact for subsequent runs. */
export function remainingAssetSection(input: CreateRunWithSnapshotInput, omitted: ReadonlyMap<string, string | undefined>) {
  if (!omitted.size) return input
  const selected = new Set(input.executableNodeIds)
  for (const id of omitted.keys()) selected.delete(id)
  // A missing producer also excludes its consumers. An available picture ends that dependency.
  const blocked = [...omitted.keys()].filter(id => !omitted.get(id))
  const children = new Map<string, string[]>()
  for (const { nodeId, dependsOnNodeId } of input.dependencies) {
    const list = children.get(dependsOnNodeId) ?? []
    list.push(nodeId)
    children.set(dependsOnNodeId, list)
  }
  for (const id of blocked) for (const child of children.get(id) ?? []) {
    if (selected.delete(child)) blocked.push(child)
  }
  if (!selected.size) throw new HttpError(409, 'WORKFLOW_ASSET_NOTHING_TO_DO', {
    messageKey: 'api_error_agent_nothing_to_do',
    fallbackMessage: 'No remaining images can be submitted. Check pending tasks and asset candidates.',
  })

  const inputDigests = { ...input.inputDigests }
  const snapshotNodes = input.snapshotNodes.map(node => {
    if (!selected.has(node.id) || node.data.nodeType !== 'image_generation') return node
    const images = node.data.mediaSlots?.inputImages
    if (!images?.some(slot => slot.source.type === 'node_output' && omitted.has(slot.source.nodeId))) return node
    const inputImages = images.map(slot => {
      const mediaObjectId = slot.source.type === 'node_output' && omitted.get(slot.source.nodeId)
      return mediaObjectId ? { ...slot, source: { type: 'media_object' as const, mediaObjectId } } : slot
    })
    const updated = { ...node, data: { ...node.data, mediaSlots: { ...node.data.mediaSlots, inputImages } } }
    inputDigests[node.id] = storyboardNodeInputDigest(updated)
    return updated
  })
  return { ...input, snapshotNodes, inputDigests, executableNodeIds: [...selected],
    dependencies: input.dependencies.filter(d => selected.has(d.nodeId) && selected.has(d.dependsOnNodeId)),
    snapshotEdges: input.snapshotEdges.filter(edge => !selected.has(edge.target) || !omitted.has(edge.source)
      || edge.data?.connection?.kind !== 'media_link') }
}
