/** Batch submission from the canvas dock. A selected flow group owns the runs of its members. */
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasFlowActions, CanvasGroupRunTarget } from '../types.ts'
import { localizeGenerationError } from './generation-composer.tsx'
import type { CanvasNodeRuntimeState, CanvasTranslate } from './node-registry.ts'
import { isBusyRuntimeState } from './node-runtime.ts'
import css from './surface.module.css'

/** Single-node or flow-group run target compiled from a canvas selection or managed section. */
export type SelectionRunTarget = CanvasGroupRunTarget | { readonly nodeId: NodeId }

function reachable(ids: readonly NodeId[], adjacency: ReadonlyMap<NodeId, NodeId[]>) {
  const result = new Set(ids)
  for (const id of result) {
    for (const next of adjacency.get(id) ?? []) result.add(next)
  }
  return result
}

function orderTargetsByDependencies(
  list: readonly SelectionRunTarget[],
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): SelectionRunTarget[] {
  if (list.length <= 1 || edges.length === 0) return [...list]
  const ownerByNode = new Map<NodeId, number>()
  list.forEach((target, index) => {
    if ('nodeId' in target) {
      ownerByNode.set(target.nodeId, index)
      return
    }
    const members = target.memberIds
      ?? nodes.filter(node => node.frame.parentId === target.groupId && 'mediaView' in node.data).map(node => node.id)
    for (const memberId of members) ownerByNode.set(memberId, index)
  })
  const dependents = new Map<number, Set<number>>()
  const inDegree = new Array<number>(list.length).fill(0)
  for (const edge of edges) {
    if (edge.kind === 'reference') continue
    const from = ownerByNode.get(edge.source)
    const to = ownerByNode.get(edge.target)
    if (from === undefined || to === undefined || from === to) continue
    let set = dependents.get(from)
    if (!set) {
      set = new Set<number>()
      dependents.set(from, set)
    }
    if (!set.has(to)) {
      set.add(to)
      inDegree[to] = (inDegree[to] ?? 0) + 1
    }
  }
  const ready: number[] = []
  for (let i = 0; i < list.length; i += 1) {
    if (inDegree[i] === 0) ready.push(i)
  }
  const ordered: SelectionRunTarget[] = []
  const placed = new Set<number>()
  while (ready.length > 0) {
    ready.sort((a, b) => a - b)
    const current = ready.shift()
    if (current === undefined || placed.has(current)) continue
    placed.add(current)
    const item = list[current]
    if (item) ordered.push(item)
    for (const dep of dependents.get(current) ?? []) {
      const nextDegree = (inDegree[dep] ?? 0) - 1
      inDegree[dep] = nextDegree
      if (nextDegree === 0) ready.push(dep)
    }
  }
  for (let i = 0; i < list.length; i += 1) {
    if (!placed.has(i)) {
      const item = list[i]
      if (item) ordered.push(item)
    }
  }
  return ordered
}

/** Keep selected generators and intermediates on paths between them, excluding unrelated branches. */
export function selectionRunTargets(
  nodes: readonly CanvasNode[], selected: ReadonlySet<NodeId>, edges: readonly CanvasEdge[] = [],
): SelectionRunTarget[] {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const targets = new Map<NodeId, SelectionRunTarget>()
  const grouped = new Map<NodeId, NodeId[]>()
  for (const node of nodes) {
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
  return orderTargetsByDependencies([...targets.values()], nodes, edges)
}

/** Use the same runtime subscriptions and submission checks as the selected node. */
export function SelectionRun({ t, nodes, edges, selected, flows, disabled, subscribe, runtime }: {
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
  const watched = useMemo(() => targets.flatMap(target => 'nodeId' in target
    ? [target.nodeId]
    : [target.groupId, ...(target.memberIds ?? [])]), [targets])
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
    <button type="button" title={t('runSelected')} aria-label={t('runSelected')}
      disabled={disabled || submitting || running || !targets.length || (!flows.runGroup && targets.some(target => 'groupId' in target))}
      onClick={() => { void run() }}>
      <IconPlayOutlineRegular size={17} />
    </button>
    {error && <span className={css.inspectorAlert} role="alert">{error}</span>}
  </>
}
