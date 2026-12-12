import type { PricingEstimateRequest } from '@mina/contracts/modules/pricing'
import type { TaskModelDescriptor } from '@mina/contracts/modules/tasks/model-catalog'
import type { BillingMetric, MediaInput, Task, TaskConfig, TaskKind, TaskMode } from '@mina/contracts/modules/tasks'
import type { z } from 'zod'

import type { MediaEnvelope } from '../config/media-envelope'
import type { TaskDraftConfig } from '../config/task-config'
import type { ModelKey } from './model-key'

export interface MediaLimit {
  min?: number
  max: number
}

export interface ModelCapabilities {
  media: {
    inputImages?: MediaLimit
    firstFrame?: boolean
    lastFrame?: boolean
    referenceImages?: MediaLimit
    referenceAudios?: MediaLimit
    referenceVideos?: MediaLimit
  }
  output: {
    images?: boolean
    video?: boolean
    lastFrame?: boolean
  }
}

export interface PrepareConfigInput {
  draft: TaskDraftConfig
  media: MediaEnvelope
}

export type ParsedTaskConfig<TParams extends Record<string, unknown>> = TaskConfig & { params: TParams }
export type ParsedTask<TParams extends Record<string, unknown>> = Task & {
  config: ParsedTaskConfig<TParams>
}

/**
 * How a model charges, stated without a task to look at. `getPricingInput`
 * derives the same two values from a real config; this is the shape of that
 * answer, declared so the administration console can price a model before
 * anyone has run it. Keeping both on the spec is what stops the console's list
 * of tiers from drifting away from the keys the runtime actually bills by.
 */
export interface ModelPricingProfile {
  readonly billingMetric: BillingMetric
  /** Every `pricingKey` this model can produce. Empty when it charges flat. */
  readonly tiers: readonly string[]
}

/**
 * What a model is, independent of where it is sent: its parameters, media slots, pricing and how a
 * draft becomes a valid task config. A spec never makes a request; the API format's `ModelCaller`
 * does (see `api-formats/`), so the same model can run on its vendor and on any relay.
 */
export interface ModelSpec<TParams extends Record<string, unknown> = Record<string, unknown>> {
  readonly capabilities: ModelCapabilities
  readonly key: ModelKey
  readonly paramsSchema: z.ZodType<TParams>
  readonly pricingProfile: ModelPricingProfile
  readonly publicDescriptor?: Partial<Omit<TaskModelDescriptor, 'capabilities' | 'kind' | 'model' | 'provider'>>

  isPromptOptional?(params: Record<string, unknown>): boolean

  collectInputResources(config: ParsedTaskConfig<TParams>): MediaInput[]
  getPricingInput(config: ParsedTaskConfig<TParams>): PricingEstimateRequest
  getTaskMode(config: ParsedTaskConfig<TParams>): TaskMode
  parseConfig(config: TaskConfig): ParsedTaskConfig<TParams>
  parseTask(task: Task): ParsedTask<TParams>
  prepareConfig(input: PrepareConfigInput): TaskConfig
}

export const assertDraftMatchesSpec = (draft: TaskDraftConfig, key: ModelKey): void => {
  if (draft.kind !== key.kind || draft.provider !== key.provider || draft.model !== key.model) {
    throw new Error(`Draft config does not match model spec ${key.kind}/${key.provider}/${key.model}.`)
  }
}

export const assertConfigMatchesSpec = (config: TaskConfig, key: ModelKey): void => {
  if (config.kind !== key.kind || config.provider !== key.provider || config.model !== key.model) {
    throw new Error(`Task config does not match model spec ${key.kind}/${key.provider}/${key.model}.`)
  }
}

export const taskKindFromModelKey = (key: ModelKey): TaskKind => key.kind
