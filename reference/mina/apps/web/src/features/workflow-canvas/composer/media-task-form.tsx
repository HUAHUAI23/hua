/** 管理媒体节点表单状态、持久化提交与 AI 提案应用后的字段反馈。 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { DeepKeys } from '@tanstack/react-form'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { NodeFormChange } from '@mina/contracts/modules/canvas/node-form-revise'

import { effectiveNodeMediaSlots, effectiveVideoMediaSlots, storedMediaItem, videoImageItems } from '@mina/contracts/modules/media/video-input'
import { bindVideoFrame, changeVideoInputMode, defaultVideoInput } from '../domain/video-input-policy'
import { addSlotItemToNode } from '../sync/yjs/media-slot-commands'
import type { VideoGenerationCanvasNode } from '../domain/canvas-node-types'

import { pasteCarriesOnlyFile, usePasteFile } from '../../../lib/use-paste-file'
import { useMessages } from '../../../app/i18n-provider'
import { uploadMediaObject } from '../api/media-mutations'
import type { MediaGenerationCanvasNode } from '../domain/canvas-node-types'
import { continuationsOf } from '../domain/continuation'
import {
  defaultMediaSlotForNodeType,
  isMediaSlotAllowedForNodeType,
  mediaSlotsForNodeType,
  normalizeMediaSlotsForNodeType,
} from '../domain/media-slot-policy'
import { useNodeTaskAppForm, type NodeTaskFormApi } from '../forms/form-context'
import {
  defaultFormValueForKind,
  formValuesEqual,
  formValueWithCompatibleModel,
  tasksEqual,
} from '../forms/model-compatibility'
import { formValueToTask, taskToFormValue, type NodeTaskFormValue } from '../forms/model-form-utils'
import { resolveClientModel } from '../forms/registry/client-model-registry'
import { createNodeTaskValidators } from '../forms/validation'
import { useAvailableModelKeys } from '../forms/api/use-available-model-keys'
import { useCanvasStore } from '../store/canvas-store'
import type { ComposerDraftState } from '../store/canvas-ui-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'
import { assignSlotOrder, normalizeSlotOrder } from '../utils/media-slots'
import { registerLiveForm, type LiveFormKey } from '../assistant/live-form-registry'
import { AssetSelectionError, canAttachAssetChoices, type CanvasAssetChoice } from '../assets/asset-picker-model'
import { canEditActiveCanvas } from '../store/canvas-permissions-store'

export type MediaTaskFormTarget =
  | { kind: 'node'; node: MediaGenerationCanvasNode; onRun(also?: readonly string[]): void }
  | { kind: 'draft'; draft: ComposerDraftState; onSubmitDraft(snapshot: ComposerDraftState): Promise<void> }

type MediaTaskFormProviderProps = MediaTaskFormTarget & {
  /** The paste/drop boundary is a real layout element inside bounded surfaces. */
  className?: string | undefined
  children(props: MediaTaskFormRenderProps): ReactNode
}

export interface MediaTaskFormRenderProps {
  commitTask(value: NodeTaskFormValue): void
  composerId: string
  form: NodeTaskFormApi
  mediaSlots: NodeMediaSlots
  videoInput?: {
    binding: VideoInput
    retainedSlots: NodeMediaSlots
    setMode(mode: VideoInput['mode']): void
    setFrame(slot: 'firstFrame' | 'lastFrame', itemId: string): void
  } | undefined
  mediaActions: {
    onAddAssets(slot: MediaSlotName, choices: CanvasAssetChoice[]): void
    onAddUpload(slot: MediaSlotName, file: File, options?: { position?: 'end' | 'start' }): void
    onChange(item: NodeMediaSlotItem): void
    onRemove(slot: MediaSlotName, slotItemId: string): void
    onReplaceUpload(slot: MediaSlotName, slotItemId: string, file: File): void
    onReorder(slot: MediaSlotName, orderedIds: string[]): void
    uploading?: boolean | undefined
  }
  nodeType: MediaGenerationCanvasNode['data']['nodeType']
  /** The video nodes that continue this one (docs/design/agent-plaza/38), and running this one together with them. */
  continuations?: { titles: string[]; run(): void } | undefined
  revisionHighlight?: {
    fields: Array<'media' | 'model' | 'param' | 'prompt'>
    token: string
  } | undefined
}

const MediaTaskFormContext = createContext<MediaTaskFormRenderProps | undefined>(undefined)

export const useMediaTaskForm = (): MediaTaskFormRenderProps => {
  const value = useContext(MediaTaskFormContext)
  if (!value) {
    throw new Error('useMediaTaskForm must be used inside MediaTaskFormProvider')
  }
  return value
}

const emptyMediaSlots = {}

const createSlotItem = (slot: MediaSlotName, mediaObjectId: string, order: number): NodeMediaSlotItem => ({
  id: `slot_item_${crypto.randomUUID()}`,
  order,
  required: true,
  slot,
  source: { type: 'media_object', mediaObjectId },
})

const cloneTaskValue = (value: NodeTaskFormValue): NodeTaskFormValue => ({
  ...value,
  params: { ...value.params },
})

const cloneMediaSlots = (slots: NodeMediaSlots): NodeMediaSlots => structuredClone(slots)

const useRevisionHighlight = () => {
  const [highlight, setHighlight] = useState<MediaTaskFormRenderProps['revisionHighlight']>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const show = (changes: readonly NodeFormChange[]) => {
    const token = crypto.randomUUID()
    const fields = [...new Set(changes.map((change) =>
      change.field === 'media_add' ? 'media' as const : change.field))]
    setHighlight({ fields, token })
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setHighlight((current) => current?.token === token ? undefined : current)
    }, 1_600)
  }
  return { highlight, show }
}

const writeFormValue = (form: NodeTaskFormApi, value: NodeTaskFormValue): void => {
  for (const key of ['prompt', 'kind', 'provider', 'model', 'params'] as const) {
    form.setFieldValue(key as DeepKeys<NodeTaskFormValue>, value[key], {
      dontRunListeners: true,
      dontUpdateMeta: true,
      dontValidate: true,
    })
  }
  void form.validate('change')
}

/** Let the assistant read this form's latest values and write accepted proposals into it. */
const useLiveFormRegistration = (
  key: LiveFormKey,
  form: NodeTaskFormApi,
  flash: (changes: readonly NodeFormChange[]) => void,
) => {
  const flashRef = useRef(flash)
  flashRef.current = flash
  useEffect(() => registerLiveForm(key, {
    flash: changes => flashRef.current(changes),
    subscribe: listener => {
      const subscription: unknown = form.store.subscribe(() => listener())
      return () => {
        if (typeof subscription === 'function') subscription()
        else (subscription as { unsubscribe(): void }).unsubscribe()
      }
    },
    values: () => form.state.values,
    write: value => writeFormValue(form, value),
  }), [form, key])
}

const taskMediaCapabilities = (task: Pick<TaskDraftConfig, 'kind' | 'model' | 'provider'> | undefined) =>
  task ? resolveClientModel({ kind: task.kind, model: task.model, provider: task.provider })?.mediaCapabilities : undefined

const itemWithMediaObject = (item: NodeMediaSlotItem, mediaObjectId: string): NodeMediaSlotItem => ({
  ...item,
  source: { type: 'media_object', mediaObjectId },
})

const addSlotItemToSlots = (
  slots: NodeMediaSlots,
  item: NodeMediaSlotItem,
  position: 'end' | 'start',
): NodeMediaSlots => {
  const currentItems = normalizeSlotOrder(slots[item.slot] ?? [])
  const insertIndex = position === 'start' ? 0 : currentItems.length
  return {
    ...slots,
    [item.slot]: assignSlotOrder([
      ...currentItems.slice(0, insertIndex),
      { ...item, order: insertIndex },
      ...currentItems.slice(insertIndex),
    ]),
  }
}

const changeSlotItemInSlots = (
  slots: NodeMediaSlots,
  item: NodeMediaSlotItem,
): NodeMediaSlots => ({
  ...slots,
  [item.slot]: normalizeSlotOrder((slots[item.slot] ?? []).map((candidate) => (candidate.id === item.id ? item : candidate))),
})

const removeSlotItemFromSlots = (
  slots: NodeMediaSlots,
  slot: MediaSlotName,
  slotItemId: string,
): NodeMediaSlots => ({
  ...slots,
  [slot]: normalizeSlotOrder((slots[slot] ?? []).filter((item) => item.id !== slotItemId)),
})

const reorderSlotItemsInSlots = (
  slots: NodeMediaSlots,
  slot: MediaSlotName,
  orderedIds: readonly string[],
): NodeMediaSlots => {
  const currentItems = normalizeSlotOrder(slots[slot] ?? [])
  const itemsById = new Map(currentItems.map((item) => [item.id, item]))
  const orderedItems = orderedIds
    .map((id) => itemsById.get(id))
    .filter((item): item is NodeMediaSlotItem => Boolean(item))
  const orderedSet = new Set(orderedIds)
  return {
    ...slots,
    [slot]: assignSlotOrder([...orderedItems, ...currentItems.filter((item) => !orderedSet.has(item.id))]),
  }
}

const replaceSlotItemMediaObjectInSlots = (
  slots: NodeMediaSlots,
  slot: MediaSlotName,
  slotItemId: string,
  mediaObjectId: string,
): NodeMediaSlots => ({
  ...slots,
  [slot]: normalizeSlotOrder(
    (slots[slot] ?? []).map((item) => (item.id === slotItemId ? itemWithMediaObject(item, mediaObjectId) : item)),
  ),
})

interface MediaSlotsBinding {
  addUpload(slot: MediaSlotName, file: File, options?: { position?: 'end' | 'start' }): void
  actions: MediaTaskFormRenderProps['mediaActions']
}

export function MediaTaskFormProvider(props: MediaTaskFormProviderProps) {
  return props.kind === 'node'
    ? <NodeTargetProvider {...props} />
    : <DraftTargetProvider {...props} />
}

function NodeTargetProvider({
  children,
  className,
  node,
  onRun,
}: Extract<MediaTaskFormProviderProps, { kind: 'node' }>) {
  const m = useMessages()
  const [uploading, setUploading] = useState(false)
  const revision = useRevisionHighlight()
  const setNodeTaskConfig = useCanvasStore((state) => state.setNodeTaskConfig)
  const setNodeTaskPrompt = useCanvasStore((state) => state.setNodeTaskPrompt)
  const rememberMediaTask = useCanvasUiStore((state) => state.rememberMediaTask)
  const runAlsoRef = useRef<readonly string[] | undefined>(undefined)
  // One string, so the provider re-renders only when the chain itself changes.
  const continuationKey = useCanvasStore((state) => node.data.nodeType === 'video_generation'
    ? continuationsOf(state.nodes, node.id).map(entry => `${entry.id}\u0000${entry.data.title}`).join('\u0001') : '')
  const availableModelKeys = useAvailableModelKeys()

  const mediaSlots = useMemo(() => effectiveNodeMediaSlots(node.data, taskMediaCapabilities(node.data.config.task)), [node.data])
  const task = node.data.config.task
  const defaultValues = useMemo(
    () => (task
      ? node.data.nodeType === 'video_generation' && node.data.config.videoInput ? taskToFormValue(task) : formValueWithCompatibleModel(taskToFormValue(task), mediaSlots, m, availableModelKeys)
      : defaultFormValueForKind(node.data.nodeType, mediaSlots, m, availableModelKeys)),
    [availableModelKeys, m, mediaSlots, node.data.nodeType, task],
  )
  const nodeTaskValidators = useMemo(() => createNodeTaskValidators(m), [m])
  const form = useNodeTaskAppForm({
    defaultValues,
    formId: `node-task:${node.id}`,
    listeners: {
      onChangeDebounceMs: 200,
      onChange: ({ formApi }) => {
        const nextTask = formValueToTask(formApi.state.values)
        if (task && tasksEqual(task, nextTask)) {
          return
        }
        if (
          task &&
          task.kind === nextTask.kind &&
          task.provider === nextTask.provider &&
          task.model === nextTask.model &&
          task.prompt !== nextTask.prompt &&
          tasksEqual({ ...task, prompt: nextTask.prompt }, nextTask)
        ) {
          setNodeTaskPrompt(node.id, nextTask.prompt)
          rememberMediaTask(taskToFormValue(nextTask))
          return
        }
        setNodeTaskConfig(node.id, nextTask)
        rememberMediaTask(taskToFormValue(nextTask))
      },
    },
    validators: nodeTaskValidators,
    onSubmit: ({ value }) => {
      const nextTask = formValueToTask(value)
      if (!task || !tasksEqual(task, nextTask)) {
        setNodeTaskConfig(node.id, nextTask)
        rememberMediaTask(taskToFormValue(nextTask))
      }
      const also = runAlsoRef.current
      runAlsoRef.current = undefined
      onRun(also)
    },
  })
  useApplyCompatibleFormValue(form, mediaSlots, m, availableModelKeys, node.data.nodeType === 'video_generation' && Boolean(node.data.config.videoInput))
  // 远端协作编辑改变节点任务时重新播种表单。TanStack Form 会保留挂载时的值，
  // 若不重置，已打开的配置栏无法反映其他协作者的修改。tasksEqual 会跳过本地回声，
  // 因此只有真正的外部变更才触发重置。
  useEffect(() => {
    if (!task) {
      return
    }
    if (!tasksEqual(formValueToTask(form.state.values), task)) {
      form.reset(defaultValues)
    }
    // defaultValues 与 form 源自 task，需要依赖 task 才能响应远端编辑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task])

  const binding = useNodeMediaSlotsBinding(node, setUploading, uploading, form)
  const commitTask = (value: NodeTaskFormValue) => {
    const nextTask = formValueToTask(value)
    if (!task || !tasksEqual(task, nextTask)) {
      setNodeTaskConfig(node.id, nextTask)
      rememberMediaTask(taskToFormValue(nextTask))
    }
  }

  useLiveFormRegistration(`node:${node.id}`, form, revision.show)

  const value: MediaTaskFormRenderProps = {
    commitTask,
    composerId: `node:${node.id}`,
    form,
    mediaActions: binding.actions,
    mediaSlots,
    videoInput: node.data.nodeType === 'video_generation' ? {
      binding: node.data.config.videoInput ?? defaultVideoInput(node.data.mediaSlots ?? {}, taskMediaCapabilities(task)),
      retainedSlots: node.data.mediaSlots ?? {},
      setMode: mode => {
        useCanvasStore.getState().setVideoInputMode(node.id, mode)
        useCanvasUiStore.getState().rememberVideoInputMode(mode)
      },
      setFrame: (slot, itemId) => useCanvasStore.getState().setVideoFrame(node.id, slot, itemId),
    } : undefined,
    nodeType: node.data.nodeType,
    ...(continuationKey ? { continuations: {
      titles: continuationKey.split('\u0001').map(entry => entry.split('\u0000')[1] ?? ''),
      run: () => {
        runAlsoRef.current = continuationKey.split('\u0001').map(entry => entry.split('\u0000')[0]!)
        void form.handleSubmit()
      },
    } } : {}),
    revisionHighlight: revision.highlight,
  }

  return (
    <MediaTaskFormContext.Provider value={value}>
      <MediaTaskPasteTarget className={className} nodeType={node.data.nodeType} onAddUpload={binding.addUpload}>
        {children(value)}
      </MediaTaskPasteTarget>
    </MediaTaskFormContext.Provider>
  )
}

function useNodeMediaSlotsBinding(
  node: MediaGenerationCanvasNode,
  setUploading: (uploading: boolean) => void,
  uploading: boolean,
  form: NodeTaskFormApi,
): MediaSlotsBinding {
  const m = useMessages()
  const nodeId = node.id
  const addSlotItem = useCanvasStore((state) => state.addSlotItem)
  const removeSlotItem = useCanvasStore((state) => state.removeSlotItem)
  const reorderSlotItems = useCanvasStore((state) => state.reorderSlotItems)
  const replaceSlotItemMediaObject = useCanvasStore((state) => state.replaceSlotItemMediaObject)
  const updateSlotItem = useCanvasStore((state) => state.updateSlotItem)

  const uploadAndAttach = async (
    input:
      | { file: File; kind: 'add'; position: 'end' | 'start'; slot: MediaSlotName }
      | { file: File; kind: 'replace'; slot: MediaSlotName; slotItemId: string },
  ) => {
    const descriptor = mediaSlotsForNodeType(node.data.nodeType).find(value => value.slot === input.slot)
    if (!descriptor || !input.file.type.startsWith(`${descriptor.kind}/`)) {
      toast.error(m.workflow_canvas_error_media_slot_incompatible())
      return
    }
    setUploading(true)
    try {
      const response = await uploadMediaObject(input.file, { workflowId: useCanvasStore.getState().hydratedWorkflowId ?? undefined })
      if (input.kind === 'add') {
        addSlotItem(
          nodeId,
          createSlotItem(
            input.slot,
            response.item.id,
            input.position === 'start' ? 0 : Number.MAX_SAFE_INTEGER,
          ),
        )
        return
      }
      replaceSlotItemMediaObject(nodeId, input.slot, input.slotItemId, response.item.id)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : m.workflow_canvas_error_attach_media())
    } finally {
      setUploading(false)
    }
  }

  const addUpload: MediaSlotsBinding['addUpload'] = (slot, file, options) => {
    void uploadAndAttach({ file, kind: 'add', position: options?.position ?? 'start', slot })
  }

  return {
    addUpload,
    actions: {
      onAddAssets: (slot, choices) => {
        const current = useCanvasStore.getState().nodes.find((candidate) => candidate.id === nodeId)
        if (!canEditActiveCanvas() || !current || (current.data.nodeType !== 'image_generation' && current.data.nodeType !== 'video_generation')) {
          throw new AssetSelectionError(m.canvas_assets_target_changed())
        }
        const descriptor = mediaSlotsForNodeType(current.data.nodeType, taskMediaCapabilities(current.data.config.task), m)
          .find((candidate) => candidate.slot === slot)
        if (current.data.nodeType === 'video_generation') {
          if (!descriptor || !canAttachAssetChoices(choices, [], descriptor.kind)) throw new AssetSelectionError(m.canvas_assets_target_changed())
          useCanvasStore.getState().updateNodeById(nodeId, target => {
            for (const choice of choices) addSlotItemToNode(target, createSlotItem(slot, choice.mediaObjectId, Number.MAX_SAFE_INTEGER))
            return target
          })
          return
        }
        if (!descriptor || !canAttachAssetChoices(choices, current.data.mediaSlots?.[slot] ?? [], descriptor.kind, descriptor.maxItems)) {
          throw new AssetSelectionError(m.canvas_assets_target_changed())
        }
        // Commit the whole selection once. Individual commands read the projected
        // snapshot, which can lag behind the Yjs document until the next frame.
        const nextSlots = choices.reduce((slots, choice) => addSlotItemToSlots(slots, createSlotItem(slot, choice.mediaObjectId, 0), 'end'), cloneMediaSlots(current.data.mediaSlots ?? {}))
        useCanvasStore.getState().applyNodeFormPatch(nodeId, current.data.config.task ?? formValueToTask(form.state.values), nextSlots)
      },
      onAddUpload: addUpload,
      onChange: (item) => updateSlotItem(nodeId, item),
      onRemove: (slot, slotItemId) => removeSlotItem(nodeId, slot, slotItemId),
      onReorder: (slot, orderedIds) => reorderSlotItems(nodeId, slot, orderedIds),
      onReplaceUpload: (slot, slotItemId, file) => {
        void uploadAndAttach({ file, kind: 'replace', slot, slotItemId })
      },
      uploading,
    },
  }
}

const draftAsVideoNode = (draft: ComposerDraftState): VideoGenerationCanvasNode => ({
  id: 'draft', type: 'video_generation', position: { x: 0, y: 0 },
  data: { nodeType: 'video_generation', title: '', mediaSlots: draft.mediaSlots,
    config: { task: formValueToTask(draft.task), videoInput: draft.videoInput } },
})

function DraftTargetProvider({
  children,
  className,
  draft,
  onSubmitDraft,
}: Extract<MediaTaskFormProviderProps, { kind: 'draft' }>) {
  const m = useMessages()
  const revision = useRevisionHighlight()
  const setDraftTask = useCanvasUiStore((state) => state.setDraftTask)
  const availableModelKeys = useAvailableModelKeys()

  const mediaSlots = useMemo(() => draft.task.kind === 'video_generation'
    ? effectiveVideoMediaSlots(draft.mediaSlots, draft.videoInput, taskMediaCapabilities(draft.task)) : draft.mediaSlots ?? emptyMediaSlots, [draft.mediaSlots, draft.task, draft.videoInput])
  const defaultValues = useMemo(
    () => draft.task.kind === 'video_generation' && draft.videoInput ? draft.task : formValueWithCompatibleModel(draft.task, mediaSlots, m, availableModelKeys),
    [availableModelKeys, draft.task, m, mediaSlots],
  )
  const nodeTaskValidators = useMemo(() => createNodeTaskValidators(m), [m])
  const form = useNodeTaskAppForm({
    defaultValues,
    formId: 'node-task:draft',
    listeners: {
      onChangeDebounceMs: 200,
      onChange: ({ formApi }) => {
        setDraftTask(cloneTaskValue(formApi.state.values))
      },
    },
    validators: nodeTaskValidators,
    onSubmit: async ({ value }) => {
      const nextTask = cloneTaskValue(value)
      setDraftTask(nextTask)
      await onSubmitDraft({
        ...useCanvasUiStore.getState().composerDraft,
        mediaSlots: cloneMediaSlots(useCanvasUiStore.getState().composerDraft.mediaSlots),
        task: nextTask,
      })
    },
  })
  useApplyCompatibleFormValue(form, mediaSlots, m, availableModelKeys, draft.task.kind === 'video_generation' && Boolean(draft.videoInput))
  const binding = useDraftMediaSlotsBinding(draft)
  const commitTask = (value: NodeTaskFormValue) => {
    setDraftTask(cloneTaskValue(value))
  }

  useLiveFormRegistration('draft', form, revision.show)

  const value: MediaTaskFormRenderProps = {
    commitTask,
    composerId: 'draft',
    form,
    mediaActions: binding.actions,
    mediaSlots,
    videoInput: draft.task.kind === 'video_generation' ? {
      binding: draft.videoInput ?? defaultVideoInput(draft.mediaSlots, taskMediaCapabilities(draft.task), useCanvasUiStore.getState().lastVideoInputMode),
      retainedSlots: draft.mediaSlots,
      setMode: mode => {
        const current = draftAsVideoNode(useCanvasUiStore.getState().composerDraft)
        if (changeVideoInputMode(current, mode)) {
          useCanvasUiStore.getState().setDraftVideoInput(current.data.config.videoInput!)
          useCanvasUiStore.getState().rememberVideoInputMode(mode)
        }
      },
      setFrame: (slot, itemId) => {
        const current = draftAsVideoNode(useCanvasUiStore.getState().composerDraft)
        if (bindVideoFrame(current, slot, itemId)) useCanvasUiStore.getState().setDraftVideoInput(current.data.config.videoInput!)
      },
    } : undefined,
    nodeType: draft.task.kind,
    revisionHighlight: revision.highlight,
  }

  return (
    <MediaTaskFormContext.Provider value={value}>
      <MediaTaskPasteTarget className={className} nodeType={draft.task.kind} onAddUpload={binding.addUpload}>
        {children(value)}
      </MediaTaskPasteTarget>
    </MediaTaskFormContext.Provider>
  )
}

function useDraftMediaSlotsBinding(draft: ComposerDraftState): MediaSlotsBinding {
  const m = useMessages()
  const beginUpload = useCanvasUiStore((state) => state.beginDraftUpload)
  const completeUpload = useCanvasUiStore((state) => state.completeDraftUpload)
  const failUpload = useCanvasUiStore((state) => state.failDraftUpload)
  const setDraftError = useCanvasUiStore((state) => state.setDraftError)
  const setDraftMediaSlots = useCanvasUiStore((state) => state.setDraftMediaSlots)

  const updateDraftSlots = (task: NodeTaskFormValue, nextSlots: NodeMediaSlots) => {
    setDraftMediaSlots(task.kind === 'video_generation' ? nextSlots : normalizeMediaSlotsForNodeType(task.kind, nextSlots, taskMediaCapabilities(task), m))
  }

  const uploadAndAttach = async (
    input:
      | { file: File; kind: 'add'; position: 'end' | 'start'; slot: MediaSlotName; uploadId: string }
      | { file: File; kind: 'replace'; slot: MediaSlotName; slotItemId: string; uploadId: string },
  ) => {
    const currentDraft = useCanvasUiStore.getState().composerDraft
    const capabilities = taskMediaCapabilities(currentDraft.task)
    const descriptor = mediaSlotsForNodeType(currentDraft.task.kind, undefined, m).find(value => value.slot === input.slot)
    const retainedFrameCandidate = currentDraft.task.kind === 'video_generation' && input.slot === 'referenceImages'
      && (currentDraft.videoInput ?? defaultVideoInput(currentDraft.mediaSlots, capabilities)).mode === 'frames' && (!capabilities || capabilities.firstFrame)
    if (!descriptor || !input.file.type.startsWith(`${descriptor.kind}/`)
      || (!retainedFrameCandidate && !isMediaSlotAllowedForNodeType(currentDraft.task.kind, input.slot, capabilities, m))) {
      setDraftError(m.workflow_canvas_error_media_slot_incompatible())
      return
    }
    beginUpload(input.uploadId, input.slot)
    try {
      const response = await uploadMediaObject(input.file, { workflowId: useCanvasStore.getState().hydratedWorkflowId ?? undefined })
      const latestDraft = useCanvasUiStore.getState().composerDraft
      const latestSlots = cloneMediaSlots(latestDraft.mediaSlots)
      if (input.kind === 'add') {
        if (latestDraft.task.kind === 'video_generation') {
          useCanvasUiStore.getState().attachDraftMediaItem(createSlotItem(input.slot, response.item.id, input.position === 'start' ? 0 : Number.MAX_SAFE_INTEGER))
          completeUpload(input.uploadId)
          return
        }
        const nextSlots = addSlotItemToSlots(
          latestSlots,
          createSlotItem(input.slot, response.item.id, 0),
          input.position,
        )
        updateDraftSlots(latestDraft.task, nextSlots)
        completeUpload(input.uploadId)
        return
      }
      updateDraftSlots(
        latestDraft.task,
        replaceSlotItemMediaObjectInSlots(latestSlots, storedMediaItem(latestSlots, input.slotItemId)?.slot ?? input.slot, input.slotItemId, response.item.id),
      )
      completeUpload(input.uploadId)
    } catch (error) {
      failUpload(input.uploadId, error instanceof Error ? error.message : m.workflow_canvas_error_attach_media())
    }
  }

  const addUpload: MediaSlotsBinding['addUpload'] = (slot, file, options) => {
    void uploadAndAttach({
      file,
      kind: 'add',
      position: options?.position ?? 'start',
      slot,
      uploadId: `upload_${crypto.randomUUID()}`,
    })
  }

  return {
    addUpload,
    actions: {
      onAddAssets: (slot, choices) => {
        const current = useCanvasUiStore.getState().composerDraft
        const descriptor = mediaSlotsForNodeType(current.task.kind, taskMediaCapabilities(current.task), m)
          .find((candidate) => candidate.slot === slot)
        if (current.task.kind === 'video_generation') {
          if (!canEditActiveCanvas() || !descriptor || !canAttachAssetChoices(choices, [], descriptor.kind)) throw new AssetSelectionError(m.canvas_assets_target_changed())
          for (const choice of choices) useCanvasUiStore.getState().attachDraftMediaItem(createSlotItem(slot, choice.mediaObjectId, Number.MAX_SAFE_INTEGER))
          return
        }
        if (!canEditActiveCanvas() || !descriptor || !canAttachAssetChoices(choices, current.mediaSlots[slot] ?? [], descriptor.kind, descriptor.maxItems)) {
          throw new AssetSelectionError(m.canvas_assets_target_changed())
        }
        const nextSlots = choices.reduce((slots, choice) => addSlotItemToSlots(slots, createSlotItem(slot, choice.mediaObjectId, 0), 'end'), cloneMediaSlots(current.mediaSlots))
        updateDraftSlots(current.task, nextSlots)
      },
      onAddUpload: addUpload,
      onChange: (item) => updateDraftSlots(draft.task, changeSlotItemInSlots(draft.mediaSlots, item)),
      onRemove: (slot, slotItemId) => {
        const current = useCanvasUiStore.getState().composerDraft
        updateDraftSlots(current.task, removeSlotItemFromSlots(current.mediaSlots, storedMediaItem(current.mediaSlots, slotItemId)?.slot ?? slot, slotItemId))
      },
      onReorder: (slot, orderedIds) => {
        const current = useCanvasUiStore.getState().composerDraft
        if (current.task.kind === 'video_generation' && slot === 'referenceImages') {
          const binding = current.videoInput ?? defaultVideoInput(current.mediaSlots, taskMediaCapabilities(current.task))
          const ids = videoImageItems(current.mediaSlots, binding).map(item => item.id)
          useCanvasUiStore.getState().setDraftVideoInput({ ...binding, imageOrder: [...new Set([...orderedIds.filter(id => ids.includes(id)), ...ids])] })
        } else updateDraftSlots(current.task, reorderSlotItemsInSlots(current.mediaSlots, slot, orderedIds))
      },
      onReplaceUpload: (slot, slotItemId, file) => {
        void uploadAndAttach({
          file,
          kind: 'replace',
          slot,
          slotItemId,
          uploadId: `upload_${crypto.randomUUID()}`,
        })
      },
      uploading: Object.values(draft.uploads).some((entry) => entry.status === 'uploading'),
    },
  }
}

function useApplyCompatibleFormValue(
  form: NodeTaskFormApi,
  mediaSlots: NodeMediaSlots,
  m: ReturnType<typeof useMessages>,
  availableModelKeys: ReadonlySet<string> | undefined,
  preserveModel = false,
) {
  useEffect(() => {
    if (preserveModel) return
    const currentValue = form.state.values
    const nextValue = formValueWithCompatibleModel(currentValue, mediaSlots, m, availableModelKeys)
    if (formValuesEqual(currentValue, nextValue)) {
      return
    }
    form.setFieldValue('kind' as DeepKeys<NodeTaskFormValue>, nextValue.kind, {
      dontRunListeners: true,
      dontUpdateMeta: true,
      dontValidate: true,
    })
    form.setFieldValue('provider' as DeepKeys<NodeTaskFormValue>, nextValue.provider, {
      dontRunListeners: true,
      dontUpdateMeta: true,
      dontValidate: true,
    })
    form.setFieldValue('model' as DeepKeys<NodeTaskFormValue>, nextValue.model, {
      dontRunListeners: true,
      dontUpdateMeta: true,
      dontValidate: true,
    })
    form.setFieldValue('params' as DeepKeys<NodeTaskFormValue>, nextValue.params, {
      dontRunListeners: true,
      dontUpdateMeta: true,
      dontValidate: true,
    })
    form.setFieldValue('prompt' as DeepKeys<NodeTaskFormValue>, nextValue.prompt, {
      dontRunListeners: true,
      dontUpdateMeta: true,
      dontValidate: true,
    })
    void form.validate('change')
  }, [availableModelKeys, form, m, mediaSlots, preserveModel])
}

const isEditableDropTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && Boolean(target.closest('textarea,input,[contenteditable="true"]'))

const isComposerMedia = (file: File): boolean =>
  file.type.startsWith('image/') || file.type.startsWith('video/') || file.type.startsWith('audio/')

function MediaTaskPasteTarget({
  children,
  className,
  nodeType,
  onAddUpload,
}: {
  children: ReactNode
  className?: string | undefined
  nodeType: MediaGenerationCanvasNode['data']['nodeType']
  onAddUpload(slot: MediaSlotName, file: File, options?: { position?: 'end' | 'start' }): void
}) {
  const m = useMessages()
  const { form, videoInput, mediaSlots, composerId } = useMediaTaskForm()
  const defaultSlot = defaultMediaSlotForNodeType(nodeType, taskMediaCapabilities(form.state.values), m)
  const slotForFile = (file: File): MediaSlotName | undefined => {
    const kind = file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'image'
    const descriptors = mediaSlotsForNodeType(nodeType, taskMediaCapabilities(form.state.values), m).filter(descriptor => descriptor.kind === kind)
    if (!descriptors.length) return undefined
    if (videoInput && kind === 'image') {
      if (videoInput.binding.mode === 'references') return descriptors.find(value => value.slot === 'referenceImages')?.slot
      return descriptors.find(value => (value.slot === 'firstFrame' || value.slot === 'lastFrame') && !mediaSlots[value.slot]?.length)?.slot ?? 'referenceImages'
    }
    const selected = useCanvasUiStore.getState().selectedSlotByComposerId[composerId]
    return descriptors.find(value => value.slot === selected)?.slot ?? descriptors[0]?.slot
  }
  const attachFile = (file: File) => {
    const slot = slotForFile(file)
    if (slot) onAddUpload(slot, file, { position: 'start' })
    else toast.error(m.workflow_canvas_error_media_slot_incompatible())
  }
  const rootRef = useRef<HTMLDivElement>(null)
  // The dock composer owns pastes over the canvas it edits; one inside a dialog owns that dialog.
  usePasteFile({
    areaRef: rootRef,
    enabled: Boolean(defaultSlot),
    accept: isComposerMedia,
    onFile: attachFile,
    extraAreas: () => {
      const root = rootRef.current
      const dialog = root?.closest('[role="dialog"]')
      return dialog ? [dialog] : [root?.closest('[data-context]'), document.querySelector('.react-flow')]
    },
  })

  return (
    <div
      ref={rootRef}
      className={cn('mina-wc-media-task-composer', className)}
      data-mina-canvas-ignore="true"
      onDragOver={(event) => {
        if (isEditableDropTarget(event.target)) {
          return
        }
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onDrop={(event) => {
        if (isEditableDropTarget(event.target)) {
          return
        }
        const file = Array.from(event.dataTransfer.files).find(isComposerMedia)
        if (!file || !defaultSlot) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        attachFile(file)
      }}
      onPaste={(event) => {
        // A screenshot pasted while the prompt is focused is still an image.
        const file = pasteCarriesOnlyFile(event.nativeEvent, isComposerMedia)
        if (!file || !defaultSlot) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        attachFile(file)
      }}
    >
      {children}
    </div>
  )
}
