/** Batch submission from the canvas dock. A selected group owns the runs of its members. */
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { collectGroupRunIds } from '@hua/canvas'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasFlowActions, CanvasGroupRunTarget } from '../types.ts'
import { localizeGenerationError } from './generation-composer.tsx'
import type { CanvasNodeRuntimeState, CanvasTranslate } from './node-registry.ts'
import { missingInputNames, RunEstimate, useRunPrice, type RunPricing } from './run-price.tsx'
import { isBusyRuntimeState } from './node-runtime.ts'
import css from './surface.module.css'

type Target = CanvasGroupRunTarget | { nodeId: NodeId }

function reachable(ids: readonly NodeId[], adjacency: ReadonlyMap<NodeId, NodeId[]>) {
  const result = new Set(ids)
  for (const id of result) {
    for (const next of adjacency.get(id) ?? []) result.add(next)
  }
  return result
}

/**
 * Selected members of one outermost group share a Host plan, together with the generators on paths between them.
 * A lone selected node or group runs by itself, and a selected group owns every generator inside it.
 */
export function selectionRunTargets(
  nodes: readonly CanvasNode[], selected: ReadonlySet<NodeId>, edges: readonly CanvasEdge[] = [],
): Target[] {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const batches = new Map<NodeId, { target: Target; ids: readonly NodeId[]; enclosing: readonly NodeId[] }[]>()
  for (const node of nodes) {
    if (!selected.has(node.id)) continue
    // Innermost group first.
    const enclosing: NodeId[] = []
    for (let id = node.frame.parentId; id; id = byId.get(id)?.frame.parentId) enclosing.push(id)
    if (enclosing.some(id => selected.has(id))) continue
    const group = node.data.nodeType === 'node_group'
    const ids = group ? collectGroupRunIds(nodes, node.id) : 'mediaView' in node.data ? [node.id] : []
    if (!ids.length) continue
    const root = enclosing.at(-1) ?? node.id
    const batch = batches.get(root) ?? []
    batch.push({ target: group ? { groupId: node.id } : { nodeId: node.id }, ids, enclosing })
    batches.set(root, batch)
  }

  return [...batches.values()].flatMap(batch => {
    const [first, ...others] = batch
    if (!first) return []
    const groupId = first.enclosing.find(id => others.every(item => item.enclosing.includes(id)))
    if (!others.length || !groupId) return batch.map(item => item.target)
    const generators = new Set(collectGroupRunIds(nodes, groupId))
    const incoming = new Map<NodeId, NodeId[]>()
    const outgoing = new Map<NodeId, NodeId[]>()
    for (const { source, target, kind } of edges) {
      if (kind === 'reference' || !generators.has(source) || !generators.has(target)) continue
      incoming.set(target, [...incoming.get(target) ?? [], source])
      outgoing.set(source, [...outgoing.get(source) ?? [], target])
    }
    const ids = batch.flatMap(item => item.ids)
    const upstream = reachable(ids, incoming)
    return [{ groupId, memberIds: [...reachable(ids, outgoing)].filter(id => upstream.has(id)) }]
  })
}

/** Use the same runtime subscriptions and submission checks as the selected node. */
export function SelectionRun({ t, nodes, edges, selected, flows, disabled, subscribe, runtime, ...pricing }: RunPricing & {
  t: CanvasTranslate
  nodes: readonly CanvasNode[]
  edges: readonly CanvasEdge[]
  selected: readonly NodeId[]
  flows: CanvasFlowActions
  disabled: boolean
  subscribe: (id: NodeId, listener: () => void) => () => void
  runtime: (id: NodeId) => CanvasNodeRuntimeState | undefined
}) {
  const targets = useMemo(() => selectionRunTargets(nodes, new Set(selected), edges), [nodes, selected, edges])
  const { watched, groups, missingNames } = useMemo(() => {
    const groups = new Map<NodeId, NodeId>()
    const missing = new Set<string>()
    const watched = targets.flatMap(target => {
      if ('nodeId' in target) return [target.nodeId]
      const { groupId, memberIds } = target
      const members = memberIds ?? collectGroupRunIds(nodes, groupId)
      for (const id of members) groups.set(id, groupId)
      const names = missingInputNames(nodes, edges, members, t)
      if (names) missing.add(names)
      return [groupId, ...members]
    })
    return { watched, groups, missingNames: [...missing].join(' · ') }
  }, [edges, nodes, t, targets])
  const missing = missingNames && t('selectionMissingInputs', { names: missingNames })
  const members = useMemo(() => {
    const ids = new Set(watched)
    return nodes.filter(node => ids.has(node.id) && 'mediaView' in node.data)
  }, [nodes, watched])
  const price = useRunPrice(pricing, members, t, edges, groups)
  const [error, setError] = useState<string>()
  const [submitting, setSubmitting] = useState(false)
  const watch = useCallback((listener: () => void) => {
    const dispose = watched.map(id => subscribe(id, listener))
    return () => { for (const stop of dispose) stop() }
  }, [subscribe, watched])
  const busy = () => watched.some(id => isBusyRuntimeState(runtime(id)))
  const running = useSyncExternalStore(watch, busy, busy)
  async function run() {
    setError(undefined)
    setSubmitting(true)
    try {
      for (const target of targets) {
        if (!price.ready()) return
        if ('groupId' in target) await flows.runGroup?.(target)
        else await flows.run(target)
      }
    } catch (cause) {
      setError(localizeGenerationError(cause, t, false))
    } finally {
      setSubmitting(false)
    }
  }
  return <>
    <RunEstimate price={price} missing={missing} t={t} />
    <button type="button" title={t('runSelected')} aria-label={t('runSelected')}
      disabled={disabled || Boolean(missing) || !price.ready() || submitting || running || !targets.length || (!flows.runGroup && targets.some(target => 'groupId' in target))}
      onClick={() => { void run() }}>
      <IconPlayOutlineRegular size={17} />
    </button>
    {error && <span className={css.inspectorAlert} role="alert">{error}</span>}
  </>
}
