import { Clapperboard, FileUp, Group, ImageIcon, Type, Workflow } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { WorkflowNodeType } from '@mina/contracts/modules/canvas'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'

import { useMessages } from '../../../app/i18n-provider'
import { useGenerationProfileTaskDefaults } from '../api/use-generation-profile-defaults'
import { compatibleMediaSlotForSource } from '../sync/yjs/media-slot-commands'
import { createStoreId } from '../store/store-helpers'
import { selectWorkflowCanvasNodes } from '../store/canvas-selection-actions'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasUiStore, type CanvasAddMenuState } from '../store/canvas-ui-store'
import { getCanvasAddMenuLayout } from './canvas-add-menu-layout'

interface CanvasAddMenuProps {
  state: CanvasAddMenuState
}

type AddableNodeType = Extract<WorkflowNodeType, 'flow_group' | 'image_generation' | 'local_upload' | 'node_group' | 'text' | 'video_generation'>
type MediaNodeType = Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>

const isMediaNodeType = (nodeType: AddableNodeType): nodeType is MediaNodeType =>
  nodeType === 'image_generation' || nodeType === 'video_generation'

const shouldOpenConfigDockForCreatedNode = (nodeType: AddableNodeType): boolean =>
  isMediaNodeType(nodeType)

const nodeSizeEstimate = (nodeType: AddableNodeType): { height: number; width: number } => {
  if (nodeType === 'text') {
    return { height: 124, width: 220 }
  }
  if (nodeType === 'local_upload') {
    return { height: 292, width: 390 }
  }
  if (nodeType === 'flow_group') {
    return { height: 340, width: 560 }
  }
  if (nodeType === 'node_group') {
    return { height: 300, width: 520 }
  }
  return { height: 244, width: 390 }
}

const mediaSlotsForConnectedDefaultTask = (
  nodeType: MediaNodeType,
  sourceId: string,
): NodeMediaSlots => {
  const source = useCanvasStore.getState().nodes.find((node) => node.id === sourceId)
  const slot = source ? compatibleMediaSlotForSource(source, nodeType) : undefined
  if (!slot) {
    return {}
  }
  return {
    [slot]: [
      {
        id: createStoreId('slot_item'),
        order: 0,
        required: true,
        slot,
        source: source?.data.nodeType === 'local_upload' && source.data.config.mediaObjectId
          ? { type: 'media_object', mediaObjectId: source.data.config.mediaObjectId }
          : { type: 'node_output', nodeId: sourceId, resolve: 'current_media' },
      },
    ],
  }
}

export function CanvasAddMenu({ state }: CanvasAddMenuProps) {
  const m = useMessages()
  const addConnectedMediaGenerationNode = useCanvasStore((canvasState) => canvasState.addConnectedMediaGenerationNode)
  const addNode = useCanvasStore((canvasState) => canvasState.addNode)
  const taskDefaults = useGenerationProfileTaskDefaults()
  const addMediaGenerationNode = useCanvasStore((canvasState) => canvasState.addMediaGenerationNode)
  const closeAddMenu = useCanvasUiStore((uiState) => uiState.closeAddMenu)
  const openNodePanel = useCanvasUiStore((uiState) => uiState.openNodePanel)
  const focusedSectionNodeId = useCanvasUiStore((uiState) => uiState.focusedSectionNodeId)
  const canvasNodes = useCanvasStore((canvasState) => canvasState.nodes)
  const firstOptionRef = useRef<HTMLButtonElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeAddMenu()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [closeAddMenu])

  const options = useMemo(() => {
    const allOptions = [
      {
        description: m.workflow_canvas_add_image_node_description(),
        icon: ImageIcon,
        label: m.workflow_canvas_add_image_node(),
        type: 'image_generation' as const,
      },
      {
        description: m.workflow_canvas_add_video_node_description(),
        icon: Clapperboard,
        label: m.workflow_canvas_add_video_node(),
        type: 'video_generation' as const,
      },
      {
        description: m.workflow_canvas_add_local_upload_node_description(),
        icon: FileUp,
        label: m.workflow_canvas_add_local_upload_node(),
        type: 'local_upload' as const,
      },
      {
        description: m.workflow_canvas_add_text_node_description(),
        icon: Type,
        label: m.workflow_canvas_add_text_node(),
        type: 'text' as const,
      },
      {
        description: m.workflow_canvas_add_node_group_description(),
        icon: Group,
        label: m.workflow_canvas_add_node_group(),
        type: 'node_group' as const,
      },
      {
        description: m.workflow_canvas_add_flow_group_description(),
        icon: Workflow,
        label: m.workflow_canvas_add_flow_group(),
        type: 'flow_group' as const,
      },
    ]
    const focusedSection = focusedSectionNodeId
      ? canvasNodes.find((node) => node.id === focusedSectionNodeId)
      : undefined
    const sectionFiltered = focusedSection?.data.nodeType === 'node_group' && focusedSection.data.config.section
      ? focusedSection.data.config.section.kind === 'episode_assets'
        ? allOptions.filter((option) => option.type === 'image_generation' || option.type === 'local_upload')
        : allOptions.filter((option) => option.type === 'video_generation' || option.type === 'image_generation')
      : allOptions
    const connectionSource = canvasNodes.find((node) => node.id === state.sourceId)
    return state.trigger === 'connection'
      ? sectionFiltered.filter((option) => isMediaNodeType(option.type)
        && connectionSource && compatibleMediaSlotForSource(connectionSource, option.type))
      : state.scope.scope === 'root'
        ? sectionFiltered
        : sectionFiltered.filter((option) => option.type !== 'flow_group' && option.type !== 'node_group')
  }, [canvasNodes, focusedSectionNodeId, m, state.scope.scope, state.sourceId, state.trigger])

  useEffect(() => {
    firstOptionRef.current?.focus()
  }, [state])

  const focusOption = useCallback((index: number) => {
    const next = optionRefs.current[index]
    next?.focus()
  }, [])

  const handleMenuKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const currentIndex = optionRefs.current.findIndex((option) => option === document.activeElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOption((currentIndex + 1 + options.length) % options.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusOption((currentIndex - 1 + options.length) % options.length)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      focusOption(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      focusOption(options.length - 1)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const lastIndex = options.length - 1
      if (event.shiftKey) {
        focusOption(currentIndex <= 0 ? lastIndex : currentIndex - 1)
        return
      }
      focusOption(currentIndex >= lastIndex ? 0 : currentIndex + 1)
    }
  }, [focusOption, options.length])

  const createNode = useCallback((nodeType: AddableNodeType) => {
    const size = nodeSizeEstimate(nodeType)
    const position = {
      x: Math.round(state.flowPosition.x - size.width / 2),
      y: Math.round(state.flowPosition.y - size.height / 2),
    }
    let nodeId: string | undefined
    if (state.trigger === 'connection') {
      if (!state.sourceId || !isMediaNodeType(nodeType)) {
        return
      }
      const task = taskDefaults(nodeType, mediaSlotsForConnectedDefaultTask(nodeType, state.sourceId))
      nodeId = addConnectedMediaGenerationNode({
        nodeType,
        videoInputMode: useCanvasUiStore.getState().lastVideoInputMode,
        position,
        sourceId: state.sourceId,
        ...(state.sourceHandle ? { sourceHandle: state.sourceHandle } : {}),
        task,
      })
    } else if (isMediaNodeType(nodeType)) {
      nodeId = addMediaGenerationNode({
        nodeType,
        videoInputMode: useCanvasUiStore.getState().lastVideoInputMode,
        ...(state.scope.scope !== 'root' ? { parentId: state.scope.scopeNodeId } : {}),
        position,
        task: taskDefaults(nodeType),
      })
    } else {
      nodeId = addNode(nodeType, undefined, {
        ...(state.scope.scope !== 'root' ? { parentId: state.scope.scopeNodeId } : {}),
        position,
      })
    }
    if (!nodeId) {
      return
    }
    selectWorkflowCanvasNodes([nodeId])
    if (shouldOpenConfigDockForCreatedNode(nodeType)) {
      openNodePanel(nodeId, 'config')
    }
    closeAddMenu()
  }, [addConnectedMediaGenerationNode, addMediaGenerationNode, addNode, closeAddMenu, openNodePanel, state, taskDefaults])

  const position = getCanvasAddMenuLayout(state)
  const title = state.trigger === 'canvas'
    ? m.workflow_canvas_add_node()
    : m.workflow_canvas_insert_node_on_connection()

  return (
    <>
      <button
        aria-label={m.workflow_canvas_close_add_menu()}
        className="absolute inset-0 z-30 cursor-default bg-transparent"
        data-mina-canvas-ignore="true"
        onClick={closeAddMenu}
        tabIndex={-1}
        type="button"
      />
      <div
        className="nodrag nowheel nopan absolute z-40 grid grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-floating"
        data-mina-canvas-ignore="true"
        aria-label={title}
        aria-modal="true"
        aria-orientation="vertical"
        onKeyDown={handleMenuKeyDown}
        role="dialog"
        style={{ left: position.left, maxHeight: position.maxHeight, top: position.top, width: position.width }}
      >
        <div className="px-2 pt-2 pb-1">
          <span className="block truncate text-xs font-medium text-muted-foreground">{title}</span>
        </div>
        <div className="grid min-h-0 gap-px overflow-y-auto p-1 pt-0">
          {options.map((option, index) => {
            const Icon = option.icon
            return (
              <button
                key={option.type}
                className="group flex cursor-pointer items-center gap-2.5 rounded-sm border-0 bg-transparent px-2 py-1.5 text-left outline-hidden transition-colors hover:bg-accent focus-visible:bg-accent"
                onClick={() => createNode(option.type)}
                ref={(element) => {
                  optionRefs.current[index] = element
                  if (index === 0) {
                    firstOptionRef.current = element
                  }
                }}
                type="button"
              >
                <span className="grid size-7 flex-none place-items-center rounded-sm bg-muted text-foreground-secondary transition-colors group-hover:bg-background group-focus-visible:bg-background">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium leading-5 text-foreground">
                    {option.label}
                  </span>
                  <span className="block truncate text-xs leading-4 text-muted-foreground">
                    {option.description}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}
