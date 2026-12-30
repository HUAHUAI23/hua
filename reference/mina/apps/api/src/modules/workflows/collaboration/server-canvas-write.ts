import { and, asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { repairSectionParents } from '@mina/contracts/modules/canvas/plan-projection'
import type { ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'

import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { workflows, workflowYjsSnapshots, workflowYjsUpdates } from '../../../db/schema'
import { HttpError } from '../../../lib/http/http-error'
import { validateCanvas } from '../validation'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, writeWorkflowNode } from './workflow-yjs-document'

export interface ServerCanvasSnapshot { nodes: WorkflowCanvasNode[]; edges: WorkflowCanvasEdge[]; shotBindings: ShotBindings }

/**
 * A server-side addition to a collaborative canvas. The persisted snapshot row is locked — the
 * same lock client appends take — the change is computed against the latest persisted canvas,
 * validated, and appended as one Yjs update. The caller then resyncs the workflow's room
 * (`snapshotForWorkflow`) so every replica's sockets receive it.
 *
 * `change` may only add nodes and edges or replace ones it returns; it never removes anything,
 * so nothing a person placed can disappear through this path.
 */
export const applyServerCanvasChange = async <T>(
  db: MinaDbClient | MinaDbTransaction,
  input: { accountId: string; workflowId: string },
  change: (snapshot: ServerCanvasSnapshot) => { nodes: WorkflowCanvasNode[]; edges: WorkflowCanvasEdge[]; value: T },
): Promise<T> => db.transaction(async tx => {
  const [workflow] = await tx.select({ id: workflows.id }).from(workflows).where(and(eq(workflows.id, input.workflowId), eq(workflows.accountId, input.accountId)))
  if (!workflow) throw new HttpError(404, 'WORKFLOW_NOT_FOUND', { fallbackMessage: 'The canvas is unavailable.', messageKey: 'api_error_workflow_not_found' })
  const [snapshot] = await tx.select().from(workflowYjsSnapshots).where(eq(workflowYjsSnapshots.workflowId, input.workflowId)).for('update')
  if (!snapshot) throw new HttpError(409, 'WORKFLOW_VERSION_CONFLICT', { fallbackMessage: 'The canvas has not been initialized.' })
  const updates = await tx.select().from(workflowYjsUpdates).where(eq(workflowYjsUpdates.workflowId, input.workflowId)).orderBy(asc(workflowYjsUpdates.createdAt))
  const y = createWorkflowYDoc()
  try {
    Y.applyUpdate(y.ydoc, snapshot.snapshotBin)
    for (const update of updates) Y.applyUpdate(y.ydoc, update.updateBin)
    const current = exportWorkflowSnapshotFromYDoc(y)
    const next = change({ nodes: structuredClone(current.nodes), edges: structuredClone(current.edges), shotBindings: { ...current.shotBindings } })
    // Parents come before their children: the order React Flow needs.
    const repaired = repairSectionParents(next.nodes)
    const ordered = [...repaired.nodes.filter(node => !node.parentId), ...repaired.nodes.filter(node => node.parentId)]
    validateCanvas(ordered, next.edges)
    const vector = Y.encodeStateVector(y.ydoc)
    const prior = new Map(current.nodes.map(node => [node.id, node]))
    const priorEdges = new Map(current.edges.map(edge => [edge.id, edge]))
    let changed = false
    y.ydoc.transact(() => {
      for (const node of ordered) {
        if (JSON.stringify(prior.get(node.id)) === JSON.stringify(node)) continue
        writeWorkflowNode(y.nodes, node)
        // Frames are a separate shared map and take precedence over node data.
        y.nodeFrames.set(node.id, { position: node.position, ...(node.parentId ? { parentId: node.parentId, extent: 'parent' } : {}), width: node.width, height: node.height })
        if (!prior.has(node.id)) y.nodeOrder.push([node.id])
        changed = true
      }
      for (const edge of next.edges) {
        if (JSON.stringify(priorEdges.get(edge.id)) === JSON.stringify(edge)) continue
        y.edges.set(edge.id, edge)
        changed = true
      }
    }, 'mina-server')
    if (changed) await tx.insert(workflowYjsUpdates).values({ id: `yjs_update_${crypto.randomUUID()}`, workflowId: input.workflowId, updateBin: Buffer.from(Y.encodeStateAsUpdate(y.ydoc, vector)) })
    return next.value
  } finally { y.ydoc.destroy() }
})
