import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { StoryboardPromptRevision } from '@mina/contracts/modules/canvas/node-form-revise'
import { defaultSelectorForMediaSlot } from '@mina/contracts/modules/canvas/group-conversion'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import type { NodeMediaSlotItem, NodeMediaSlots } from '@mina/contracts/modules/media'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { promptDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { storyboardNodeFingerprint, type StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import {
  bindShot, documentShotBindings, isShotFlowGroup, newShotGroupNodeId, newShotVideoNodeId, shotOrigin, unbindShot, type ShotBindings,
} from '@mina/contracts/modules/canvas/shot-bindings'
import { repairShotParents } from '@mina/contracts/modules/canvas/plan-projection'
import { HttpError } from '../../lib/http/http-error'

export type StoryboardCanvasSnapshot = { nodes: WorkflowCanvasNode[]; edges: WorkflowCanvasEdge[]; shotBindings: ShotBindings }
type Snapshot = StoryboardCanvasSnapshot
const conflict = (message: string): never => { throw new HttpError(409, 'STORYBOARD_VIDEO_CONFLICT', { fallbackMessage: message, messageKey: 'api_error_storyboard_video_conflict' }) }
const originOf = (node: WorkflowCanvasNode) => node.data.nodeType === 'video_generation' || node.data.nodeType === 'flow_group'
  ? node.data.config.origin : undefined

/** Called inside the document transaction, against the latest persisted canvas. */
export function synchronizeStoryboardSnapshot(
  snapshot: Snapshot,
  before: StoryDocument,
  after: StoryDocument,
  sync?: StoryboardVideoSync,
  revision?: StoryboardPromptRevision,
): Snapshot & { skippedShotIds?: string[] } {
  const previous = parseStoryboardProtocol(before.content)
  const next = parseStoryboardProtocol(after.content)
  // An incomplete editor draft is never evidence that bound shots were deleted.
  if ((!next.ok && after.content.trim()) || next.value.some(shot => !shot.shotId)) {
    if (sync || revision) conflict('The storyboard is incomplete. Repair it before updating video nodes.')
    return snapshot
  }
  const nodes = structuredClone(snapshot.nodes)
  let edges = structuredClone(snapshot.edges)
  let shotBindings: ShotBindings = { ...snapshot.shotBindings }
  // Bindings are one value per shot, so a shot can never have two bound videos.
  const bound = documentShotBindings(snapshot.shotBindings, before.id)
  const shots = new Map(next.value.map(shot => [shot.shotId!, shot]))
  const previousShots = new Map(previous.value.map(shot => [shot.shotId, shot]))
  const videoFor = (shotId: string) => {
    const id = bound.get(shotId)?.video
    const node = id ? nodes.find(entry => entry.id === id) : undefined
    return node?.data.nodeType === 'video_generation' ? node : undefined
  }
  const refFor = (shotId: string) => ({ documentId: after.id, shotId })
  const skippedShotIds: string[] = []
  if (revision) {
    for (const binding of revision.expectedAuxiliaryBindings ?? []) {
      const input = nodes.find(node => node.id === binding.nodeId)
      if (!input || storyboardNodeFingerprint(input) !== binding.fingerprint) conflict('A shot dependency changed. Regenerate the suggestion; no changes were saved.')
    }
    const target = videoFor(revision.shotId)
    if (sync || revision.documentId !== before.id || revision.baseVersion !== before.version
      || previousShots.get(revision.shotId)?.body !== revision.beforeBody || shots.get(revision.shotId)?.body !== revision.body
      || !target || target.id !== revision.nodeId
      || target.data.nodeType !== 'video_generation' || !target.data.config.task
      || storyboardNodeFingerprint(target) !== revision.fingerprint) {
      conflict('The storyboard or bound video node changed. Regenerate the suggestion; no changes were saved.')
    }
  }
  if (sync) {
    if (sync.documentId !== before.id || sync.baseVersion !== before.version) conflict('The storyboard version or binding changed. Reload and retry.')
    const expected = new Map(sync.expectedBindings.map(binding => [binding.shotId, binding]))
    if (expected.size !== sync.expectedBindings.length || expected.size !== sync.items.length) {
      conflict('The video plan must contain every selected shot exactly once.')
    }
    for (const binding of sync.expectedAuxiliaryBindings ?? []) {
      const node = nodes.find(entry => entry.id === binding.nodeId)
      if (!node || storyboardNodeFingerprint(node) !== binding.fingerprint) conflict('A shot dependency changed while AI was working. Reload and retry; no changes were saved.')
    }
    const seen = new Set<string>()
    // Shots the person changed on the canvas while the AI worked: their edit stands.
    const skipped = new Set<string>()
    for (const item of sync.items) {
      const identity = item.identity
      if (!identity || identity.kind !== 'shot') return conflict('Invalid storyboard video identity.')
      if (identity.documentId !== before.id || !shots.has(identity.shotId)
        || seen.has(identity.shotId) || item.status === 'failed') conflict('Invalid or duplicate storyboard video update.')
      const shotId = identity.shotId
      seen.add(shotId)
      const binding = expected.get(shotId)
      const current = videoFor(shotId)
      if (!binding || current?.id !== binding.nodeId
        || (current && storyboardNodeFingerprint(current) !== binding.fingerprint)) {
        if (sync.perShot && binding) { skipped.add(shotId); continue }
        conflict('A selected video node was edited, removed, or rebound while AI was working. Reload and retry; no changes were saved.')
      }
      if (item.nodes.filter(node => node.nodeType === 'video_generation').length !== 1) conflict('Each shot must produce exactly one video node.')
    }
    if (skipped.size === sync.items.length) conflict('Every selected video node was edited, removed, or rebound while AI was working. Reload and retry; no changes were saved.')
    if (skipped.size) {
      skippedShotIds.push(...skipped)
      sync = { ...sync, items: sync.items.filter(item => !(item.identity?.kind === 'shot' && skipped.has(item.identity.shotId))) }
    }
  }
  // A removed shot takes its bound video and group, and any candidate created for it.
  const removed = new Set<string>()
  for (const [shotId, binding] of bound) if (!shots.has(shotId)) {
    removed.add(binding.video)
    if (binding.group) removed.add(binding.group)
    shotBindings = unbindShot(shotBindings, refFor(shotId))
  }
  for (const node of nodes) {
    const origin = originOf(node)
    if (origin?.documentId === before.id && !shots.has(origin.shotId)) removed.add(node.id)
  }
  // Delete dependencies owned by a removed shot, including legacy groups.
  for (let changed = true; changed;) {
    changed = false
    for (const node of nodes) if (node.parentId && removed.has(node.parentId) && !removed.has(node.id)) {
      removed.add(node.id); changed = true
    }
  }
  let result = nodes.filter(node => !removed.has(node.id))
  edges = edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target))
  for (const node of result) {
    if ('mediaSlots' in node.data && node.data.mediaSlots) for (const [slot, items] of Object.entries(node.data.mediaSlots)) {
      node.data.mediaSlots[slot as keyof NodeMediaSlots] = items?.filter(item => item.source.type !== 'node_output' || !removed.has(item.source.nodeId))
    }
  }
  const section = result.find(node => node.data.nodeType === 'node_group'
    && node.data.config.section?.kind === 'episode_shots' && node.data.config.section.episodeId === after.episodeId)
  let sectionId = section?.id
  const ensureSection = () => {
    if (!sectionId && after.episodeId) {
      sectionId = `shot_section_${after.episodeId}`
      result.push({ id: sectionId, type: 'node_group', position: { x: 0, y: 0 }, width: 1600, height: 800,
        data: { nodeType: 'node_group', title: '分镜视频', config: { section: { kind: 'episode_shots', episodeId: after.episodeId } } } })
    }
    return sectionId
  }
  const parentFrame = (parentId?: string) => parentId ? { parentId, extent: 'parent' as const } : {}
  const plannedIds = new Set(sync?.items.flatMap(item => item.identity?.kind === 'shot' ? [item.identity.shotId] : []) ?? [])
  // Once a document has video nodes, inserted blocks receive a bound draft node.
  // A document without nodes stays a table until video planning is requested.
  const boundVideos = [...bound.values()].flatMap(binding => {
    const node = result.find(entry => entry.id === binding.video)
    return node?.data.nodeType === 'video_generation' ? [node] : []
  })
  for (const shot of next.value) {
    const shotId = shot.shotId!
    const binding = bound.get(shotId)
    const old = previousShots.get(shotId)
    const changed = old && (old.body !== shot.body || JSON.stringify(old.duration) !== JSON.stringify(shot.duration))
    for (const node of result.filter(node => node.id === binding?.video || node.id === binding?.group)) {
      node.data.title = `${String(shot.index).padStart(2, '0')}${shot.title ? ` · ${shot.title}` : ''}`
      // A table-driven draft follows the text. A compiled prompt is the compiler's reading of the shot:
      // replacing it with the raw text would leave unrendered refs in the node and read as a hand edit.
      // The changed text already makes the compiled node out of date (its compile inputs record the shot).
      if (changed && !plannedIds.has(shotId) && node.data.nodeType === 'video_generation' && node.data.config.task
        && !node.data.config.planItemRef?.compileInputs) {
        node.data.config = { ...node.data.config, task: { ...node.data.config.task, prompt: shot.body,
          params: { ...node.data.config.task.params, ...(shot.duration?.kind === 'seconds' ? { durationSeconds: shot.duration.seconds } : {}) } } }
      }
    }
    if (!old && !binding && !plannedIds.has(shotId) && boundVideos.length) {
      const template = boundVideos.find(node => node.data.nodeType === 'video_generation' && node.data.config.task)
      const task = template?.data.nodeType === 'video_generation' ? template.data.config.task : undefined
      const id = newShotVideoNodeId(refFor(shotId))
      result.push({ id, type: 'video_generation', ...parentFrame(ensureSection()),
        position: { x: 32 + ((shot.index - 1) % 4) * 360, y: 64 + Math.floor((shot.index - 1) / 4) * 300 },
        width: 320, height: 240, data: { nodeType: 'video_generation', title: `${String(shot.index).padStart(2, '0')}${shot.title ? ` · ${shot.title}` : ''}`,
          config: { origin: shotOrigin(refFor(shotId)), ...(task ? { task: { ...task, prompt: shot.body,
            params: { ...task.params, ...(shot.duration?.kind === 'seconds' ? { durationSeconds: shot.duration.seconds } : {}) } } } : {}) }, mediaSlots: {} } })
      shotBindings = bindShot(shotBindings, refFor(shotId), { video: id })
    }
  }
  const planNodeIds = new Map<string, string>()
  for (const item of sync?.items ?? []) {
    if (item.identity?.kind !== 'shot') continue
    const shotId = item.identity.shotId
    for (const [index, node] of item.nodes.entries()) {
      if (planNodeIds.has(node.key)) conflict('The video plan has duplicate node keys; no changes were saved.')
      planNodeIds.set(node.key, node.nodeType === 'video_generation'
        ? videoFor(shotId)?.id ?? newShotVideoNodeId(refFor(shotId))
        : `shot_aux_${after.id}_${shotId}_${index}_${sync!.planId}`)
    }
  }
  // Only replace compiler-owned auxiliaries that were read before generation.
  // User-owned nodes and retained output resources are never discarded here.
  const updatedIds = new Set([...planNodeIds.values(), ...(sync?.expectedAuxiliaryBindings ?? []).map(binding => binding.nodeId)])
  const obsolete = new Set((sync?.expectedAuxiliaryBindings ?? []).flatMap(binding => {
    const node = result.find(entry => entry.id === binding.nodeId)
    const shared = result.some(entry => !updatedIds.has(entry.id) && 'mediaSlots' in entry.data
      && Object.values(entry.data.mediaSlots ?? {}).some(items => items?.some(item => item.source.type === 'node_output' && item.source.nodeId === binding.nodeId)))
    return node?.data.nodeType === 'image_generation' && node.data.config.planItemRef && !shared && ![...planNodeIds.values()].includes(node.id) ? [node.id] : []
  }))
  result = result.filter(node => !obsolete.has(node.id))
  edges = edges.filter(edge => !obsolete.has(edge.source) && !obsolete.has(edge.target))
  for (const node of result) if ('mediaSlots' in node.data && node.data.mediaSlots) {
    for (const [slot, items] of Object.entries(node.data.mediaSlots)) {
      node.data.mediaSlots[slot as keyof NodeMediaSlots] = items?.filter(item => item.source.type !== 'node_output' || !obsolete.has(item.source.nodeId))
    }
  }
  for (const item of sync?.items ?? []) {
    if (item.identity?.kind !== 'shot') continue
    const shotId = item.identity.shotId
    const shot = shots.get(shotId)!
    const existing = videoFor(shotId)
    const key = planItemIdentityKey(item.identity)
    const ids = planNodeIds
    const title = `${String(shot.index).padStart(2, '0')}${shot.title ? ` · ${shot.title}` : ''}`
    const boundGroupId = bound.get(shotId)?.group
    // Reuse the video's own shot group; an ordinary flow the user put it in is never adopted as the shot's group.
    const existingParent = existing?.parentId ? result.find(node => node.id === existing.parentId) : undefined
    const existingGroupId = existingParent && isShotFlowGroup(existingParent) ? existingParent.id : undefined
    const groupId = item.nodes.length > 1
      ? existingGroupId ?? (boundGroupId && result.some(node => node.id === boundGroupId) ? boundGroupId : newShotGroupNodeId(refFor(shotId)))
      : undefined
    if (groupId && !result.some(node => node.id === groupId)) result.push({ id: groupId, type: 'flow_group',
      ...parentFrame(ensureSection()), position: existing?.position ?? { x: 32, y: 64 + (shot.index - 1) * 340 }, width: 720, height: 300,
      data: { nodeType: 'flow_group', title, config: { origin: shotOrigin(refFor(shotId)) } } })
    for (const [index, planned] of item.nodes.entries()) {
      const id = ids.get(planned.key)!
      const current = result.find(node => node.id === id)
      if (planned.nodeType === 'text') continue
      const mediaSlots: NodeMediaSlots = {}
      // A continuation reads another shot's video, which may land in this same sync or a later one: linked below once it has one.
      let pendingContinuation: { shotId: string; slot: NodeMediaSlotItem['slot']; order: number; required: boolean } | undefined
      for (const slot of planned.mediaSlots) {
        if (slot.source.type === 'placeholder') continue
        if (slot.source.type === 'shot_output') { pendingContinuation = { shotId: slot.source.shotId, slot: slot.slot, order: slot.order, required: slot.required }; continue }
        const sourceId = slot.source.type === 'plan_node_output' ? ids.get(slot.source.nodeKey) : slot.source.type === 'canvas_node_output' ? slot.source.nodeId : undefined
        if (slot.source.type === 'canvas_node_output' && !result.some(node => node.id === sourceId)) conflict('The existing reference node is missing.')
        if (slot.source.type === 'plan_node_output' && !sourceId) conflict('The video plan has a missing media dependency.')
        const slotId = `shot_slot_${id}_${slot.slot}_${slot.order}`
        const source = slot.source.type === 'media_object' ? slot.source : { type: 'node_output' as const, nodeId: sourceId!, resolve: 'run_output' as const, selector: defaultSelectorForMediaSlot(slot.slot) }
        mediaSlots[slot.slot] = [...mediaSlots[slot.slot] ?? [], { id: slotId, slot: slot.slot, order: slot.order, required: slot.required, source }]
      }
      const node: WorkflowCanvasNode = { id, type: planned.nodeType,
        ...parentFrame(groupId ?? current?.parentId ?? ensureSection()),
        position: current && (!groupId || current.parentId === groupId) ? current.position : { x: 32 + (groupId ? index : (shot.index - 1) % 4) * 360, y: groupId ? 48 : 64 + Math.floor((shot.index - 1) / 4) * 300 },
        width: current?.width ?? 320, height: current?.height ?? 240,
        data: { nodeType: planned.nodeType, title: planned.nodeType === 'video_generation' ? title : planned.title,
          config: { task: { ...planned.taskDraft, prompt: planned.prompt }, planItemRef: { identityKey: key, planId: sync!.planId, documentVersion: after.version, ...(planned.nodeType === 'video_generation' && item.compileInputs ? { compileInputs: { ...item.compileInputs, prompt: promptDigest(planned.prompt) } } : {}),
            ...(pendingContinuation ? { pendingContinuation } : {}) },
            ...(planned.nodeType === 'video_generation' ? { origin: shotOrigin(refFor(shotId)) } : planned.assetBinding ? { assetBinding: planned.assetBinding } : {}) },
          ...((current?.data.nodeType === 'video_generation' || current?.data.nodeType === 'image_generation') && current.data.mediaView ? { mediaView: current.data.mediaView } : {}), mediaSlots } }
      result = result.filter(entry => entry.id !== id)
      result.push(node)
      edges = edges.filter(edge => edge.target !== id)
      for (const slots of Object.values(mediaSlots)) for (const slot of slots ?? []) if (slot.source.type === 'node_output') {
        edges.push({ id: `shot_edge_${slot.id}`, source: slot.source.nodeId, target: id, type: 'media', data: { connection: { kind: 'media_link', targetSlot: slot.slot, targetSlotItemId: slot.id } } })
      }
      if (planned.nodeType === 'video_generation') {
        const parentId = node.parentId
        const group = groupId ?? (parentId && parentId === boundGroupId ? boundGroupId : undefined)
        shotBindings = bindShot(shotBindings, refFor(shotId), { video: id, ...(group ? { group } : {}) })
      }
    }
  }
  // A shot compiled as a continuation names the continued shot's last frame image 1 in its prompt. It reads
  // that frame from the continued shot's video node as soon as there is one: in the sync that compiled it,
  // or any later one (compiling the continued shot, editing the storyboard). Linked once; a link the person
  // removes afterwards stays removed (docs/design/agent-plaza/39).
  const linkedBindings = documentShotBindings(shotBindings, after.id)
  for (const binding of linkedBindings.values()) {
    const node = result.find(entry => entry.id === binding.video)
    if (node?.data.nodeType !== 'video_generation') continue
    const pending = node.data.config.planItemRef?.pendingContinuation
    const sourceId = pending ? linkedBindings.get(pending.shotId)?.video : undefined
    if (!pending || !sourceId || sourceId === node.id || !result.some(entry => entry.id === sourceId)) continue
    const slotId = `shot_slot_${node.id}_${pending.slot}_${pending.order}`
    // The video as it stands when this shot renders (the version chosen on the canvas, else the latest), its last frame.
    const slotItem = { id: slotId, slot: pending.slot, order: pending.order, required: pending.required,
      source: { type: 'node_output' as const, nodeId: sourceId, resolve: 'current_media' as const, selector: { resourceKind: 'image' as const, role: 'last_frame' as const, index: 0 } } }
    const slots: NodeMediaSlots = { ...node.data.mediaSlots }
    slots[pending.slot] = [...(slots[pending.slot] ?? []).filter(item => item.id !== slotId), slotItem].sort((left, right) => left.order - right.order)
    node.data.mediaSlots = slots
    const { pendingContinuation: _linked, ...planItemRef } = node.data.config.planItemRef!
    node.data.config = { ...node.data.config, planItemRef }
    edges = edges.filter(edge => edge.id !== `shot_edge_${slotId}`)
    edges.push({ id: `shot_edge_${slotId}`, source: sourceId, target: node.id, type: 'media', data: { connection: { kind: 'media_link', targetSlot: pending.slot, targetSlotItemId: slotId } } })
  }
  if (revision) {
    const target = result.find(node => node.id === revision.nodeId)!
    if (target.data.nodeType === 'video_generation' && target.data.config.task) {
      target.data.config = { ...target.data.config, task: { ...target.data.config.task, prompt: revision.prompt } }
    }
  }
  // A shot video or shot group never stays in the asset section (running that section renders its contents).
  result = repairShotParents(result).nodes
  // Parent dimensions must contain their children, including newly inserted shots.
  const depth = (node: WorkflowCanvasNode) => {
    const seen = new Set<string>()
    let current: WorkflowCanvasNode | undefined = node
    while (current?.parentId && !seen.has(current.parentId)) { seen.add(current.parentId); current = result.find(entry => entry.id === current!.parentId) }
    return seen.size
  }
  for (const parent of [...result].sort((a, b) => depth(b) - depth(a))) if (parent.data.nodeType === 'node_group' || parent.data.nodeType === 'flow_group') {
    for (const child of result.filter(node => node.parentId === parent.id)) {
      parent.width = Math.max(parent.width ?? 0, child.position.x + (child.width ?? 320) + 32)
      parent.height = Math.max(parent.height ?? 0, child.position.y + (child.height ?? 240) + 32)
    }
  }
  return { nodes: result, edges, shotBindings, skippedShotIds }
}
