import { and, asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import type { StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import type { StoryboardPromptRevision } from '@mina/contracts/modules/canvas/node-form-revise'
import type { MinaDbTransaction } from '../../db/client'
import { episodes, workflows, workflowYjsSnapshots, workflowYjsUpdates } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { shotRefFromBindingKey } from '@mina/contracts/modules/canvas/shot-bindings'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, writeShotBindings, writeWorkflowNode } from '../workflows/collaboration/workflow-yjs-document'
import { validateCanvas } from '../workflows/validation'
import { synchronizeStoryboardSnapshot } from './storyboard-canvas-sync'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'

export async function persistStoryboardCanvas(
  tx: MinaDbTransaction, before: StoryDocument, after: StoryDocument, sync?: StoryboardVideoSync, revision?: StoryboardPromptRevision,
): Promise<string[]> {
  if (before.docType !== 'storyboard') return []
  const episode = before.episodeId ? (await tx.select({ workflowId: episodes.workflowId }).from(episodes)
    .where(and(eq(episodes.id, before.episodeId), eq(episodes.accountId, before.accountId))).limit(1))[0] : undefined
  const workflowId = episode?.workflowId ?? (before.scope.type === 'workflow' ? before.scope.id : undefined)
  if (!workflowId) {
    if (sync || revision) throw new HttpError(409, 'STORYBOARD_VIDEO_CONFLICT', { fallbackMessage: 'The episode canvas is unavailable.' })
    return []
  }
  if (sync && sync.workflowId !== workflowId) throw new HttpError(409, 'STORYBOARD_VIDEO_CONFLICT', { fallbackMessage: 'The episode canvas changed.' })
  if (revision && revision.workflowId !== workflowId) throw new HttpError(409, 'STORYBOARD_VIDEO_CONFLICT', { fallbackMessage: 'The episode canvas changed.' })
  const [workflow] = await tx.select({ id: workflows.id }).from(workflows).where(and(eq(workflows.id, workflowId), eq(workflows.accountId, before.accountId)))
  if (!workflow) throw new HttpError(404, 'WORKFLOW_NOT_FOUND', { fallbackMessage: 'The episode canvas is unavailable.' })
  // Client appends take the same row lock. The persisted canvas read and the
  // document commit therefore have one serial order across API processes.
  const [snapshot] = await tx.select().from(workflowYjsSnapshots).where(eq(workflowYjsSnapshots.workflowId, workflowId)).for('update')
  if (!snapshot) {
    if (sync || revision) throw new HttpError(409, 'STORYBOARD_VIDEO_CONFLICT', { fallbackMessage: 'The episode canvas has not been initialized.' })
    return []
  }
  const updates = await tx.select().from(workflowYjsUpdates).where(eq(workflowYjsUpdates.workflowId, workflowId)).orderBy(asc(workflowYjsUpdates.createdAt))
  const y = createWorkflowYDoc()
  let skippedShotIds: string[] = []
  try {
    Y.applyUpdate(y.ydoc, snapshot.snapshotBin)
    for (const update of updates) Y.applyUpdate(y.ydoc, update.updateBin)
    const current = exportWorkflowSnapshotFromYDoc(y)
    const next = synchronizeStoryboardSnapshot(current, before, after, sync, revision)
    skippedShotIds = next.skippedShotIds ?? []
    validateCanvas(next.nodes, next.edges)
    const vector = Y.encodeStateVector(y.ydoc)
    let changed = false
    y.ydoc.transact(() => {
      const parsed = parseStoryboardProtocol(after.content)
      if (parsed.ok || !after.content.trim()) {
        const ledger = { version: after.version, shotIds: parsed.value.flatMap(shot => shot.shotId ? [shot.shotId] : []) }
        const key = `storyboard:${after.id}`
        if (JSON.stringify(y.meta.get(key)) !== JSON.stringify(ledger)) { y.meta.set(key, ledger); changed = true }
      }
      const kept = new Set(next.nodes.map(node => node.id))
      for (const node of current.nodes) if (!kept.has(node.id)) { y.nodes.delete(node.id); y.nodeFrames.delete(node.id); changed = true }
      const prior = new Map(current.nodes.map(node => [node.id, node]))
      for (const node of next.nodes) if (JSON.stringify(prior.get(node.id)) !== JSON.stringify(node)) {
        writeWorkflowNode(y.nodes, node)
        // Frames are a separate shared map and take precedence over node data.
        y.nodeFrames.set(node.id, { position: node.position, ...(node.parentId ? { parentId: node.parentId, extent: 'parent' } : {}), width: node.width, height: node.height })
        if (!prior.has(node.id)) y.nodeOrder.push([node.id])
        changed = true
      }
      if (writeShotBindings(y, current.shotBindings, next.shotBindings)) changed = true
      // A binding to a deleted node is kept for undo, but not past its shot's deletion.
      if (parsed.ok || !after.content.trim()) {
        const shotIds = new Set(parsed.value.flatMap(shot => shot.shotId ? [shot.shotId] : []))
        for (const key of [...y.shotBindings.keys()]) {
          const ref = shotRefFromBindingKey(key)
          if (ref?.documentId === after.id && !shotIds.has(ref.shotId)) { y.shotBindings.delete(key); changed = true }
        }
      }
      const edgeIds = new Set(next.edges.map(edge => edge.id))
      for (const edge of current.edges) if (!edgeIds.has(edge.id)) { y.edges.delete(edge.id); changed = true }
      for (const edge of next.edges) if (JSON.stringify(current.edges.find(entry => entry.id === edge.id)) !== JSON.stringify(edge)) {
        y.edges.set(edge.id, edge); changed = true
      }
    })
    if (changed) await tx.insert(workflowYjsUpdates).values({ id: `yjs_update_${crypto.randomUUID()}`, workflowId, updateBin: Buffer.from(Y.encodeStateAsUpdate(y.ydoc, vector)) })
  } finally { y.ydoc.destroy() }
  return skippedShotIds
}
