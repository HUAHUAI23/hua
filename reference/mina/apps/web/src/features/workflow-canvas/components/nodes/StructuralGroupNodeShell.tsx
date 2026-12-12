import { memo } from 'react'
import { NodeResizer, NodeToolbar, Position } from '@xyflow/react'
import { Maximize2, Move, Play, Ungroup } from 'lucide-react'
import { canConvertWorkflowGroupNodeType } from '@mina/contracts/modules/canvas/group-conversion'
import type { ResizeParamsWithDirection } from '@xyflow/react'

import { useMessages } from '../../../../app/i18n-provider'
import { markCanvasNodeRender } from '../../diagnostics/canvas-render-counts'
import { useCanvasStore } from '../../store/canvas-store'
import { selectWorkflowCanvasNodes } from '../../store/canvas-selection-actions'
import { useWorkflowRuntimeStore } from '../../store/workflow-runtime-store'
import { useCanvasUiStore } from '../../store/canvas-ui-store'
import { getFlowRenderSnapshot } from '../../render/flow-render-store'
import type { WorkflowFlowNodeData } from '../../domain/flow-types'
import { canResizeWorkflowGroup } from '../../domain/group-resize-policy'
import { compileSelectionRunTargets } from '../../domain/selection-run-targets'
import { enterCanvasSectionFocus } from '../../react-flow/canvas-viewport-focus'
import { StructuralNodeToolbarButton } from './StructuralNodeToolbarButton'
import { GroupRunModeMenu } from './GroupRunModeMenu'

interface StructuralGroupNodeShellProps {
  data: WorkflowFlowNodeData & { nodeType: 'flow_group' | 'node_group' }
  id: string
  selected?: boolean | undefined
}

const MIN_GROUP_HEIGHT = 180
const MIN_GROUP_WIDTH = 280

const renderSignature = (data: StructuralGroupNodeShellProps['data']): string =>
  JSON.stringify({
    nodeId: data.nodeId,
    nodeType: data.nodeType,
    title: data.title,
  })

const StructuralGroupNodeShellView = memo(function StructuralGroupNodeShellView({
  data,
  id,
  selected,
}: StructuralGroupNodeShellProps) {
  const m = useMessages()
  const convertGroupNodeType = useCanvasStore((state) => state.convertGroupNodeType)
  const canvasNodes = useCanvasStore((state) => state.nodes)
  const fitGroupNodeToChildren = useCanvasStore((state) => state.fitGroupNodeToChildren)
  const ungroupGraphNode = useCanvasStore((state) => state.ungroupGraphNode)
  const runtimeActions = useWorkflowRuntimeStore((state) => state.actions)
  const focusedSectionNodeId = useCanvasUiStore((state) => state.focusedSectionNodeId)
  const runningNodeIds = useWorkflowRuntimeStore((state) => state.runningNodeIds)
  markCanvasNodeRender(id, renderSignature(data))

  const isFlowGroup = data.nodeType === 'flow_group'
  const groupNode = canvasNodes.find(node => node.id === id)
  const assetGroup = groupNode?.data.nodeType === 'flow_group' && Boolean(groupNode.data.config.assetIds?.length)
  const isSection = data.nodeType === 'node_group' && Boolean(data.section)
  const isFocusedSection = isSection && focusedSectionNodeId === id
  const isRunning = runningNodeIds.includes(id)
  const conversionAllowed = canConvertWorkflowGroupNodeType(canvasNodes, id, isFlowGroup ? 'node_group' : 'flow_group')
  const sectionRunTargets = isSection ? compileSelectionRunTargets(canvasNodes, [id]) : []
  const sectionRunning = sectionRunTargets.some((targetId) => runningNodeIds.includes(targetId))
  const childRunning = canvasNodes.some(node => node.parentId === id && runningNodeIds.includes(node.id))
  const modeDisabledReason = isRunning || childRunning ? m.workflow_canvas_group_mode_busy()
    : conversionAllowed ? undefined
    : isFlowGroup ? m.workflow_canvas_group_mode_nested()
    : m.workflow_canvas_group_mode_has_groups()

  const dynamicShellClassName = [
    // Groups are frames on the same plane as their contents. A filled surface
    // obscures unrelated nodes when frames overlap, even without elevation.
    'mina-wc-group-node pointer-events-auto relative h-full min-h-40 min-w-64 overflow-visible rounded-md border bg-transparent text-foreground transition-colors duration-150 motion-reduce:transition-none',
    selected ? 'border-foreground'
      : isFlowGroup ? 'border-input hover:border-foreground-quaternary focus-within:border-foreground-quaternary'
      : 'border-border hover:border-input focus-within:border-input',
  ].join(' ')

  const headerClassName = [
    'workflow-group-drag-handle pointer-events-auto absolute left-4 top-0 z-10 flex h-9 max-w-[calc(100%-2rem)] -translate-y-1/2 cursor-grab items-center gap-2.5 rounded-md border px-3 text-foreground-secondary transition-colors duration-150 hover:bg-accent active:cursor-grabbing',
    selected ? 'border-foreground bg-surface-container-lowest' : 'border-border bg-background',
  ].join(' ')

  const titleClassName = 'truncate text-caption font-medium tracking-normal text-foreground-secondary'

  const toolbarClassName = 'nodrag nopan nowheel flex h-9 items-center gap-1 rounded-md bg-background px-1.5 border border-border shadow-floating'

  const resizerHandleClassName = 'mina-wc-node-resizer-handle mina-wc-group-node-resizer-handle'

  const shouldResize = (_event: unknown, params: ResizeParamsWithDirection): boolean => {
    const nodes = getFlowRenderSnapshot().flowNodes
    const groupNode = nodes.find((node) => node.id === id)
    const childNodes = nodes.filter((node) => node.parentId === id)
    return canResizeWorkflowGroup({
      childNodes,
      groupNode,
      minHeight: MIN_GROUP_HEIGHT,
      minWidth: MIN_GROUP_WIDTH,
      params,
    })
  }

  return (
    <>
      <NodeResizer
        handleClassName={resizerHandleClassName}
        isVisible={Boolean(selected)}
        lineClassName="mina-wc-node-resizer-line"
        minHeight={MIN_GROUP_HEIGHT}
        minWidth={MIN_GROUP_WIDTH}
        shouldResize={shouldResize}
      />
      <NodeToolbar
        className="nodrag nopan nowheel"
        isVisible={Boolean(selected)}
        offset={12}
        position={Position.Top}
      >
        <div className={toolbarClassName} data-mina-canvas-ignore="true">
          {isFlowGroup ? (
            <StructuralNodeToolbarButton
              disabled={isRunning}
              icon={Play}
              label={m.workflow_canvas_run_flow_group()}
              onClick={() => runtimeActions.onRunNode(id)}
              showLabel
            />
          ) : null}
          {isSection ? (
            <StructuralNodeToolbarButton
              disabled={sectionRunTargets.length === 0 || sectionRunning}
              icon={Play}
              label={m.workflow_canvas_run_section({ count: sectionRunTargets.length })}
              onClick={() => runtimeActions.onRunSelection(sectionRunTargets)}
            />
          ) : null}
          {isSection && !isFocusedSection ? (
            <StructuralNodeToolbarButton
              icon={Move}
              label={m.workflow_canvas_enter_section()}
              onClick={() => enterCanvasSectionFocus(id)}
            />
          ) : null}
          <StructuralNodeToolbarButton
            icon={Maximize2}
            label={m.workflow_canvas_fit_to_contents()}
            onClick={() => fitGroupNodeToChildren(id)}
          />
          {/* Managed sections are durable stage boundaries, so they cannot
              be converted into execution groups or dissolved. */}
          {isSection ? null : (
            <>
              <GroupRunModeMenu assetGroup={assetGroup} disabledReason={modeDisabledReason} isFlowGroup={isFlowGroup} onChange={type => convertGroupNodeType(id, type)} />
              <StructuralNodeToolbarButton
                icon={Ungroup}
                label={m.workflow_canvas_ungroup()}
                onClick={() => {
                  ungroupGraphNode(id)
                  selectWorkflowCanvasNodes([])
                }}
              />
            </>
          )}
        </div>
      </NodeToolbar>
      <section
        className={dynamicShellClassName}
        data-selected={selected ? 'true' : undefined}
        data-mina-canvas-scope={data.nodeType}
        data-mina-canvas-scope-id={id}
      >
        {/* A focused section keeps its name and its drag handle: it is
            the stage's own frame, and a frame with no label and no grip
            reads as a stray rectangle. */}
        <div className={headerClassName} data-mina-canvas-ignore="true">
          <Move aria-hidden="true" className="flex-none text-foreground-quaternary" size={14} strokeWidth={1.9} />
          <strong className={titleClassName}>{data.title}</strong>
          {!isSection ? <span className="shrink-0 border-l border-border pl-2 text-micro text-muted-foreground">
            {isFlowGroup ? m.workflow_canvas_group_mode_flow() : m.workflow_canvas_group_mode_manual()}
          </span> : null}
        </div>
      </section>
    </>
  )
})

export function StructuralGroupNodeShell(props: StructuralGroupNodeShellProps) {
  return <StructuralGroupNodeShellView {...props} />
}
