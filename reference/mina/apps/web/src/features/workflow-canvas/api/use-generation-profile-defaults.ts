import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { WorkflowNodeType } from '@mina/contracts/modules/canvas'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'

import { useMessages } from '../../../app/i18n-provider'
import { getGenerationProfile } from '../../agent-settings/api/agent-settings.client'
import { generationProfileKeys } from '../../agent-settings/api/generation-profile-keys'
import { defaultTaskForNodeType } from '../domain/canvas-node-types'
import {
  defaultFormValueForKind,
  formValueWithCompatibleModel,
} from '../forms/model-compatibility'
import { isModelAvailable } from '../forms/model-availability'
import { formValueToTask, taskToFormValue, type NodeTaskFormValue } from '../forms/model-form-utils'
import { resolveClientModel } from '../forms/registry/client-model-registry'
import { useAvailableModelKeys } from '../forms/api/use-available-model-keys'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'

type MediaNodeType = Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>

interface ResolveTaskDefaultsInput {
  availableModelKeys: ReadonlySet<string> | undefined
  lastMediaTask?: NodeTaskFormValue | undefined
  mediaSlots: NodeMediaSlots
  messages: ReturnType<typeof useMessages>
  nodeType: MediaNodeType
  profile?: GenerationProfile | undefined
}

const taskFromProfile = (
  profile: GenerationProfile,
  nodeType: MediaNodeType,
): TaskDraftConfig => {
  if (nodeType === 'image_generation') {
    return {
      kind: 'image_generation',
      model: profile.imageDefaults.model,
      params: profile.imageDefaults.params,
      prompt: defaultTaskForNodeType(nodeType).prompt,
      provider: profile.imageDefaults.providerName,
    }
  }
  const video = profile.videoDefaults
  const spec = resolveClientModel({ kind: 'video_generation', model: video.model, provider: video.providerName })
  const params = { ...video.params }
  delete params.generateAudio
  if (spec?.defaults.generateAudio === true) {
    params.generateAudio = video.generateAudio ?? true
  }
  return {
    kind: 'video_generation',
    model: video.model,
    params,
    prompt: defaultTaskForNodeType(nodeType).prompt,
    provider: video.providerName,
  }
}

const withMissingVideoModelDefaults = (task: NodeTaskFormValue): NodeTaskFormValue => {
  if (task.kind !== 'video_generation' || task.params.generateAudio !== undefined) {
    return task
  }
  const spec = resolveClientModel({
    kind: task.kind,
    model: task.model,
    provider: task.provider,
  })
  if (spec?.defaults.generateAudio !== true) {
    return task
  }
  return {
    ...task,
    params: {
      ...task.params,
      generateAudio: true,
    },
  }
}

const toUsableTask = (
  task: NodeTaskFormValue | undefined,
  input: {
    availableModelKeys: ReadonlySet<string> | undefined
    mediaSlots: NodeMediaSlots
    nodeType: MediaNodeType
    messages: ReturnType<typeof useMessages>
  },
): TaskDraftConfig | undefined => {
  if (!task || task.kind !== input.nodeType) {
    return undefined
  }
  if (!task.model || !task.provider || !isModelAvailable(task, input.availableModelKeys)) {
    return undefined
  }
  const normalized = withMissingVideoModelDefaults(
    formValueWithCompatibleModel(
      task,
      input.mediaSlots,
      input.messages,
      input.availableModelKeys,
    ),
  )
  if (!normalized.model || !normalized.provider || !isModelAvailable(normalized, input.availableModelKeys)) {
    return undefined
  }
  return formValueToTask(normalized)
}

export const resolveManualMediaTaskDefaults = ({
  availableModelKeys,
  lastMediaTask,
  mediaSlots,
  messages,
  nodeType,
  profile,
}: ResolveTaskDefaultsInput): TaskDraftConfig =>
  toUsableTask(lastMediaTask, { availableModelKeys, mediaSlots, messages, nodeType })
    ?? toUsableTask(profile ? taskToFormValue(taskFromProfile(profile, nodeType)) : undefined, {
      availableModelKeys,
      mediaSlots,
      messages,
      nodeType,
    })
    ?? firstAvailableTaskForKind(nodeType, mediaSlots, messages, availableModelKeys)
    ?? defaultTaskForNodeType(nodeType)

const firstAvailableTaskForKind = (
  nodeType: MediaNodeType,
  mediaSlots: NodeMediaSlots,
  messages: ReturnType<typeof useMessages>,
  availableModelKeys: ReadonlySet<string> | undefined,
): TaskDraftConfig | undefined => {
  const value = defaultFormValueForKind(nodeType, mediaSlots, messages, availableModelKeys)
  return value.model && value.provider ? formValueToTask(value) : undefined
}

/**
 * Generation-profile-backed task defaults for manual node creation.
 * A node edited earlier on this canvas wins first, so repeated manual
 * creation keeps the user's current setup; after that the canvas's
 * resolved defaults apply (its own choice, then its project's, then the
 * account's), which are also what agent-created nodes use.
 */
export const useGenerationProfileTaskDefaults = (scope: { workflowId?: string | undefined } = {}) => {
  const m = useMessages()
  const availableModelKeys = useAvailableModelKeys()
  const lastMediaTaskByKind = useCanvasUiStore((state) => state.lastMediaTaskByKind)
  const hydratedWorkflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const workflowId = scope.workflowId ?? hydratedWorkflowId
  const profileQuery = useQuery({
    queryFn: async () => (await getGenerationProfile(workflowId ? { workflowId } : {})).item,
    queryKey: workflowId ? generationProfileKeys.resolved({ workflowId }) : generationProfileKeys.account(),
    staleTime: 60_000,
  })

  return useCallback((nodeType: MediaNodeType, mediaSlots: NodeMediaSlots = {}): TaskDraftConfig => {
    return resolveManualMediaTaskDefaults({
      availableModelKeys,
      lastMediaTask: lastMediaTaskByKind[nodeType],
      mediaSlots,
      messages: m,
      nodeType,
      profile: profileQuery.data,
    })
  }, [availableModelKeys, lastMediaTaskByKind, m, profileQuery.data])
}
