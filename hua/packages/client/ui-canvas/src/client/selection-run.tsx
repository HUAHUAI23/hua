/** Batch submission from the canvas dock. A selected flow group owns the runs of its members. */
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { collectGroupMemberIds, collectGroupRunIds } from '@hua/canvas'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasFlowActions, CanvasGroupRunTarget } from '../types.ts'
import { localizeGenerationError } from './generation-composer.tsx'
import type { CanvasNodeRuntimeState, CanvasTranslate } from './node-registry.ts'
import { RunEstimate, useRunPrice, type RunPricing } from './run-price.tsx'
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
 * Keep selected generators and intermediates on paths between them, excluding unrelated branches.
 * A selected group is one Host plan that owns every generator inside it.
 */
export function selectionRunTargets(
  nodes: readonly CanvasNode[], selected: ReadonlySet<NodeId>, edges: readonly CanvasEdge[] = [],
): Target[] {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const targets = new Map<NodeId, Target>()
  const grouped = new Map<NodeId, NodeId[]>()
  const covered = new Set<NodeId>()
  for (const node of nodes) {
    if (!selected.has(node.id) || node.data.nodeType !== 'node_group') continue
    if (node.frame.parentId && selected.has(node.frame.parentId)) continue
    for (const id of collectGroupMemberIds(nodes, node.id)) covered.add(id)
    if (collectGroupRunIds(nodes, node.id).length) targets.set(node.id, { groupId: node.id })
  }
  for (const node of nodes) {
    if (covered.has(node.id)) continue
    if (node.data.nodeType === 'flow_group' && selected.has(node.id)) {
      targets.set(node.id, { groupId: node.id })
      continue
    }
    if (!('mediaView' in node.data)) continue
    const parent = node.frame.parentId && byId.get(node.frame.parentId)
    const outer = parent?.frame.parentId
    if (!selected.has(node.id) && !(parent && selected.has(parent.id)) && !(outer && selected.has(outer))) continue
    if (parent?.data.nodeType !== 'flow_group') {
      targets.set(node.id, { nodeId: node.id })
    } else if (!selected.has(parent.id)) {
      const members = grouped.get(parent.id) ?? []
      if (!members.length) targets.set(parent.id, { nodeId: node.id })
      members.push(node.id)
      grouped.set(parent.id, members)
    }
  }

  const incoming = new Map<NodeId, NodeId[]>()
  const outgoing = new Map<NodeId, NodeId[]>()
  for (const { source, target, kind } of edges) {
    if (kind === 'reference') continue
    const from = byId.get(source)
    const to = byId.get(target)
    if (!from || !to || !('mediaView' in from.data) || !('mediaView' in to.data)) continue
    if (!from.frame.parentId || from.frame.parentId !== to.frame.parentId || !grouped.has(from.frame.parentId)) continue
    const inputs = incoming.get(target) ?? []
    inputs.push(source)
    incoming.set(target, inputs)
    const outputs = outgoing.get(source) ?? []
    outputs.push(target)
    outgoing.set(source, outputs)
  }
  for (const [groupId, ids] of grouped) {
    if (ids.length === 1) continue
    const upstream = reachable(ids, incoming)
    const memberIds = [...reachable(ids, outgoing)].filter(id => upstream.has(id))
    targets.set(groupId, { groupId, memberIds })
  }
  return [...targets.values()]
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
  const { watched, groups } = useMemo(() => {
    const groups = new Map<NodeId, NodeId>()
    const watched = targets.flatMap(target => {
      if ('nodeId' in target) return [target.nodeId]
      const { groupId, memberIds } = target
      const members = memberIds ?? (nodes.find(node => node.id === groupId)?.data.nodeType === 'node_group'
        ? collectGroupRunIds(nodes, groupId)
        : nodes.filter(node => node.frame.parentId === groupId && 'mediaView' in node.data).map(node => node.id))
      for (const id of members) groups.set(id, groupId)
      return [groupId, ...members]
    })
    return { watched, groups }
  }, [nodes, targets])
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
    <RunEstimate price={price} t={t} />
    <button type="button" title={t('runSelected')} aria-label={t('runSelected')}
      disabled={disabled || !price.ready() || submitting || running || !targets.length || (!flows.runGroup && targets.some(target => 'groupId' in target))}
      onClick={() => { void run() }}>
      <IconPlayOutlineRegular size={17} />
    </button>
    {error && <span className={css.inspectorAlert} role="alert">{error}</span>}
  </>
}
