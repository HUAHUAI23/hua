/** Batch submission from the canvas dock. A selected flow group owns the runs of its members. */
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasFlowActions } from '../types.ts'
import { localizeGenerationError } from './generation-composer.tsx'
import type { CanvasNodeRuntimeState, CanvasTranslate } from './node-registry.ts'
import { isBusyRuntimeState } from './node-runtime.ts'
import css from './surface.module.css'

/** Expand visual groups and exclude generators already covered by a selected flow group. */
export function selectionRunTargets(nodes: readonly CanvasNode[], selected: ReadonlySet<NodeId>) {
  const parents = new Map(nodes.map(node => [node.id, node.frame.parentId]))
  const groups = new Set(nodes.filter(node => node.data.nodeType === 'flow_group' && selected.has(node.id)).map(node => node.id))
  return nodes.filter(node => {
    const parent = node.frame.parentId
    if (groups.has(node.id)) return true
    if (!('mediaView' in node.data) || (parent && groups.has(parent))) return false
    const outer = parent && parents.get(parent)
    return selected.has(node.id) || !!(parent && selected.has(parent)) || !!(outer && selected.has(outer))
  })
}

/** Use the same runtime subscriptions and submission checks as the selected node. */
export function SelectionRun({ t, nodes, selected, flows, disabled, subscribe, runtime }: {
  t: CanvasTranslate
  nodes: readonly CanvasNode[]
  selected: readonly NodeId[]
  flows: CanvasFlowActions
  disabled: boolean
  subscribe: (id: NodeId, listener: () => void) => () => void
  runtime: (id: NodeId) => CanvasNodeRuntimeState | undefined
}) {
  const targets = useMemo(() => selectionRunTargets(nodes, new Set(selected)), [nodes, selected])
  const [error, setError] = useState<string>()
  const [submitting, setSubmitting] = useState(false)
  const watch = useCallback((listener: () => void) => {
    const dispose = targets.map(node => subscribe(node.id, listener))
    return () => { for (const stop of dispose) stop() }
  }, [subscribe, targets])
  const busy = () => targets.some(node => isBusyRuntimeState(runtime(node.id)))
  const running = useSyncExternalStore(watch, busy, busy)
  async function run() {
    setError(undefined)
    setSubmitting(true)
    try {
      for (const node of targets) {
        if (node.data.nodeType === 'flow_group') await flows.runGroup?.({ groupId: node.id })
        else await flows.run({ nodeId: node.id })
      }
    } catch (cause) {
      setError(localizeGenerationError(cause, t, false))
    } finally {
      setSubmitting(false)
    }
  }
  return <>
    <button type="button" title={t('runSelected')} aria-label={t('runSelected')}
      disabled={disabled || submitting || running || !targets.length || (!flows.runGroup && targets.some(node => node.data.nodeType === 'flow_group'))}
      onClick={() => { void run() }}>
      <IconPlayOutlineRegular size={17} />
    </button>
    {error && <span className={css.inspectorAlert} role="alert">{error}</span>}
  </>
}
