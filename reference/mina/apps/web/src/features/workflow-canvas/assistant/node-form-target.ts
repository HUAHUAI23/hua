/**
 * A node form as the assistant sees it: the snapshot it sends with a
 * message and the way it applies an accepted proposal. It reads an open
 * form first (latest typing) and the canvas otherwise, so the assistant
 * works for any selected node, whether or not that node's form is open.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { effectiveNodeMediaSlots, effectiveVideoMediaSlots, mergeVideoInputEdits } from '@mina/contracts/modules/media/video-input'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { NodeFormChange, NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import { shotRefOfNode } from '@mina/contracts/modules/canvas/shot-bindings'

import { useMessages } from '../../../app/i18n-provider'
import { applyNodeFormChanges, createNodeFormSnapshot, nodeFormChangeState } from '../composer/node-form-assistant'
import { isMediaGenerationNode, type MediaGenerationCanvasNode } from '../domain/canvas-node-types'
import { useAvailableModelKeys } from '../forms/api/use-available-model-keys'
import { defaultFormValueForKind } from '../forms/model-compatibility'
import { formValueToTask, taskToFormValue, type NodeTaskFormValue } from '../forms/model-form-utils'
import { resolveClientModel } from '../forms/registry/client-model-registry'
import { canEditActiveCanvas } from '../store/canvas-permissions-store'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'
import { liveForm, liveFormKey, liveFormsVersion, subscribeLiveForms, type LiveForm } from './live-form-registry'

export type NodeFormTargetRef = { kind: 'draft' } | { kind: 'node'; nodeId: string }

export interface NodeFormTarget {
  /** The node still exists and is a media generation node (always true for the draft). */
  available: boolean
  /** The snapshot at render time, for proposal states and the context bar. */
  current: NodeFormSnapshot | undefined
  /** A fresh snapshot, read at the moment of sending. */
  snapshot(): NodeFormSnapshot | undefined
  /** Apply all changes or none: false when any no longer applies to the current form. */
  applyChanges(changes: readonly NodeFormChange[]): boolean
}

const mediaCapabilities = (task: Pick<TaskDraftConfig, 'kind' | 'model' | 'provider'> | undefined) =>
  task ? resolveClientModel({ kind: task.kind, model: task.model, provider: task.provider })?.mediaCapabilities : undefined

/** Changes apply together, and only while each still starts from what the form shows. */
export const changesApply = (
  changes: readonly NodeFormChange[],
  values: NodeTaskFormValue,
  mediaSlots: NodeMediaSlots,
): boolean => changes.length > 0 && changes.every(change => nodeFormChangeState(change, values, mediaSlots) === 'pending')

/** The prompt of a node bound to a storyboard shot changes only together with the shot's prose. */
export const changesTouchBoundPrompt = (
  node: MediaGenerationCanvasNode,
  shotBindings: Parameters<typeof shotRefOfNode>[0],
  changes: readonly NodeFormChange[],
): boolean => node.data.nodeType === 'video_generation'
  && shotRefOfNode(shotBindings, node.id)?.role === 'video'
  && changes.some(change => change.field === 'prompt')

interface FormDefaults { m: ReturnType<typeof useMessages>; availableModelKeys: ReadonlySet<string> | undefined }

const nodeValues = (node: MediaGenerationCanvasNode, form: LiveForm | undefined, defaults: FormDefaults): NodeTaskFormValue => {
  if (form) return form.values()
  const task = node.data.config.task
  if (task) return taskToFormValue(task)
  const slots = effectiveNodeMediaSlots(node.data, undefined)
  return defaultFormValueForKind(node.data.nodeType, slots, defaults.m, defaults.availableModelKeys)
}

const nodeSnapshot = (node: MediaGenerationCanvasNode, workflowId: string, defaults: FormDefaults): NodeFormSnapshot => {
  const values = nodeValues(node, liveForm(liveFormKey({ kind: 'node', nodeId: node.id })), defaults)
  return createNodeFormSnapshot({
    mediaSlots: effectiveNodeMediaSlots(node.data, mediaCapabilities(values)),
    nodeId: node.id,
    nodeTitle: node.data.title,
    task: values,
    workflowId,
  })
}

const draftSnapshot = (workflowId: string): NodeFormSnapshot => {
  const draft = useCanvasUiStore.getState().composerDraft
  const values = liveForm('draft')?.values() ?? draft.task
  return createNodeFormSnapshot({
    mediaSlots: effectiveVideoMediaSlots(draft.mediaSlots, draft.videoInput, mediaCapabilities(values)),
    task: values,
    workflowId,
  })
}

const applyToNode = (nodeId: string, changes: readonly NodeFormChange[], defaults: FormDefaults): boolean => {
  const canvas = useCanvasStore.getState()
  const node = canvas.nodes.find(entry => entry.id === nodeId)
  if (!canEditActiveCanvas() || !isMediaGenerationNode(node) || changesTouchBoundPrompt(node, canvas.shotBindings, changes)) return false
  const form = liveForm(liveFormKey({ kind: 'node', nodeId }))
  const values = nodeValues(node, form, defaults)
  const slots = effectiveNodeMediaSlots(node.data, mediaCapabilities(values))
  // Judge and write in one synchronous call: nothing else can change the
  // node in between, so a change judged current is the change written.
  if (!changesApply(changes, values, slots)) return false
  const applied = applyNodeFormChanges(values, slots, changes)
  form?.write(applied.task)
  canvas.applyNodeFormPatch(nodeId, formValueToTask(applied.task), applied.mediaSlots)
  useCanvasUiStore.getState().rememberMediaTask(applied.task)
  form?.flash(changes)
  return true
}

const applyToDraft = (changes: readonly NodeFormChange[]): boolean => {
  if (!canEditActiveCanvas()) return false
  const ui = useCanvasUiStore.getState()
  const draft = ui.composerDraft
  const form = liveForm('draft')
  const values = form?.values() ?? draft.task
  const activeSlots = values.kind === 'video_generation'
    ? effectiveVideoMediaSlots(draft.mediaSlots, draft.videoInput, mediaCapabilities(values))
    : draft.mediaSlots
  if (!changesApply(changes, values, activeSlots)) return false
  const applied = applyNodeFormChanges(values, activeSlots, changes)
  form?.write(applied.task)
  if (values.kind === 'video_generation' && draft.videoInput) {
    const merged = mergeVideoInputEdits(draft.mediaSlots, draft.videoInput, activeSlots, applied.mediaSlots)
    ui.applyDraftNodeFormPatch(applied.task, merged.mediaSlots, merged.videoInput)
  } else ui.applyDraftNodeFormPatch(applied.task, applied.mediaSlots)
  form?.flash(changes)
  return true
}

/** Re-render on any change to the open forms, the target node or the draft. */
const useLiveFormRevision = (ref: NodeFormTargetRef): string => {
  const registry = useSyncExternalStore(subscribeLiveForms, liveFormsVersion)
  const key = liveFormKey(ref)
  const subscribe = useCallback((listener: () => void) => liveForm(key)?.subscribe(listener) ?? (() => {}),
    // The registry version re-subscribes when this target's form opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, registry])
  const read = useCallback(() => {
    const form = liveForm(key)
    return form ? JSON.stringify(form.values()) : ''
  }, [key])
  return `${registry}:${useSyncExternalStore(subscribe, read)}`
}

export const useNodeFormTarget = (ref: NodeFormTargetRef | undefined): NodeFormTarget => {
  const m = useMessages()
  const availableModelKeys = useAvailableModelKeys()
  const workflowId = useCanvasStore(state => state.workflowId)
  const nodeId = ref?.kind === 'node' ? ref.nodeId : undefined
  const node = useCanvasStore(state => nodeId ? state.nodes.find(entry => entry.id === nodeId) : undefined)
  const draft = useCanvasUiStore(state => ref?.kind === 'draft' ? state.composerDraft : undefined)
  const formRevision = useLiveFormRevision(ref ?? { kind: 'draft' })

  return useMemo((): NodeFormTarget => {
    const defaults = { availableModelKeys, m }
    if (!ref) return { applyChanges: () => false, available: false, current: undefined, snapshot: () => undefined }
    if (ref.kind === 'draft') {
      return {
        applyChanges: changes => applyToDraft(changes),
        available: true,
        current: draftSnapshot(workflowId),
        snapshot: () => draftSnapshot(useCanvasStore.getState().workflowId),
      }
    }
    const available = isMediaGenerationNode(node)
    return {
      applyChanges: changes => applyToNode(ref.nodeId, changes, defaults),
      available,
      current: available ? nodeSnapshot(node, workflowId, defaults) : undefined,
      snapshot: () => {
        const latest = useCanvasStore.getState().nodes.find(entry => entry.id === ref.nodeId)
        return isMediaGenerationNode(latest) ? nodeSnapshot(latest, useCanvasStore.getState().workflowId, defaults) : undefined
      },
    }
    // formRevision and draft stand for live values read inside the snapshot functions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableModelKeys, draft, formRevision, m, node, ref?.kind, nodeId, workflowId])
}
