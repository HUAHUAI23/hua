import { useEffect, useRef, useState, type DragEvent, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ReactFlowInstance } from '@xyflow/react'
import { toast } from 'sonner'
import { useMessages } from '../../../app/i18n-provider'
import { clipboardFiles } from '../../../lib/use-paste-file'
import { getMediaUploadPolicy } from '../api/media-mutations'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'
import { selectWorkflowCanvasNodes } from '../store/canvas-selection-actions'
import { canEditActiveCanvas } from '../store/canvas-permissions-store'
import { clearLocalMediaUpload, formatUploadBytes, isLocalMediaFile, reconcileLocalMediaUploads, startLocalMediaUpload, useLocalMediaUploadStore } from '../media/local-media-upload'
import type { WorkflowFlowEdge, WorkflowFlowNode } from '../domain/flow-types'

export const useMediaUploadPolicy = () => useQuery({
  queryKey: ['media-upload-policy'], queryFn: getMediaUploadPolicy, staleTime: 300_000, retry: false,
})

// The upload node whose file picker was opened last. Cancelling the picker leaves no canvas click
// behind — focus may sit on the toolbar's replace button — so the next paste goes to that node
// instead: it fills an empty node and replaces the media of a populated one.
let pickerUploadNodeId: string | undefined

export const setLocalUploadPickerTarget = (nodeId: string | undefined): void => {
  pickerUploadNodeId = nodeId
}

const editable = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'

const excluded = `${editable},[role="dialog"],[role="menu"],.react-flow__panel,.mina-wc-media-task-composer,[data-mina-canvas-ignore="true"]`

/** Only the actual canvas owns file imports; composer and dialog pastes keep their own semantics. */
export function isCanvasMediaImportTarget(target: EventTarget | null, stage: HTMLElement | null): target is Element {
  if (!(target instanceof Element) || !stage?.contains(target)) return false
  // A populated preview is a selection surface; the empty upload button is also a drop zone.
  if (target.closest('[data-local-media-preview]') && !target.closest('input,textarea,[role="dialog"]')) return true
  return !target.closest(excluded) && Boolean(target.closest('.react-flow__pane,.react-flow__node,.react-flow__edge'))
}

export function useCanvasMediaImport({ stageRef, reactFlowRef, canEdit, workflowId }: {
  stageRef: RefObject<HTMLDivElement | null>
  reactFlowRef: RefObject<ReactFlowInstance<WorkflowFlowNode, WorkflowFlowEdge> | null>
  canEdit: boolean
  workflowId: string
}) {
  const m = useMessages()
  const policy = useMediaUploadPolicy()
  const latest = useRef({ m, maxBytes: policy.data?.maxBytes })
  latest.current = { m, maxBytes: policy.data?.maxBytes }
  const [dragging, setDragging] = useState(false)
  const lastPoint = useRef<{ x: number; y: number } | undefined>(undefined)
  const waitingImports = useRef(new Map<string, { file: File; workflowId: string }>())
  const startReadyImports = () => {
    const canvas = useCanvasStore.getState()
    for (const [id, waiting] of waitingImports.current) {
      if (waiting.workflowId !== canvas.workflowId) { waitingImports.current.delete(id); continue }
      if (!canvas.nodes.some(node => node.id === id)) continue
      waitingImports.current.delete(id)
      startLocalMediaUpload(id, waiting.file, latest.current.m, latest.current.maxBytes)
    }
  }

  const importFiles = (files: File[], point?: { x: number; y: number }, targetId?: string) => {
    if (!canEditActiveCanvas()) return
    const { m, maxBytes } = latest.current
    let rejected = false
    let tooLarge = false
    const accepted = files.filter(file => {
      if (!isLocalMediaFile(file)) { rejected = true; return false }
      if (maxBytes && file.size > maxBytes) { tooLarge = true; return false }
      return true
    })
    if (rejected) toast.error(m.workflow_canvas_local_upload_unsupported())
    if (tooLarge && maxBytes) toast.error(m.workflow_canvas_local_upload_too_large({ size: formatUploadBytes(maxBytes) }))
    if (!accepted.length) return
    const canvas = useCanvasStore.getState()
    const ui = useCanvasUiStore.getState()
    const candidateId = targetId ?? (ui.selectedNodeIds.length === 1 ? ui.selectedNodeIds[0] : undefined)
    const candidate = canvas.nodes.find(node => node.id === candidateId)
    const candidateUpload = candidate ? useLocalMediaUploadStore.getState().byNodeId[candidate.id] : undefined
    const emptyTarget = candidate?.data.nodeType === 'local_upload' && !candidate.data.config.mediaObjectId
      && (!candidateUpload || candidateUpload.status === 'failed') ? candidate : undefined
    const parentId = ui.focusedSectionNodeId ?? (
      candidate?.type === 'flow_group' || candidate?.type === 'node_group' ? candidate.id : candidate?.parentId
    )
    const instance = reactFlowRef.current
    const rect = stageRef.current?.getBoundingClientRect()
    const origin = point ?? (rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : { x: 0, y: 0 })
    const position = instance?.screenToFlowPosition(origin) ?? { x: 0, y: 0 }
    const ids: string[] = []
    for (const [index, file] of accepted.entries()) {
      const id = index === 0 && emptyTarget ? emptyTarget.id : canvas.addNode('local_upload', undefined, {
        position: { x: position.x + (index % 3) * 438, y: position.y + Math.floor(index / 3) * 844 },
        parentId,
      })
      ids.push(id)
      // Yjs projects new nodes on the next frame. Start after projection rather
      // than dropping files whose node has not reached the React store yet.
      waitingImports.current.set(id, { file, workflowId: canvas.workflowId })
    }
    startReadyImports()
    ui.closeAddMenu()
    ui.closeNodePanel()
    selectWorkflowCanvasNodes(ids)
  }
  const importRef = useRef(importFiles)
  importRef.current = importFiles

  useEffect(() => {
    const unsubscribe = useCanvasStore.subscribe(() => {
      reconcileLocalMediaUploads()
      startReadyImports()
    })
    return () => {
      unsubscribe()
      waitingImports.current.clear()
      for (const id of Object.keys(useLocalMediaUploadStore.getState().byNodeId)) clearLocalMediaUpload(id)
    }
  }, [workflowId])

  useEffect(() => {
    if (!canEdit) return
    let lastCanvasInteraction = false
    const pointer = (event: PointerEvent) => {
      // Some platforms report the picker closing as a pointer event on the body; that is no new choice.
      if (event.target !== document.body && event.target !== document.documentElement) pickerUploadNodeId = undefined
      lastCanvasInteraction = isCanvasMediaImportTarget(event.target, stageRef.current)
      if (lastCanvasInteraction) lastPoint.current = { x: event.clientX, y: event.clientY }
    }
    const pastePickerTarget = (event: ClipboardEvent, data: DataTransfer): boolean => {
      const nodeId = pickerUploadNodeId
      const node = nodeId ? useCanvasStore.getState().nodes.find(candidate => candidate.id === nodeId) : undefined
      if (node?.data.nodeType !== 'local_upload') return false
      const typing = [event.target, document.activeElement].some(element => element instanceof Element && element.closest(editable))
      if (typing || document.querySelector('[role="dialog"],[role="menu"]')) return false
      const files = clipboardFiles(data)
      if (!files.length) return false
      event.preventDefault()
      event.stopImmediatePropagation()
      pickerUploadNodeId = undefined
      if (!node.data.config.mediaObjectId) importRef.current(files, lastPoint.current, node.id)
      else if (startLocalMediaUpload(node.id, files[0]!, latest.current.m, latest.current.maxBytes)) selectWorkflowCanvasNodes([node.id])
      return true
    }
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || !canEditActiveCanvas()) return
      if (pastePickerTarget(event, event.clipboardData)) return
      const target = event.target
      // Chrome delivers a paste to wherever the text selection sits, not to the focused element —
      // after a double-click on the pane that is a stray word in the canvas chrome — so the target
      // alone cannot tell where the paste was meant to go. Focus decides as well.
      const focused = document.activeElement
      const onCanvas = isCanvasMediaImportTarget(target, stageRef.current) || isCanvasMediaImportTarget(focused, stageRef.current)
      const unowned = target === document.body || target === document.documentElement
        || !focused || focused === document.body || focused === document.documentElement
      const canvas = useCanvasStore.getState()
      const selected = useCanvasUiStore.getState().selectedNodeIds
      const sole = selected.length === 1 ? canvas.nodes.find(node => node.id === selected[0]) : undefined
      // An unowned paste belongs to the canvas when the canvas was the last thing clicked, or when an
      // upload node is selected: the add menu that created it leaves no canvas click behind, and the
      // selection is the target.
      if (!onCanvas && !(unowned && (lastCanvasInteraction || sole?.type === 'local_upload'))) return
      if (document.querySelector('[role="dialog"],[role="menu"]')) return
      // Preserve pasting references into the selected generation node's composer.
      if (sole?.type === 'image_generation' || sole?.type === 'video_generation') return
      const files = clipboardFiles(event.clipboardData)
      if (!files.length) return
      event.preventDefault()
      event.stopImmediatePropagation()
      importRef.current(files, lastPoint.current)
    }
    document.addEventListener('pointerdown', pointer, true)
    window.addEventListener('paste', paste, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      window.removeEventListener('paste', paste, true)
      pickerUploadNodeId = undefined
    }
  }, [canEdit, stageRef])

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files') || !isCanvasMediaImportTarget(event.target, stageRef.current)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = canEdit ? 'copy' : 'none'
    setDragging(canEdit)
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false)
    if (!event.dataTransfer.types.includes('Files') || !isCanvasMediaImportTarget(event.target, stageRef.current)) return
    event.preventDefault()
    event.stopPropagation()
    if (!canEdit) return
    const id = (event.target as Element).closest('.react-flow__node')?.getAttribute('data-id') ?? undefined
    importRef.current(clipboardFiles(event.dataTransfer), { x: event.clientX, y: event.clientY }, id)
  }
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
  }
  return { dragging, onDragOver, onDrop, onDragLeave }
}
