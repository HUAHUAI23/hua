/**
 * The canvas assistant's side panel. Its target follows the canvas
 * selection (or a pin): one editable media node gets that node's own
 * conversation and proposals; anything else talks in the canvas
 * conversation, with selected nodes sent as references. A run already
 * started belongs to its own thread, so switching targets never moves it.
 */
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import type { AgentChatThreadController } from '../agent-chat/api/use-agent-chat-thread'
import { AgentMessageCard } from '../agent-chat/components/AgentMessageCard'
import { canvasSurface } from '../agent-chat/domain/chat-surface'
import { NodeFormAssistantPanel } from '../composer/NodeFormAssistantPanel'
import { isMediaGenerationNode } from '../domain/canvas-node-types'
import { useCanvasCanEdit } from '../store/canvas-permissions-store'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'
import { AssistantScopeBar } from './AssistantScopeBar'
import { useCanvasAssistantStore } from './assistant-store'
import { pinnedTargetLost, referencedNodeIds, resolveAssistantTarget, sameAssistantTarget, type CanvasAssistantTarget } from './target'

/** Box selection and dragging change the selection many times a second; follow it once it settles. */
const SELECTION_SETTLE_MS = 150

const useSettledSelection = (): readonly string[] => {
  const selected = useCanvasUiStore(state => state.selectedNodeIds)
  const [settled, setSettled] = useState(selected)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(selected), SELECTION_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [selected])
  return settled
}

/** Keep one target object while its content is unchanged, so children keyed on it don't remount. */
const useStableTarget = (target: CanvasAssistantTarget): CanvasAssistantTarget => {
  const [stable, setStable] = useState(target)
  const current = sameAssistantTarget(stable, target) ? stable : target
  useEffect(() => { if (current !== stable) setStable(current) }, [current, stable])
  return current
}

const targetKey = (target: CanvasAssistantTarget): string =>
  target.kind === 'node' ? `node:${target.nodeId}` : target.kind === 'selection' ? `selection:${target.nodeIds.join(',')}` : target.kind

export function CanvasAssistantPanel({ canvasThread, onClose }: { canvasThread: AgentChatThreadController; onClose(): void }) {
  const m = useMessages()
  const pinned = useCanvasAssistantStore(state => state.pinned)
  const pin = useCanvasAssistantStore(state => state.pin)
  const selectedNodeIds = useSettledSelection()
  const nodes = useCanvasStore(state => state.nodes)
  const canEdit = useCanvasCanEdit()
  const nodeIds = useMemo(() => new Set(nodes.map(node => node.id)), [nodes])
  const nodeExists = (nodeId: string) => nodeIds.has(nodeId)
  const target = useStableTarget(resolveAssistantTarget({ nodeExists, pinned, selectedNodeIds }))
  const pinLost = pinnedTargetLost(pinned, nodeExists)

  useEffect(() => {
    if (!pinLost) return
    pin(undefined)
    toast.info(m.canvas_assistant_pinned_node_gone())
  }, [m, pin, pinLost])

  const scopeBar = <AssistantScopeBar onPin={pin} pinned={Boolean(pinned)} target={target} />
  const node = target.kind === 'node' ? nodes.find(entry => entry.id === target.nodeId) : undefined
  if (canEdit && (target.kind === 'draft' || (target.kind === 'node' && isMediaGenerationNode(node)))) {
    return (
      <NodeFormAssistantPanel
        active
        contextTop={scopeBar}
        key={targetKey(target)}
        onClose={onClose}
        target={target.kind === 'draft' ? { kind: 'draft' } : { kind: 'node', nodeId: target.nodeId }}
      />
    )
  }
  const references = referencedNodeIds(target)
  return (
    <AgentMessageCard
      contextBar={scopeBar}
      controller={canvasThread}
      onClose={onClose}
      surface={{ ...canvasSurface(), ...(references.length ? { canvasNodeIds: references } : {}) }}
    />
  )
}
