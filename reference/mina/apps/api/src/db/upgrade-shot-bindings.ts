import type { Sql } from 'postgres'
import * as Y from 'yjs'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { ShotRefSchema, type ShotRef } from '@mina/contracts/modules/series/episode'
import { shotBindingKey, shotOrigin, type ShotBinding } from '@mina/contracts/modules/canvas/shot-bindings'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, type WorkflowYDocHandles } from '../modules/workflows/collaboration/workflow-yjs-document'

/** One legacy shot whose video cannot be picked automatically. */
export interface ShotBindingConflict {
  key: string
  shot: ShotRef
  candidates: Array<{ id: string; title: string; parentId?: string; hasMedia: boolean; hasTask: boolean }>
}

export interface ShotBindingMigrationResult {
  changed: boolean
  origins: number
  bindings: Array<{ key: string } & ShotBinding>
  conflicts: ShotBindingConflict[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !(value instanceof Y.AbstractType)

const field = (value: unknown, key: string): unknown =>
  value instanceof Y.Map ? value.get(key) : isRecord(value) ? value[key] : undefined

const legacyShotRef = (config: unknown): ShotRef | undefined => {
  const parsed = ShotRefSchema.safeParse(field(config, 'shotRef'))
  return parsed.success ? { documentId: parsed.data.documentId, shotId: parsed.data.shotId } : undefined
}

/** Adds `origin` beside the legacy `shotRef`, whatever shape (shared map or plain record) the node was stored in. */
const stampOrigin = (y: WorkflowYDocHandles, id: string, ref: ShotRef): boolean => {
  const node = y.nodes.get(id)
  const data = field(node, 'data')
  const config = field(data, 'config')
  if (isRecord(field(config, 'origin'))) return false
  const origin = shotOrigin(ref)
  if (config instanceof Y.Map) config.set('origin', origin)
  else if (data instanceof Y.Map) data.set('config', { ...(config as Record<string, unknown>), origin })
  else if (node instanceof Y.Map) node.set('data', { ...(data as Record<string, unknown>), config: { ...(config as Record<string, unknown>), origin } })
  else y.nodes.set(id, { ...(node as Record<string, unknown>), data: { ...(data as Record<string, unknown>), config: { ...(config as Record<string, unknown>), origin } } })
  return true
}

const hasMedia = (node: WorkflowCanvasNode): boolean => {
  const slots = 'mediaSlots' in node.data ? node.data.mediaSlots : undefined
  return Boolean(slots && Object.values(slots).some(slot => Boolean(slot)))
}

/**
 * Moves legacy per-node `shotRef` into the canvas `shotBindings` map and stamps `origin`.
 * Additive: `shotRef` stays, so a still-running old build keeps reading it, and a rerun after
 * deploy picks up nodes the old build created meanwhile. A shot already present in `shotBindings`
 * (even dangling) was decided by the new model and is never overwritten. A shot with several
 * legacy videos is bound only through `choices` (binding key → node id); otherwise it is reported.
 */
export const migrateLegacyShotRefs = (y: WorkflowYDocHandles, choices: Readonly<Record<string, string>> = {}): ShotBindingMigrationResult => {
  const { nodes } = exportWorkflowSnapshotFromYDoc(y)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const refs = new Map<string, ShotRef>()
  for (const node of nodes) {
    if (node.data.nodeType !== 'video_generation' && node.data.nodeType !== 'flow_group') continue
    const ref = legacyShotRef(field(field(y.nodes.get(node.id), 'data'), 'config'))
    if (ref) refs.set(node.id, ref)
  }
  const videos = new Map<string, string[]>()
  for (const node of nodes) {
    const ref = refs.get(node.id)
    if (!ref || node.data.nodeType !== 'video_generation') continue
    const key = shotBindingKey(ref)
    videos.set(key, [...(videos.get(key) ?? []), node.id])
  }
  const result: ShotBindingMigrationResult = { changed: false, origins: 0, bindings: [], conflicts: [] }
  y.ydoc.transact(() => {
    for (const [id, ref] of refs) if (stampOrigin(y, id, ref)) result.origins += 1
    for (const [key, ids] of videos) {
      if (y.shotBindings.has(key)) continue
      const chosen = ids.length === 1 ? ids[0] : ids.find(id => id === choices[key])
      if (!chosen) {
        result.conflicts.push({
          key, shot: refs.get(ids[0]!)!,
          candidates: ids.map(id => {
            const node = byId.get(id)!
            return { id, title: node.data.title, ...(node.parentId ? { parentId: node.parentId } : {}), hasMedia: hasMedia(node), hasTask: Boolean(field(node.data.config, 'task')) }
          }),
        })
        continue
      }
      const parent = byId.get(byId.get(chosen)?.parentId ?? '')
      const parentRef = parent ? refs.get(parent.id) : undefined
      const group = parent?.data.nodeType === 'flow_group' && parentRef && shotBindingKey(parentRef) === key ? parent.id : undefined
      const binding: ShotBinding = { video: chosen, ...(group ? { group } : {}) }
      y.shotBindings.set(key, binding)
      result.bindings.push({ key, ...binding })
    }
  }, 'mina-shot-bindings-upgrade')
  result.changed = result.origins > 0 || result.bindings.length > 0
  return result
}

export interface ShotBindingsUpgradeReport {
  workflowId: string
  origins: number
  bindings: Array<{ key: string } & ShotBinding>
  conflicts: ShotBindingConflict[]
}

/**
 * Applies {@link migrateLegacyShotRefs} to every canvas whose persisted bytes mention `shotRef`.
 * Each canvas runs under the snapshot row lock all canvas writers take, and lands as one appended
 * Yjs update, so open rooms merge it like any other persisted update. Repeatable.
 */
export async function upgradeShotBindings(
  client: Sql,
  options: { dryRun?: boolean; choices?: Readonly<Record<string, Readonly<Record<string, string>>>> } = {},
): Promise<ShotBindingsUpgradeReport[]> {
  const marker = Buffer.from('shotRef')
  const rows = await client<{ workflow_id: string }[]>`
    SELECT workflow_id FROM workflow_yjs_snapshots WHERE position(${marker}::bytea in snapshot_bin) > 0
    UNION SELECT workflow_id FROM workflow_yjs_updates WHERE position(${marker}::bytea in update_bin) > 0
    ORDER BY workflow_id`
  const reports: ShotBindingsUpgradeReport[] = []
  for (const { workflow_id: workflowId } of rows) {
    const report = await client.begin(async tx => {
      await tx`SET LOCAL lock_timeout = '5s'`
      const [snapshot] = await tx<{ snapshot_bin: Buffer }[]>`
        SELECT snapshot_bin FROM workflow_yjs_snapshots WHERE workflow_id = ${workflowId} ${options.dryRun ? tx`` : tx`FOR UPDATE`}`
      if (!snapshot) return undefined
      const updates = await tx<{ update_bin: Buffer }[]>`
        SELECT update_bin FROM workflow_yjs_updates WHERE workflow_id = ${workflowId} ORDER BY created_at ASC`
      const y = createWorkflowYDoc()
      try {
        Y.applyUpdate(y.ydoc, snapshot.snapshot_bin)
        for (const update of updates) Y.applyUpdate(y.ydoc, update.update_bin)
        const vector = Y.encodeStateVector(y.ydoc)
        const result = migrateLegacyShotRefs(y, options.choices?.[workflowId])
        if (result.changed && !options.dryRun) {
          const update = Buffer.from(Y.encodeStateAsUpdate(y.ydoc, vector))
          await tx`INSERT INTO workflow_yjs_updates (id, workflow_id, update_bin) VALUES (${`yjs_update_${crypto.randomUUID()}`}, ${workflowId}, ${update})`
        }
        return { workflowId, origins: result.origins, bindings: result.bindings, conflicts: result.conflicts }
      } finally { y.ydoc.destroy() }
    })
    if (report && (report.origins || report.bindings.length || report.conflicts.length)) reports.push(report)
  }
  return reports
}
