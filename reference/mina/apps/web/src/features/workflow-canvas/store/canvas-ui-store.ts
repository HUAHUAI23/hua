import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import type { TaskKind } from '@mina/contracts/modules/tasks'
import type { Position } from '@xyflow/react'

import { isMediaGenerationNode, type MediaGenerationCanvasNode } from '../domain/canvas-node-types'
import { normalizeMediaSlotsForNodeType } from '../domain/media-slot-policy'
import { defaultFormValueForKind } from '../forms/model-compatibility'
import { taskToFormValue, type NodeTaskFormValue } from '../forms/model-form-utils'
import { resolveClientModel } from '../forms/registry/client-model-registry'
import { attachVideoMediaItem } from '@mina/contracts/modules/media/video-input'
import { defaultVideoInput } from '../domain/video-input-policy'
import { assignSlotOrder, normalizeSlotOrder } from '../utils/media-slots'
import { useCanvasStore } from './canvas-store'
import '../forms/registry'
import type { CanvasDomScope } from '../utils/canvas-dom-scope'

export type NodePanelType = 'config'

export interface ActiveNodePanel {
  nodeId: string
  panel: NodePanelType
}

export type CanvasAddMenuTrigger = 'canvas' | 'connection'

export interface CanvasAddMenuState {
  containerSize: { height: number; width: number }
  flowPosition: { x: number; y: number }
  scope: CanvasDomScope
  screenPosition: { x: number; y: number }
  sourceHandle?: string | undefined
  sourceId?: string | undefined
  trigger: CanvasAddMenuTrigger
}

export interface CanvasAddMenuPreviewLineState {
  sourcePosition: Position
  sourceX: number
  sourceY: number
  targetPosition: Position
  targetX: number
  targetY: number
}

export interface DraftUploadEntry {
  errorMessage?: string | undefined
  slot: MediaSlotName
  status: 'error' | 'uploading'
}

export interface ComposerDraftState {
  videoInput?: VideoInput | undefined
  error?: string | undefined
  expanded: boolean
  mediaSlots: NodeMediaSlots
  task: NodeTaskFormValue
  uploads: Record<string, DraftUploadEntry>
}

interface CanvasUiState {
  lastVideoInputMode: VideoInput['mode'] | undefined
  activeNodePanel: ActiveNodePanel | undefined
  addMenu: CanvasAddMenuState | undefined
  addMenuPreviewLine: CanvasAddMenuPreviewLineState | undefined
  advancedOpenByComposerId: Record<string, boolean>
  composerDraft: ComposerDraftState
  // The node whose task-history rail is currently open, if any. Local UI only — not collaborative.
  historyPanelNodeId: string | undefined
  mediaGalleryOpen: boolean
  hoveredEdgeId: string | undefined
  lastMediaTaskByKind: Partial<Record<TaskKind, NodeTaskFormValue>>
  selectedSlotByComposerId: Record<string, MediaSlotName | undefined>
  selectedNodeIds: string[]
  focusedSectionNodeId: string | undefined
  /**
   * The host pins the isolation instead of the user: the series studio's
   * asset and shot-video stages *are* their section, so there is nothing
   * to step back out to and the canvas hides its exit affordances.
   */
  sectionFocusPinned: boolean
}

interface CanvasUiActions {
  rememberVideoInputMode(mode: VideoInput['mode']): void
  setDraftVideoInput(binding: VideoInput): void
  attachDraftMediaItem(item: NodeMediaSlotItem): void
  applyDraftNodeFormPatch(task: NodeTaskFormValue, mediaSlots: NodeMediaSlots, videoInput?: VideoInput): void
  beginDraftUpload(uploadId: string, slot: MediaSlotName): void
  closeAddMenu(): void
  closeHistoryPanel(): void
  closeMediaGallery(): void
  closeNodePanel(): void
  completeDraftUpload(uploadId: string, item?: NodeMediaSlotItem | undefined): void
  failDraftUpload(uploadId: string, message: string): void
  openAddMenu(state: CanvasAddMenuState, previewLine?: CanvasAddMenuPreviewLineState | undefined): void
  openNodePanel(nodeId: string, panel: NodePanelType): void
  resetComposerDraft(): void
  resetCanvasSession(): void
  rememberMediaTask(task: NodeTaskFormValue): void
  selectNodeIds(ids: readonly string[]): void
  setHoveredEdgeId(edgeId: string | undefined): void
  setDraftError(error: string | undefined): void
  setDraftExpanded(expanded: boolean): void
  setDraftFromNode(node: MediaGenerationCanvasNode): void
  setDraftMediaSlots(slots: NodeMediaSlots): void
  setDraftTask(task: NodeTaskFormValue): void
  setComposerAdvancedOpen(composerId: string, open: boolean): void
  setComposerSelectedSlot(composerId: string, slot: MediaSlotName | undefined): void
  toggleHistoryPanel(nodeId: string): void
  openMediaGallery(): void
  enterSectionFocus(nodeId: string, options?: { pinned?: boolean }): void
  exitSectionFocus(): void
}

type CanvasUiStore = CanvasUiState & CanvasUiActions

const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

const cloneMediaSlots = (mediaSlots: NodeMediaSlots | undefined): NodeMediaSlots =>
  structuredClone(mediaSlots ?? {})

const createDefaultComposerDraft = (): ComposerDraftState => ({
  expanded: false,
  mediaSlots: {},
  task: defaultFormValueForKind('image_generation', {}),
  uploads: {},
})

const cloneTask = (task: NodeTaskFormValue): NodeTaskFormValue => ({
  ...task,
  params: { ...task.params },
})

let suppressDeselectDraftSnapshot = false

const normalizeDraftMediaSlots = (
  nodeType: NodeTaskFormValue['kind'],
  mediaSlots: NodeMediaSlots,
  task?: NodeTaskFormValue | undefined,
): NodeMediaSlots => {
  const spec = task
    ? resolveClientModel({ kind: task.kind, model: task.model, provider: task.provider })
    : undefined
  const compatibleSlots = normalizeMediaSlotsForNodeType(nodeType, cloneMediaSlots(mediaSlots), nodeType === 'video_generation' ? undefined : spec?.mediaCapabilities)
  const nextSlots: NodeMediaSlots = {}
  for (const [slot, items] of Object.entries(compatibleSlots) as Array<[MediaSlotName, NodeMediaSlotItem[]]>) {
    const mediaObjectItems = items.filter((item) => {
      if (item.source.type === 'media_object') {
        return true
      }
      if (import.meta.env.DEV) {
        throw new Error(`composerDraft.mediaSlots may only contain media_object sources, got ${item.source.type}`)
      }
      return false
    })
    if (mediaObjectItems.length > 0) {
      nextSlots[slot] = normalizeSlotOrder(mediaObjectItems)
    }
  }
  return nextSlots
}

export const useCanvasUiStore = create<CanvasUiStore>()(subscribeWithSelector((set) => ({
  lastVideoInputMode: undefined,
  rememberVideoInputMode: (mode) => set({ lastVideoInputMode: mode }),
  setDraftVideoInput: (videoInput) => set(state => ({ composerDraft: { ...state.composerDraft, videoInput } })),
  attachDraftMediaItem: (item) => set(state => {
    const draft = state.composerDraft
    if (draft.task.kind !== 'video_generation') return { composerDraft: { ...draft, mediaSlots: { ...draft.mediaSlots,
      [item.slot]: assignSlotOrder([...(draft.mediaSlots[item.slot] ?? []), item]) } } }
    const attached = attachVideoMediaItem(draft.mediaSlots, draft.videoInput ?? defaultVideoInput(draft.mediaSlots, resolveClientModel(draft.task)?.mediaCapabilities, state.lastVideoInputMode), item)
    return { composerDraft: { ...draft, ...attached } }
  }),
  activeNodePanel: undefined,
  addMenu: undefined,
  addMenuPreviewLine: undefined,
  advancedOpenByComposerId: {},
  composerDraft: createDefaultComposerDraft(),
  historyPanelNodeId: undefined,
  mediaGalleryOpen: false,
  hoveredEdgeId: undefined,
  lastMediaTaskByKind: {},
  selectedSlotByComposerId: {},
  applyDraftNodeFormPatch: (task, slots, videoInput) =>
    set((state) => {
      const nextTask = cloneTask(task)
      const mediaSlots = normalizeDraftMediaSlots(nextTask.kind, slots, nextTask)
      return {
        composerDraft: {
          ...state.composerDraft,
          error: undefined,
          mediaSlots,
          videoInput: videoInput ?? state.composerDraft.videoInput,
          task: nextTask,
        },
        lastMediaTaskByKind: {
          ...state.lastMediaTaskByKind,
          [nextTask.kind]: cloneTask(nextTask),
        },
      }
    }),
  beginDraftUpload: (uploadId, slot) =>
    set((state) => ({
      composerDraft: {
        ...state.composerDraft,
        error: undefined,
        uploads: {
          ...state.composerDraft.uploads,
          [uploadId]: { slot, status: 'uploading' },
        },
      },
    })),
  closeAddMenu: () => set({ addMenu: undefined, addMenuPreviewLine: undefined }),
  closeHistoryPanel: () => set({ historyPanelNodeId: undefined }),
  closeMediaGallery: () => set({ mediaGalleryOpen: false }),
  openMediaGallery: () => set({ mediaGalleryOpen: true }),
  closeNodePanel: () => set({ activeNodePanel: undefined }),
  completeDraftUpload: (uploadId, item) =>
    set((state) => ({
      composerDraft: completeUpload(state.composerDraft, uploadId, item),
    })),
  failDraftUpload: (uploadId, message) =>
    set((state) => {
      const entry = state.composerDraft.uploads[uploadId]
      if (!entry) {
        return {
          composerDraft: {
            ...state.composerDraft,
            error: message,
          },
        }
      }
      return {
        composerDraft: {
          ...state.composerDraft,
          error: message,
          uploads: {
            ...state.composerDraft.uploads,
            [uploadId]: {
              ...entry,
              errorMessage: message,
              status: 'error',
            },
          },
        },
      }
    }),
  openAddMenu: (state, previewLine) => set({
    activeNodePanel: undefined,
    addMenu: state,
    addMenuPreviewLine: previewLine,
  }),
  openNodePanel: (nodeId, panel) => set({
    activeNodePanel: { nodeId, panel },
    addMenu: undefined,
    addMenuPreviewLine: undefined,
  }),
  resetComposerDraft: () => set({ composerDraft: createDefaultComposerDraft() }),
  rememberMediaTask: (task) =>
    set((state) => ({
      lastMediaTaskByKind: {
        ...state.lastMediaTaskByKind,
        [task.kind]: cloneTask(task),
      },
    })),
  resetCanvasSession: () => {
    suppressDeselectDraftSnapshot = true
    try {
      set({
        activeNodePanel: undefined,
        addMenu: undefined,
        addMenuPreviewLine: undefined,
        advancedOpenByComposerId: {},
        composerDraft: createDefaultComposerDraft(),
        historyPanelNodeId: undefined,
        mediaGalleryOpen: false,
        hoveredEdgeId: undefined,
        // A recent edit only carries over within one canvas; opening
        // another lets that canvas's own defaults apply.
        lastMediaTaskByKind: {},
        lastVideoInputMode: undefined,
        selectedNodeIds: [],
        focusedSectionNodeId: undefined,
        sectionFocusPinned: false,
        selectedSlotByComposerId: {},
      })
    } finally {
      suppressDeselectDraftSnapshot = false
    }
  },
  selectedNodeIds: [],
  focusedSectionNodeId: undefined,
  sectionFocusPinned: false,
  selectNodeIds: (ids) =>
    set((state) => {
      const selectedNodeIds = sameIds(state.selectedNodeIds, ids) ? state.selectedNodeIds : [...ids]
      const activeNodePanel = ids.length === 1 && state.activeNodePanel?.nodeId === ids[0]
        ? state.activeNodePanel
        : undefined
      if (selectedNodeIds === state.selectedNodeIds && activeNodePanel === state.activeNodePanel) {
        return state
      }
      return { activeNodePanel, selectedNodeIds }
    }),
  setHoveredEdgeId: (edgeId) =>
    set((state) => state.hoveredEdgeId === edgeId ? state : { hoveredEdgeId: edgeId }),
  setDraftError: (error) =>
    set((state) => ({
      composerDraft: {
        ...state.composerDraft,
        ...(error ? { error } : { error: undefined }),
      },
    })),
  setDraftExpanded: (expanded) =>
    set((state) =>
      state.composerDraft.expanded === expanded
        ? state
        : { composerDraft: { ...state.composerDraft, expanded } },
    ),
  setDraftFromNode: (node) =>
    set((state) => {
      const task = node.data.config.task
        ? taskToFormValue(node.data.config.task)
        : defaultFormValueForKind(node.data.nodeType, {})
      return {
        composerDraft: {
          expanded: false,
          // Node-owned media stay on their node. Only the mode preference carries over.
          videoInput: node.data.nodeType === 'video_generation' && node.data.config.videoInput ? { mode: node.data.config.videoInput.mode } : undefined,
          mediaSlots: {},
          task,
          uploads: {},
        },
        lastMediaTaskByKind: {
          ...state.lastMediaTaskByKind,
          [task.kind]: cloneTask(task),
        },
      }
    }),
  setDraftMediaSlots: (slots) =>
    set((state) => {
      const nextSlots = normalizeDraftMediaSlots(state.composerDraft.task.kind, slots, state.composerDraft.task)
      return {
        composerDraft: {
          ...state.composerDraft,
          error: undefined,
          mediaSlots: nextSlots,
        },
      }
    }),
  setDraftTask: (task) =>
    set((state) => {
      const nextTask = cloneTask(task)
      const mediaSlots = normalizeDraftMediaSlots(nextTask.kind, state.composerDraft.mediaSlots, nextTask)
      return {
        composerDraft: {
          ...state.composerDraft,
          error: undefined,
          mediaSlots,
          task: nextTask,
        },
        lastMediaTaskByKind: {
          ...state.lastMediaTaskByKind,
          [nextTask.kind]: cloneTask(nextTask),
        },
      }
    }),
  setComposerAdvancedOpen: (composerId, open) =>
    set((state) => {
      if (state.advancedOpenByComposerId[composerId] === open) {
        return state
      }
      return {
        advancedOpenByComposerId: {
          ...state.advancedOpenByComposerId,
          [composerId]: open,
        },
      }
    }),
  setComposerSelectedSlot: (composerId, slot) =>
    set((state) => {
      if (state.selectedSlotByComposerId[composerId] === slot) {
        return state
      }
      return {
        selectedSlotByComposerId: {
          ...state.selectedSlotByComposerId,
          [composerId]: slot,
        },
      }
    }),
  toggleHistoryPanel: (nodeId) =>
    set((state) => ({ historyPanelNodeId: state.historyPanelNodeId === nodeId ? undefined : nodeId })),
  enterSectionFocus: (nodeId, options) =>
    set({ focusedSectionNodeId: nodeId, sectionFocusPinned: options?.pinned === true }),
  exitSectionFocus: () => set({ focusedSectionNodeId: undefined, sectionFocusPinned: false }),
})))

export const getCanvasUiSnapshot = () => useCanvasUiStore.getState()

const completeUpload = (
  draft: ComposerDraftState,
  uploadId: string,
  item: NodeMediaSlotItem | undefined,
): ComposerDraftState => {
  const { [uploadId]: _completed, ...uploads } = draft.uploads
  if (!item) {
    return {
      ...draft,
      error: undefined,
      uploads,
    }
  }
  const currentItems = normalizeSlotOrder(draft.mediaSlots[item.slot] ?? [])
  const insertIndex = Math.min(Math.max(item.order, 0), currentItems.length)
  const mediaSlots = {
    ...draft.mediaSlots,
    [item.slot]: assignSlotOrder([
      ...currentItems.slice(0, insertIndex),
      item,
      ...currentItems.slice(insertIndex),
    ]),
  }
  const normalizedSlots = normalizeDraftMediaSlots(draft.task.kind, mediaSlots)
  return {
    ...draft,
    error: undefined,
    mediaSlots: normalizedSlots,
    uploads,
  }
}

useCanvasUiStore.subscribe(
  (state) => state.selectedNodeIds,
  (nextIds, previousIds) => {
    if (suppressDeselectDraftSnapshot) {
      return
    }
    if (previousIds.length === 1 && nextIds.length === 0) {
      const previousNodeId = previousIds[0]
      const node = useCanvasStore.getState().nodes.find((candidate) => candidate.id === previousNodeId)
      if (isMediaGenerationNode(node)) {
        useCanvasUiStore.getState().setDraftFromNode(node)
      }
    }
  },
)
