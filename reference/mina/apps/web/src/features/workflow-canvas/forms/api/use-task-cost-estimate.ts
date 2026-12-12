import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  EstimateTaskCostInput,
  TaskCostEstimate,
  TaskEstimateMediaCounts,
} from '@mina/contracts/modules/tasks'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'

import { taskKeys } from '../../api/workflow-keys'
import type { NodeTaskFormValue } from '../model-form-utils'
import { estimateTaskCost } from './task-cost-estimate-client'

const ESTIMATE_STALE_MS = 30_000
const ESTIMATE_PROMPT_PLACEHOLDER = 'estimate'

const emptyMediaCounts = (): TaskEstimateMediaCounts => ({
  inputImages: 0,
  firstFrame: 0,
  lastFrame: 0,
  referenceAudios: 0,
  referenceImages: 0,
  referenceVideos: 0,
})

export const taskEstimateMediaCountsFromSlots = (
  mediaSlots: NodeMediaSlots | undefined,
): TaskEstimateMediaCounts => {
  const counts = emptyMediaCounts()
  counts.inputImages = mediaSlots?.inputImages?.length ?? 0
  counts.firstFrame = Math.min(mediaSlots?.firstFrame?.length ?? 0, 1)
  counts.lastFrame = Math.min(mediaSlots?.lastFrame?.length ?? 0, 1)
  counts.referenceAudios = mediaSlots?.referenceAudios?.length ?? 0
  counts.referenceImages = mediaSlots?.referenceImages?.length ?? 0
  counts.referenceVideos = mediaSlots?.referenceVideos?.length ?? 0
  return counts
}

export const taskCostEstimateInput = (
  value: NodeTaskFormValue,
  mediaSlots: NodeMediaSlots | undefined,
): EstimateTaskCostInput | undefined => {
  return {
    draft: {
      kind: value.kind,
      model: value.model,
      params: { ...value.params },
      prompt: value.prompt.trim() || ESTIMATE_PROMPT_PLACEHOLDER,
      provider: value.provider,
    },
    mediaCounts: taskEstimateMediaCountsFromSlots(mediaSlots),
  }
}

export const stableTaskCostEstimateSignature = (input: EstimateTaskCostInput | undefined): string | undefined => {
  if (!input) {
    return undefined
  }
  return JSON.stringify({
    draft: {
      kind: input.draft.kind,
      model: input.draft.model,
      params: input.draft.params,
      provider: input.draft.provider,
    },
    mediaCounts: input.mediaCounts,
  })
}

export const useTaskCostEstimate = (
  value: NodeTaskFormValue,
  mediaSlots: NodeMediaSlots | undefined,
): {
  estimate: TaskCostEstimate | undefined
  error: Error | undefined
  pending: boolean
} => {
  const input = useMemo(() => taskCostEstimateInput(value, mediaSlots), [mediaSlots, value])
  const signature = useMemo(() => stableTaskCostEstimateSignature(input), [input])
  const query = useQuery({
    enabled: Boolean(input && signature),
    queryFn: async () => {
      if (!input) {
        throw new Error('Task cost estimate input is missing.')
      }
      return estimateTaskCost(input)
    },
    queryKey: taskKeys.costEstimate(signature ?? 'disabled'),
    staleTime: ESTIMATE_STALE_MS,
  })

  return {
    estimate: query.data?.item,
    error: query.error ?? undefined,
    pending: query.isLoading || query.isFetching,
  }
}
