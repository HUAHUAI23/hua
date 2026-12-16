import { createContext, memo, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { Handle, Position, type NodeProps, type NodeTypes } from '@xyflow/react'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type { Card, Mirror } from './mirror.ts'
import {
  NodeUiRegistry,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type CanvasNodeUiProps,
  type CanvasTranslate,
  type HandleSpec,
  type NodeUiDefinition,
} from './node-registry.ts'
import { videoNodeDefinition } from './video-node.tsx'
import css from './surface.module.css'

/** Shared runtime context consumed by memoized node views inside React Flow. */
export interface CanvasNodeContextValue {
  mirror: Mirror
  registry: NodeUiRegistry
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
  getRuntime?: ((id: NodeId) => CanvasNodeRuntimeState | undefined) | undefined
  subscribeRuntime?: ((id: NodeId, listener: () => void) => () => void) | undefined
}

const CanvasNodeContext = createContext<CanvasNodeContextValue | null>(null)

/** Provide mirror, node UI registry, media URL helper and translator to canvas nodes. */
export function CanvasNodeProvider({ value, children }: { value: CanvasNodeContextValue; children: ReactNode }) {
  return <CanvasNodeContext.Provider value={value}>{children}</CanvasNodeContext.Provider>
}

const noopSubscribe = () => () => {}

/** Built-in memoized card for text canvas nodes. */
export const TextNodeCard = memo(function TextNodeCard({ node, selected, t }: CanvasNodeUiProps) {
  if (node.data.nodeType !== 'text') return null
  const isAgent = node.createdBy === 'agent'
  return (
    <article className={css.card} data-node-type="text" data-selected={selected ? 'true' : 'false'} data-agent={isAgent ? 'true' : 'false'}>
      <header className={css.videoHeader}>
        <strong>{node.data.title}</strong>
        {isAgent && <span className={css.agentBadge}>{t('agentBadge')}</span>}
      </header>
      <p>{node.data.text}</p>
    </article>
  )
})

const TEXT_HANDLES: HandleSpec[] = [
  { id: 'output', type: 'source', position: Position.Right },
]

/** Built-in NodeUiDefinition for text canvas nodes. */
export const textNodeDefinition: NodeUiDefinition = {
  type: 'text',
  render: TextNodeCard,
  defaultSize: { w: 280, h: 132 },
  handles: () => TEXT_HANDLES,
}

/** Create a NodeUiRegistry pre-populated with built-in canvas node definitions. */
export function createDefaultNodeUiRegistry(): NodeUiRegistry {
  const registry = new NodeUiRegistry()
  registry.register(textNodeDefinition)
  registry.register(videoNodeDefinition)
  return registry
}

function handleStyle(index: number, total: number): { top: string } | undefined {
  if (total <= 1) return undefined
  const percent = Math.round(((index + 1) / (total + 1)) * 100)
  return { top: `${percent}%` }
}

/**
 * React Flow node wrapper that subscribes to the Y.Doc mirror at node-ID granularity
 * and uses React.memo to prevent unrelated nodes from re-rendering.
 */
export const RegisteredNodeView = memo(function RegisteredNodeView({ id, selected }: NodeProps<Card>) {
  const ctx = useContext(CanvasNodeContext)
  const subscribeNode = useCallback(
    (listener: () => void) => (ctx ? ctx.mirror.subscribeNode(id, listener) : () => {}),
    [ctx, id],
  )
  const getNode = useCallback(() => ctx?.mirror.getNode(id), [ctx, id])
  const node = useSyncExternalStore(subscribeNode, getNode, getNode)

  const nodeId = node?.id
  const subscribeRuntime = useCallback(
    (listener: () => void) => (ctx?.subscribeRuntime && nodeId ? ctx.subscribeRuntime(nodeId, listener) : noopSubscribe()),
    [ctx, nodeId],
  )
  const getRuntime = useCallback(
    () => (ctx?.getRuntime && nodeId ? ctx.getRuntime(nodeId) : undefined),
    [ctx, nodeId],
  )
  const runtime = useSyncExternalStore(subscribeRuntime, getRuntime, getRuntime)

  if (!ctx || !node) return null

  const definition = ctx.registry.get(node.data.nodeType)
  if (!definition) {
    return (
      <article className={css.card} data-node-type={node.data.nodeType} data-selected={selected ? 'true' : 'false'}>
        <strong>{node.data.title}</strong>
      </article>
    )
  }

  const handles = definition.handles(node)
  const leftHandles = handles.filter(item => item.position === Position.Left)
  const rightHandles = handles.filter(item => item.position === Position.Right)
  const Component = definition.render

  return (
    <div className={css.nodeShell}>
      {handles.map(spec => {
        const group = spec.position === Position.Left ? leftHandles : spec.position === Position.Right ? rightHandles : [spec]
        const index = group.indexOf(spec)
        return (
          <Handle
            key={`${spec.type}:${spec.id}`}
            id={spec.id}
            type={spec.type}
            position={spec.position}
            style={handleStyle(index, group.length)}
            className={css.nodeHandle}
          />
        )
      })}
      <Component
        id={node.id}
        node={node}
        selected={Boolean(selected)}
        urlFor={ctx.urlFor}
        t={ctx.t}
        runtime={runtime}
      />
    </div>
  )
}, (previous, next) => previous.id === next.id && previous.selected === next.selected && previous.type === next.type)

/** Build a React Flow nodeTypes map for all definitions currently in the registry. */
export function buildNodeTypes(registry: NodeUiRegistry): NodeTypes {
  const types: NodeTypes = {}
  for (const definition of registry.list()) {
    types[definition.type] = RegisteredNodeView
  }
  return types
}
