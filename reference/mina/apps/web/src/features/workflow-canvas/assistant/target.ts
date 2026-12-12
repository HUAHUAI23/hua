/**
 * What the canvas assistant is working on. It follows the canvas
 * selection unless the person pinned a target, so the selection stays the
 * single source of truth and the assistant keeps no copy of it.
 */
export type CanvasAssistantTarget =
  | { kind: 'canvas' }
  | { kind: 'node'; nodeId: string }
  | { kind: 'selection'; nodeIds: readonly string[] }
  /** The new-node composer; only ever pinned, from its own AI button. */
  | { kind: 'draft' }

export const canvasTarget: CanvasAssistantTarget = { kind: 'canvas' }

export interface AssistantTargetInput {
  pinned: CanvasAssistantTarget | undefined
  selectedNodeIds: readonly string[]
  nodeExists(nodeId: string): boolean
}

const fromSelection = (selectedNodeIds: readonly string[], nodeExists: (nodeId: string) => boolean): CanvasAssistantTarget => {
  const present = selectedNodeIds.filter(nodeExists)
  if (present.length === 1) return { kind: 'node', nodeId: present[0]! }
  if (present.length > 1) return { kind: 'selection', nodeIds: present }
  return canvasTarget
}

/** A pinned target holds until its node is gone; then the selection decides again. */
export const resolveAssistantTarget = ({ pinned, selectedNodeIds, nodeExists }: AssistantTargetInput): CanvasAssistantTarget => {
  if (pinned?.kind === 'node' && nodeExists(pinned.nodeId)) return pinned
  if (pinned?.kind === 'draft' || pinned?.kind === 'canvas') return pinned
  if (pinned?.kind === 'selection') {
    const present = pinned.nodeIds.filter(nodeExists)
    if (present.length > 1) return { kind: 'selection', nodeIds: present }
    if (present.length === 1) return { kind: 'node', nodeId: present[0]! }
  }
  return fromSelection(selectedNodeIds, nodeExists)
}

/** Whether a pin was dropped because what it pointed at no longer exists. */
export const pinnedTargetLost = (pinned: CanvasAssistantTarget | undefined, nodeExists: (nodeId: string) => boolean): boolean =>
  pinned?.kind === 'node' ? !nodeExists(pinned.nodeId)
    : pinned?.kind === 'selection' ? pinned.nodeIds.every(nodeId => !nodeExists(nodeId))
      : false

export const sameAssistantTarget = (left: CanvasAssistantTarget, right: CanvasAssistantTarget): boolean => {
  if (left.kind !== right.kind) return false
  if (left.kind === 'node' && right.kind === 'node') return left.nodeId === right.nodeId
  if (left.kind === 'selection' && right.kind === 'selection') {
    return left.nodeIds.length === right.nodeIds.length && left.nodeIds.every((id, index) => id === right.nodeIds[index])
  }
  return true
}

/** The nodes a canvas-thread message refers to, for a target that is not a node conversation of its own. */
export const referencedNodeIds = (target: CanvasAssistantTarget): readonly string[] =>
  target.kind === 'selection' ? target.nodeIds : target.kind === 'node' ? [target.nodeId] : []
