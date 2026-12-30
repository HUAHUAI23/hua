import { digest } from '../../lib/content-digest'
import { assertGenerationAuthorized, type GenerationAuthorization } from '../../lib/generation-authorization'
import { taskIdForCreateInput } from './task-identity'
import type {
  EstimateTaskCostInput,
  MediaInput,
  NodeExecutionOutput,
  Task,
  TaskCostEstimate,
  TaskResource,
  TaskListQuery,
  TaskListResponse,
} from '@mina/contracts/modules/tasks'
import type { TaskConfig } from '@mina/contracts/modules/tasks'
import type { PricingEstimate, PricingEstimateRequest } from '@mina/contracts/modules/pricing'
import type { ActiveBinding, AiCredentialResolver } from '../ai-credentials/credential-resolver'
import type { MinaLocale } from '@mina/i18n'

import { apiEnv } from '../../config/env'
import { appLogger } from '../../lib/logger/logger'
import { HttpError } from '../../lib/http/http-error'
import { publicErrorDetails } from '../../lib/http/localized-error'
import type { BillingService } from '../billing/billing.service'
import type { PricingService } from '../pricing/pricing.service'
import type { OperationGuard } from '../security/operation-guard'
import { TaskLifecycle } from './lifecycle'
import type { ModelRegistry } from './models/model-registry'
import type { ParsedTaskConfig } from './models/model-spec'
import type { OutputPostProcessor } from './output/output-post-processor'
import type { TaskOutputFinalizer } from './output/task-output-finalizer'
import type { TaskProvider } from './providers/provider'
import { emptyMediaEnvelope, type MediaEnvelope } from './config/media-envelope'
import { TaskConfigValidationError } from './config/validation-error'
import { taskResourceFromInput } from './resources'
import type { TaskRetryConfig } from './retry'
import { NoopTaskEventLog, taskEventPayload, type TaskEventLog } from './task-events'
import type { TaskStatusPublisher } from './task-status-publisher'
import type { TaskRepository } from './tasks.repository'
import { getTaskExecutionBinding, TaskExecutionLostError, withTaskExecutionBinding } from './execution-binding'
import type { TaskMediaReview } from './task-media-review.port'

interface CreateTaskInput {
  authorization?: GenerationAuthorization
  guardStart?(tx: import('../../db/client').MinaDbTransaction): Promise<boolean>
  accountId: string
  config: TaskConfig
  idempotencyKey?: string
  /** The canvas the task runs for, which decides whether it is a real-person task. */
  workflowId?: string
}

export interface TaskExecutionOptions {
  leaseSeconds?: number
  startConcurrency?: number
  pollConcurrency?: number
  executionTimeoutMs?: number
  cancellationTimeoutMs?: number
  /** Start a created task at once when a start slot is free instead of waiting for the next scheduler tick. */
  startOnCreate?: boolean
  /**
   * Limits an administrator changes at runtime. When present they replace the fixed
   * concurrency, start-on-create, claim size, polling cadence, retries and running time.
   */
  tuning?: () => TaskTuning
  /** Membership quota for BYOK tasks; absent means unmetered. */
  quota?: TaskQuotaPort
  /** The administrator's request timeout for a provider, which the execution watchdog must outlast. */
  providerRequestTimeoutMs?: (provider: string) => Promise<number | undefined>
  /** 真人素材备案; absent means no task is ever a real-person task. */
  mediaReview?: TaskMediaReview
}

/** How long a preparing task waits before it asks again whether its media are registered. */
const PREPARATION_RECHECK_SECONDS = 3

/** What a claim needs beyond the provider call itself: storing outputs and settling billing. */
const EXECUTION_MARGIN_MS = 120_000

/**
 * Counts a BYOK task against the owner's membership quota and gives it back when the task
 * fails or is cancelled. Platform-key tasks are metered in credits and never reach it.
 */
export interface TaskQuotaPort {
  /** Checked first; while false task creation runs exactly as it did without quotas. */
  enabled(): boolean
  consumeTask(accountId: string, kind: 'image' | 'video', tx?: import('../../db/client').MinaDbTransaction): Promise<Task['cost']['quota']>
  refundTask(accountId: string, kind: 'image' | 'video', charge: Task['cost']['quota'], taskId?: string): Promise<void>
}

export const taskQuotaKind = (kind: Task['kind']): 'image' | 'video' => kind === 'video_generation' ? 'video' : 'image'

export interface TaskTuning {
  startOnCreate: boolean
  startConcurrency: number
  pollConcurrency: number
  claimBatchSize: number
  pollIntervalSeconds: number
  pollMaxIntervalSeconds: number
  providerErrorMaxRetries: number
  maxRunningSeconds: number
}

const nowIso = (): string => new Date().toISOString()

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const isValidListCursor = (cursor: string): boolean => {
  const [createdAtValue, ...idParts] = cursor.split('|')
  if (!createdAtValue || idParts.length === 0) {
    return false
  }
  return Number.isFinite(new Date(createdAtValue).getTime()) && idParts.join('|').length > 0
}

const assertValidListCursor = (cursor: string | undefined): void => {
  if (cursor && !isValidListCursor(cursor)) {
    throw new HttpError(400, 'VALIDATION_FAILED', {
      fallbackMessage: 'The task list cursor is invalid.',
      issues: [{ code: 'INVALID', message: 'Invalid cursor.', path: ['cursor'] }],
      messageKey: 'api_error_validation_failed',
    })
  }
}

const ESTIMATE_PROMPT_PLACEHOLDER = 'estimate'
const MAX_TASK_ESTIMATE_MEDIA_COUNT = 16

const placeholderMediaInput = (kind: MediaInput['kind'], role: MediaInput['role']): MediaInput => ({
  kind,
  role,
  url: `mina://task-estimate/${role}`,
})

const assertEstimateMediaCount = (
  slot: string,
  count: number,
  max = MAX_TASK_ESTIMATE_MEDIA_COUNT,
): void => {
  if (!Number.isInteger(count) || count < 0 || count > max) {
    throw new TaskConfigValidationError(`${slot} supports at most ${max} item(s).`)
  }
}

const estimateMediaEnvelope = (counts: EstimateTaskCostInput['mediaCounts']): MediaEnvelope => {
  assertEstimateMediaCount('Task estimate inputImages', counts.inputImages)
  assertEstimateMediaCount('Task estimate firstFrame', counts.firstFrame, 1)
  assertEstimateMediaCount('Task estimate lastFrame', counts.lastFrame, 1)
  assertEstimateMediaCount('Task estimate referenceAudios', counts.referenceAudios)
  assertEstimateMediaCount('Task estimate referenceImages', counts.referenceImages, 30)
  assertEstimateMediaCount('Task estimate referenceVideos', counts.referenceVideos)
  const media = emptyMediaEnvelope()
  media.inputImages = Array.from({ length: counts.inputImages }, () => placeholderMediaInput('image', 'reference_image'))
  if (counts.firstFrame > 0) {
    media.firstFrame = placeholderMediaInput('image', 'first_frame')
  }
  if (counts.lastFrame > 0) {
    media.lastFrame = placeholderMediaInput('image', 'last_frame')
  }
  media.referenceAudios = Array.from({ length: counts.referenceAudios }, () => placeholderMediaInput('audio', 'reference_audio'))
  media.referenceImages = Array.from({ length: counts.referenceImages }, () => placeholderMediaInput('image', 'reference_image'))
  media.referenceVideos = Array.from({ length: counts.referenceVideos }, () => placeholderMediaInput('video', 'reference_video'))
  return media
}

const capabilityFromTaskKind = (kind: TaskConfig['kind']): 'image' | 'video' =>
  kind === 'image_generation' ? 'image' : 'video'

const SYSTEM_BINDING: ActiveBinding = { source: 'system', billingMode: 'platform_credit' }

const zeroCostPricing = (
  input: PricingEstimateRequest,
): PricingEstimate => ({
  ruleId: 'byok_zero_cost',
  billingMetric: input.billingMetric,
  currency: 'credit',
  estimatedCost: 0,
  unitPrice: 0,
  usageAmount: input.usageAmount,
})

export class TasksService {
  private readonly lifecycle: TaskLifecycle
  private readonly changedRegistrations = new Set<string>()
  private checkingRegistrations?: Promise<Task[]>
  private preparationScanPending = false
  private readonly activeExecutions = { start: 0, poll: 0, expire: 0, prepare: 0 }
  private readonly execution: Required<Omit<TaskExecutionOptions, 'startOnCreate' | 'tuning' | 'quota' | 'providerRequestTimeoutMs' | 'mediaReview'>>
  private readonly providerRequestTimeoutMs: TaskExecutionOptions['providerRequestTimeoutMs']
  private readonly quota: TaskQuotaPort | undefined
  private readonly mediaReview: TaskMediaReview | undefined
  /** Read on every claim and lifecycle decision, so administrator changes apply without a restart. */
  private readonly tuning: () => TaskTuning
  private readonly executionControllers = new Map<string, Set<AbortController>>()
  private readonly remoteCancellations = new Map<string, { controller: AbortController; work: Promise<void> }>()
  private stopping = false

  constructor(
    private readonly taskRepository: TaskRepository,
    private readonly pricingService: PricingService,
    taskProvider: TaskProvider,
    private readonly modelRegistry: ModelRegistry,
    outputFinalizer: TaskOutputFinalizer,
    outputPostProcessor: OutputPostProcessor,
    private readonly taskEventLog: TaskEventLog = new NoopTaskEventLog(),
    private readonly billingService?: BillingService,
    private readonly operationGuard?: OperationGuard,
    private readonly credentialResolver?: AiCredentialResolver,
    private readonly taskStatusPublisher?: TaskStatusPublisher,
    execution: TaskExecutionOptions = {},
  ) {
    this.execution = {
      leaseSeconds: execution.leaseSeconds ?? apiEnv.taskPollLeaseSeconds,
      startConcurrency: execution.startConcurrency ?? apiEnv.taskStartConcurrency,
      pollConcurrency: execution.pollConcurrency ?? apiEnv.taskPollConcurrency,
      executionTimeoutMs: execution.executionTimeoutMs ?? apiEnv.taskExecutionTimeoutSeconds * 1000,
      cancellationTimeoutMs: execution.cancellationTimeoutMs ?? apiEnv.taskCancelTimeoutSeconds * 1000,
    }
    const fixed: TaskTuning = {
      startOnCreate: execution.startOnCreate ?? false,
      startConcurrency: this.execution.startConcurrency,
      pollConcurrency: this.execution.pollConcurrency,
      claimBatchSize: apiEnv.taskPollBatchSize,
      pollIntervalSeconds: apiEnv.taskPollDefaultIntervalSeconds,
      pollMaxIntervalSeconds: apiEnv.taskPollMaxIntervalSeconds,
      providerErrorMaxRetries: apiEnv.taskProviderErrorMaxRetries,
      maxRunningSeconds: apiEnv.taskMaxRunningSeconds,
    }
    this.tuning = execution.tuning ?? (() => fixed)
    this.providerRequestTimeoutMs = execution.providerRequestTimeoutMs
    const tuning = this.tuning
    for (const value of Object.values(this.execution)) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error('Task execution limits must be positive integers.')
    }
    this.lifecycle = new TaskLifecycle({
      // Getters: the lifecycle reads these at each decision, never a copy taken at startup.
      config: {
        get maxRunningSeconds() { return tuning().maxRunningSeconds },
        get providerErrorMaxRetries() { return tuning().providerErrorMaxRetries },
        retry: {
          get defaultIntervalSeconds() { return tuning().pollIntervalSeconds },
          get maxIntervalSeconds() { return tuning().pollMaxIntervalSeconds },
        } satisfies TaskRetryConfig,
      },
      taskEventLog,
      outputFinalizer,
      outputPostProcessor,
      taskProvider,
      taskRepository,
      ...(billingService ? { billingService } : {}),
      ...(execution.quota ? { quota: execution.quota } : {}),
    })
    this.quota = execution.quota
    this.mediaReview = execution.mediaReview
  }

  async estimateTaskCost(input: EstimateTaskCostInput, accountId?: string): Promise<TaskCostEstimate> {
    const spec = this.modelRegistry.get(input.draft.kind, input.draft.provider, input.draft.model)
    const draft = {
      ...input.draft,
      prompt: input.draft.prompt.trim() || ESTIMATE_PROMPT_PLACEHOLDER,
    }
    const config = spec.prepareConfig({
      draft,
      media: estimateMediaEnvelope(input.mediaCounts),
    })
    const parsedConfig = spec.parseConfig(config)
    // The pool that pays; an account pool with no connection for this model fails here.
    const credential = accountId && this.credentialResolver
      ? await this.credentialResolver.resolveActive({
          accountId,
          capability: capabilityFromTaskKind(parsedConfig.kind),
          provider: parsedConfig.provider,
          model: parsedConfig.model,
        })
      : SYSTEM_BINDING
    const pricingInput = spec.getPricingInput(parsedConfig)
    const priced = credential.billingMode === 'byok'
      ? {
          estimate: {
            billingMode: 'byok' as const,
            billingMetric: pricingInput.billingMetric,
            currency: 'credit',
            estimatedCost: 0,
            model: parsedConfig.model,
            ...(pricingInput.pricingKey ? { pricingKey: pricingInput.pricingKey } : {}),
            provider: parsedConfig.provider,
            taskKind: parsedConfig.kind,
            usageAmount: pricingInput.usageAmount,
            unitPrice: 0,
          },
          pricing: zeroCostPricing(pricingInput),
        }
      : await this.estimateParsedConfigCost(parsedConfig, pricingInput)
    return priced.estimate
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    const { authorization } = input
    const replay = (existing: Task) => {
      const saved = getTaskExecutionBinding(existing).authorization
      if ((authorization || saved) && (!authorization || !saved || saved.workflowId !== input.workflowId
        || saved.usageHash !== authorization.usageHash || saved.realPersonMode !== authorization.realPersonMode
        || existing.cost.estimatedCost > authorization.credits || digest(existing.config) !== digest(input.config))) {
        throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'This task key has different execution inputs.')
      }
      return existing
    }
    if (input.idempotencyKey) {
      const existing = await this.taskRepository.findByIdempotencyKey(input.accountId, input.idempotencyKey)
      if (existing) {
        return replay(existing)
      }
    }

    await this.operationGuard?.assertActorAllowed({
      actorAccountId: input.accountId,
      billableAccountId: input.accountId,
      action: 'task_create',
    })

    const spec = this.modelRegistry.get(input.config.kind, input.config.provider, input.config.model)
    const config = spec.parseConfig(input.config)
    const mode = spec.getTaskMode(config)
    // Only the paying pool is fixed now; the channel is picked when the task is submitted.
    const credential = this.credentialResolver
      ? await this.credentialResolver.resolveActive({
          accountId: input.accountId,
          capability: capabilityFromTaskKind(config.kind),
          provider: config.provider,
          model: config.model,
        })
      : SYSTEM_BINDING
    await this.operationGuard?.assertBillingAllowed({
      billableAccountId: input.accountId,
      billingModes: [credential.billingMode],
    })
    const pricingInput = spec.getPricingInput(config)
    const priced = credential.billingMode === 'byok'
      ? {
          estimate: {
            billingMode: 'byok' as const,
            billingMetric: pricingInput.billingMetric,
            currency: 'credit',
            estimatedCost: 0,
            model: config.model,
            ...(pricingInput.pricingKey ? { pricingKey: pricingInput.pricingKey } : {}),
            provider: config.provider,
            taskKind: config.kind,
            usageAmount: pricingInput.usageAmount,
            unitPrice: 0,
          },
          pricing: zeroCostPricing(pricingInput),
        }
      : await this.estimateParsedConfigCost(config, pricingInput)
    if (authorization) {
      if (!input.workflowId || !input.idempotencyKey || !input.guardStart || !this.taskRepository.chargesQuotaAtomically
        || priced.pricing.estimatedCost > 0 && !this.billingService || authorization.realPersonMode && config.kind === 'video_generation' && !this.mediaReview) {
        throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'The authorized workflow context is unavailable.')
      }
      assertGenerationAuthorized(authorization, priced.estimate)
    }
    const pricing = priced.pricing
    const id = taskIdForCreateInput(input.accountId, input.idempotencyKey)
    const createdAt = nowIso()
    const task = withTaskExecutionBinding({
      id,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      accountId: input.accountId,
      kind: config.kind,
      mode,
      provider: config.provider,
      model: config.model,
      status: 'queued',
      config,
      cost: {
        billingMode: credential.billingMode,
        estimatedCost: pricing.estimatedCost,
        usage: {
          metric: pricing.billingMetric,
          amount: pricing.usageAmount,
        },
      },
      retryCount: 0,
      createdAt,
      updatedAt: createdAt,
    }, { source: credential.source, ...(authorization && input.workflowId ? { authorization: {
      workflowId: input.workflowId, usageHash: authorization.usageHash, credits: authorization.credits,
      realPersonMode: authorization.realPersonMode, mediaHash: digest(config.media),
    } } : {}) })
    // A real-person task first registers its media and only then waits for a start slot. Planning
    // fails before any credit is held when real-person mode is on but cannot run.
    const reviewSpace = await this.mediaReview?.plan(task, spec.parseTask(task), input.workflowId ? { workflowId: input.workflowId } : {})
    const metered = credential.billingMode === 'byok' && this.quota?.enabled()
    const charge = metered && this.taskRepository.chargesQuotaAtomically
      ? (tx: import('../../db/client').MinaDbTransaction) => this.quota!.consumeTask(input.accountId, taskQuotaKind(config.kind), tx) : undefined
    const quota = metered && !charge ? await this.quota!.consumeTask(input.accountId, taskQuotaKind(config.kind)) : undefined
    if (quota) task.cost.quota = quota
    const plannedTask = reviewSpace
      ? withTaskExecutionBinding({ ...task, status: 'preparing' }, { ...getTaskExecutionBinding(task), reviewSpace })
      : task

    const reserve = async (tx?: import('../../db/client').MinaDbTransaction) => pricing.estimatedCost > 0 && this.billingService
      ? await this.billingService.reserveCredits({
        accountId: input.accountId,
        amount: pricing.estimatedCost,
        billingMetric: pricing.billingMetric,
        currency: pricing.currency,
        description: `${config.kind === 'image_generation' ? 'Image generation' : 'Video generation'} hold`,
        metadata: {
          billingMetric: pricing.billingMetric,
          taskKind: config.kind,
          model: config.model,
          provider: config.provider,
          usageAmount: pricing.usageAmount,
        },
        model: config.model,
        operationKey: `task:${id}`,
        provider: config.provider,
        reason: 'task_generation',
        sourceId: id,
        sourceType: 'task',
        taskKind: config.kind,
      }, tx)
      : undefined
    // No gap between the last run check, the account hold and task creation.
    const admit = authorization ? async (tx: import('../../db/client').MinaDbTransaction) => {
      if (!await input.guardStart!(tx)) throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'The authorized node is no longer pending.')
      const hold = await reserve(tx)
      if (hold && (hold.status !== 'held' || hold.originalAmount > authorization.credits || hold.sourceId !== id)) {
        throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'The existing reservation does not match the task.')
      }
      return hold?.id
    } : undefined
    const billingHold = admit ? undefined : await reserve()
    const taskWithBilling: Task = billingHold
      ? withTaskExecutionBinding({
        ...plannedTask,
        cost: {
          ...plannedTask.cost,
          billingHoldId: billingHold.id,
        },
      }, getTaskExecutionBinding(plannedTask))
      : plannedTask

    const resources = spec.collectInputResources(config).map((resource, index) =>
      taskResourceFromInput(id, input.accountId, resource, index, createId),
    )
    let result
    try {
      result = await this.taskRepository.create(taskWithBilling, resources, charge, admit)
    } catch (error) {
      if (quota) await this.quota?.refundTask(input.accountId, taskQuotaKind(config.kind), quota)
      if (billingHold) {
        await this.billingService?.releaseHold({
          description: 'Task creation refund.',
          holdId: billingHold.id,
          metadata: {
            billingMetric: pricing.billingMetric,
            model: config.model,
            provider: config.provider,
            taskId: id,
            taskKind: config.kind,
          },
          reason: 'task_create_failed',
        }).catch((releaseError) => {
          console.error('task billing hold release after create failure failed', releaseError)
        })
      }
      throw error
    }
    if (!result.created) {
      // A concurrent request with the same idempotency key created the task and paid for it.
      if (quota) await this.quota?.refundTask(input.accountId, taskQuotaKind(config.kind), quota)
      return replay(result.task)
    }

    await this.recordTaskEvent(result.task, 'task.created', 'Task was created.', {
      estimatedCost: pricing.estimatedCost,
      billingHoldId: result.task.cost.billingHoldId,
      inputResourceCount: resources.length,
      usageAmount: pricing.usageAmount,
      usageMetric: pricing.billingMetric,
    })
    if (reviewSpace) {
      // Best effort: a preparing task without its registrations gets them on its next check.
      await this.mediaReview?.attach(result.task).then(() => {
        // A registration already in use can be ready before this task was attached.
        if (this.tuning().startOnCreate) void this.advancePreparingTasks([result.task.id]).catch(error => {
          appLogger.warn({ error, taskId: result.task.id }, 'Initial media check failed. Scheduled checks will resume the task.')
        })
      }).catch((error) => {
        appLogger.warn({ error, taskId: result.task.id }, 'Registering real-person media failed; it is retried while preparing.')
      })
    } else if (this.tuning().startOnCreate) {
      // runTask yields when start slots are full; the scheduler then claims the task.
      void this.runTask(result.task.id).catch((error) => {
        appLogger.error({ error, taskId: result.task.id }, 'Immediate task start failed; the scheduler will retry.')
      })
    }
    return result.task
  }

  async getTask(id: string): Promise<Task> {
    const task = await this.taskRepository.findById(id)
    if (!task) {
      throw new HttpError(404, 'TASK_NOT_FOUND', {
        fallbackMessage: 'Task not found.',
        messageKey: 'api_error_task_not_found',
      })
    }

    return task
  }

  async getTaskForAccount(accountId: string, id: string): Promise<Task> {
    const task = await this.getTask(id)
    this.assertTaskAccount(task, accountId)
    return task
  }

  async getTaskForAccountLocalized(accountId: string, id: string, locale: MinaLocale): Promise<Task> {
    const task = this.localizeTask(await this.getTaskForAccount(accountId, id), locale)
    if (task.status !== 'preparing' || !this.mediaReview) return task
    // How far registering has come is read live; a canvas node polls this while it waits.
    const review = await this.mediaReview.progress(task).catch(() => undefined)
    return review ? { ...task, review } : task
  }

  async getTaskOutput(id: string): Promise<NodeExecutionOutput | undefined> {
    return (await this.getTask(id)).output
  }

  async getTaskOutputForAccount(accountId: string, id: string): Promise<NodeExecutionOutput | undefined> {
    return (await this.getTaskForAccount(accountId, id)).output
  }

  async listTasks(accountId: string, query: Partial<TaskListQuery> = {}): Promise<TaskListResponse> {
    assertValidListCursor(query.cursor)
    const result = await this.taskRepository.list({
      accountId,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      limit: query.limit ?? 50,
      ...(query.model ? { model: query.model } : {}),
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.status ? { status: query.status } : {}),
    })
    return result
  }

  async listTasksLocalized(accountId: string, locale: MinaLocale, query: Partial<TaskListQuery> = {}): Promise<TaskListResponse> {
    const result = await this.listTasks(accountId, query)
    return {
      items: result.items.map((task) => this.localizeTask(task, locale)),
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    }
  }

  async listTaskResources(taskId: string): Promise<TaskResource[]> {
    return this.taskRepository.listResources(taskId)
  }

  async listTaskResourcesForAccount(accountId: string, taskId: string): Promise<TaskResource[]> {
    await this.getTaskForAccount(accountId, taskId)
    return this.listTaskResources(taskId)
  }

  localizeTask(task: Task, locale: MinaLocale): Task {
    return task.error
      ? {
          ...task,
          error: publicErrorDetails(task.error, locale),
        }
      : task
  }

  async runTask(id: string): Promise<Task> {
    if (this.stopping) return this.getTask(id)
    if (this.activeExecutions.start >= this.tuning().startConcurrency) return this.getTask(id)
    this.activeExecutions.start++
    try {
      const task = await this.taskRepository.claimQueuedTask(id, this.execution.leaseSeconds)
      return task ? await this.executeClaim(task, (task, signal) => this.lifecycle.startTask(task, { signal })) : await this.getTask(id)
    } finally { this.activeExecutions.start-- }
  }

  async startQueuedTasks(): Promise<Task[]> {
    return this.settleClaimedBatch('start', this.tuning().startConcurrency,
      limit => this.taskRepository.claimQueuedTasksForStart(limit, this.execution.leaseSeconds),
      (task, signal) => this.lifecycle.startTask(task, { signal }),
    )
  }

  async pollAsyncTasks(): Promise<Task[]> {
    return this.settleClaimedBatch('poll', this.tuning().pollConcurrency,
      limit => this.taskRepository.claimRunningAsyncTasksForPolling(limit, this.execution.leaseSeconds),
      (task, signal) => this.lifecycle.pollTask(task, { signal }),
    )
  }

  /**
   * Moves real-person tasks on once their media are registered, or fails them when registering
   * cannot finish. Nothing has been sent to a provider yet, so a failure returns the hold in full.
   */
  async advancePreparingTasks(changed?: readonly string[]): Promise<Task[]> {
    if (!this.mediaReview || this.stopping) return []
    // Coalesce notifications, including those that arrive while the scheduled
    // scan holds a lease and is about to defer a task on a previous observation.
    if (changed) {
      if (!changed.length) return []
      for (const id of changed) this.changedRegistrations.add(id)
    } else this.preparationScanPending = true
    return this.checkingRegistrations ??= this.checkRegistrations()
  }

  private async checkRegistrations(): Promise<Task[]> {
    const results: Task[] = []
    try {
      while (!this.stopping && (this.preparationScanPending || this.changedRegistrations.size)) {
        // Scheduled recovery must still run under a steady stream of targeted updates.
        if (this.preparationScanPending) {
          this.preparationScanPending = false
          results.push(...await this.checkPreparingBatch())
        }
        if (!this.changedRegistrations.size || this.stopping) continue
        const ids: string[] = []
        const tuning = this.tuning()
        for (const id of this.changedRegistrations) {
          this.changedRegistrations.delete(id)
          ids.push(id)
          if (ids.length >= Math.min(tuning.pollConcurrency, tuning.claimBatchSize)) break
        }
        results.push(...await this.checkPreparingBatch(ids))
      }
      return results
    } finally {
      delete this.checkingRegistrations
    }
  }

  private async checkPreparingBatch(changed?: readonly string[]): Promise<Task[]> {
    const review = this.mediaReview
    if (!review) return []
    return this.settleClaimedBatch('prepare', this.tuning().pollConcurrency,
      limit => this.taskRepository.claimPreparingTasks(limit, this.execution.leaseSeconds, changed),
      async (task) => {
        const check = await review.check(task)
        if (check.state === 'pending') return this.lifecycle.deferPreparation(task, PREPARATION_RECHECK_SECONDS)
        if (check.state === 'failed') return this.lifecycle.failPreparation(task, check.code, check.message, check.params)
        const queued = await this.lifecycle.finishPreparation(task)
        if (this.tuning().startOnCreate) {
          void this.runTask(queued.id).catch((error) => {
            appLogger.error({ error, taskId: queued.id }, 'Starting a prepared task failed; the scheduler will retry.')
          })
        }
        return queued
      },
    )
  }

  /**
   * Reconciles tasks past `expiresAt`. Saved terminal provider results can still be completed;
   * submissions without a terminal result expire and preserve their receipt for reconciliation.
   */
  async failExpiredTasks(): Promise<Task[]> {
    return this.settleClaimedBatch('expire', this.tuning().pollConcurrency,
      limit => this.taskRepository.claimExpiredRunningTasks(limit, this.execution.leaseSeconds),
      (task, signal) => this.lifecycle.expireTask(task, { signal }),
    )
  }

  /** The exact create key excludes reused tasks from previous runs, even before node linking. */
  async cancelByCreationKey(accountId: string, key: string): Promise<void> {
    const task = await this.taskRepository.findByIdempotencyKey(accountId, key)
    if (!task || !['preparing', 'queued', 'running'].includes(task.status)) return
    try {
      await this.cancelTask(accountId, task.id)
    } catch (error) {
      if (!(error instanceof HttpError && error.code === 'TASK_NOT_CANCELLABLE')) throw error
    }
  }

  async cancelTask(accountId: string, id: string): Promise<void> {
    const task = await this.getTaskForAccount(accountId, id)
    if (task.status !== 'preparing' && task.status !== 'queued' && task.status !== 'running') {
      throw new HttpError(409, 'TASK_NOT_CANCELLABLE', {
        fallbackMessage: 'Only queued or running tasks can be cancelled.',
        messageKey: 'api_error_task_not_cancellable',
      })
    }

    const cancelled = await this.lifecycle.cancelTask(task, () => {
      for (const controller of this.executionControllers.get(id) ?? []) controller.abort(new Error('Task was cancelled.'))
    })
    await this.publishTaskStatus(cancelled)
    if (cancelled.status === 'cancelled' && cancelled.externalTaskId) await this.cancelProviderTask(cancelled)
  }

  /** Stops new claims and cooperatively aborts existing work. Receipts remain recoverable. */
  stop(): void {
    this.stopAccepting()
    for (const controllers of this.executionControllers.values()) {
      for (const controller of controllers) controller.abort(new Error('Task service is stopping.'))
    }
    for (const { controller } of this.remoteCancellations.values()) controller.abort(new Error('Task service is stopping.'))
  }

  stopAccepting(): void { this.stopping = true }

  async drain(): Promise<void> {
    while (Object.values(this.activeExecutions).some(value => value > 0) || this.remoteCancellations.size) {
      await new Promise<void>(resolve => setTimeout(resolve, 10))
    }
  }

  getExecutionState() {
    return { ...this.activeExecutions, cancelling: this.remoteCancellations.size, accepting: !this.stopping }
  }

  private async cancelProviderTask(task: Task): Promise<void> {
    if (this.stopping || this.remoteCancellations.has(task.id)) return
    if (this.remoteCancellations.size >= this.tuning().pollConcurrency) {
      appLogger.warn({ taskId: task.id }, 'Remote cancellation capacity exhausted; saved receipt requires reconciliation.')
      return
    }
    const controller = new AbortController()
    const work = this.lifecycle.cancelProviderTask(task, { signal: controller.signal })
      .catch(error => { appLogger.warn({ error, taskId: task.id }, 'Remote cancellation failed; local cancellation remains committed.') })
      .finally(() => { this.remoteCancellations.delete(task.id) })
    this.remoteCancellations.set(task.id, { controller, work })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>(resolve => { timer = setTimeout(() => {
      controller.abort(new Error('Remote cancellation timed out.'))
      resolve()
    }, this.execution.cancellationTimeoutMs) })
    try { await Promise.race([work, timeout]) }
    finally { clearTimeout(timer) }
    // An adapter ignoring abort stays counted until it actually settles; it cannot accumulate
    // unbounded background requests while each caller returns at its cancellation deadline.
  }

  /**
   * Settles one claimed batch, announcing each task the moment it reaches its new status.
   * Publishing per task rather than per batch matters: provider calls run inline here, so a
   * batch can occupy the scheduler for minutes and a task that finished first would otherwise
   * wait for the slowest one in the batch before any client heard about it.
   */
  private async settleClaimedBatch(
    kind: keyof TasksService['activeExecutions'],
    concurrency: number,
    claim: (limit: number) => Promise<Task[]>,
    settle: (task: Task, signal: AbortSignal) => Promise<Task>,
  ): Promise<Task[]> {
    if (this.stopping) return []
    const slots = Math.min(this.tuning().claimBatchSize, concurrency - this.activeExecutions[kind])
    if (slots <= 0) return []
    // Reserve before awaiting the database: direct starts and scheduler ticks share this budget.
    this.activeExecutions[kind] += slots
    let claimed: Task[]
    try { claimed = await claim(slots) }
    catch (error) { this.activeExecutions[kind] -= slots; throw error }
    this.activeExecutions[kind] -= slots - claimed.length
    const results = await Promise.allSettled(claimed.map(async task => {
      try { return await this.executeClaim(task, settle) }
      finally { this.activeExecutions[kind]-- }
    }))
    const updated: Task[] = []
    for (const result of results) {
      if (result.status === 'fulfilled') updated.push(result.value)
      else appLogger.error({ error: result.reason, phase: kind }, 'Task execution failed; remaining tasks continue.')
    }
    return updated
  }

  private async executeClaim(task: Task, settle: (task: Task, signal: AbortSignal) => Promise<Task>): Promise<Task> {
    if (this.stopping) {
      await this.taskRepository.releaseLease(task)
      return this.getTask(task.id)
    }
    const executionTimeoutMs = await this.executionTimeoutMs(task)
    const controller = new AbortController()
    const controllers = this.executionControllers.get(task.id) ?? new Set<AbortController>()
    controllers.add(controller)
    this.executionControllers.set(task.id, controllers)
    const timeout = setTimeout(() => controller.abort(new Error('Task execution timed out.')), executionTimeoutMs)
    timeout.unref()
    let renewal: Promise<void> | undefined
    let lost = false
    const heartbeat = setInterval(() => {
      if (renewal || lost) return
      renewal = this.taskRepository.renewLease(task, this.execution.leaseSeconds)
        .then(owned => { if (!owned) { lost = true; controller.abort(new TaskExecutionLostError(task.id)) } })
        .catch(error => { lost = true; controller.abort(new TaskExecutionLostError(task.id)); appLogger.warn({ error, taskId: task.id }, 'Task execution renewal failed.') })
        .finally(() => { renewal = undefined })
    }, Math.max(100, Math.floor(this.execution.leaseSeconds * 1000 / 3)))
    heartbeat.unref()
    try {
      let updated: Task
      try { updated = await settle(task, controller.signal) }
      catch (error) {
        if (!(error instanceof TaskExecutionLostError) && !controller.signal.aborted) throw error
        updated = await this.getTask(task.id)
      }
      await this.publishTaskStatus(updated)
      return updated
    } finally {
      clearInterval(heartbeat)
      clearTimeout(timeout)
      controllers.delete(controller)
      if (controllers.size === 0) this.executionControllers.delete(task.id)
      await renewal
      await this.taskRepository.releaseLease(task).catch(error => {
        appLogger.warn({ error, taskId: task.id }, 'Task execution release failed; lease will expire.')
      })
    }
  }

  /**
   * A provider timeout raised in settings must not be cut short by the watchdog, which would abort
   * the call before its own deadline and record the failure without saying it timed out.
   */
  private async executionTimeoutMs(task: Task): Promise<number> {
    const requestMs = await this.providerRequestTimeoutMs?.(task.provider).catch(() => undefined)
    return requestMs === undefined
      ? this.execution.executionTimeoutMs
      : Math.max(this.execution.executionTimeoutMs, requestMs + EXECUTION_MARGIN_MS)
  }

  /** Live status push is best effort: a broken subscriber must not strand the settled task. */
  private async publishTaskStatus(task: Task): Promise<void> {
    if (!this.taskStatusPublisher) {
      return
    }
    try {
      await this.taskStatusPublisher.publishTaskStatusUpdates([task])
    } catch (error) {
      appLogger.error({ error, status: task.status, taskId: task.id }, 'Publishing task status failed.')
    }
  }

  private assertTaskAccount(task: Task, accountId: string): void {
    if (task.accountId !== accountId) {
      throw new HttpError(404, 'TASK_NOT_FOUND', {
        fallbackMessage: 'Task not found.',
        messageKey: 'api_error_task_not_found',
      })
    }
  }

  private async estimateParsedConfigCost(
    config: ParsedTaskConfig<Record<string, unknown>>,
    pricingInput: PricingEstimateRequest,
  ): Promise<{ estimate: TaskCostEstimate; pricing: PricingEstimate }> {
    const pricing = await this.pricingService.estimate(pricingInput)

    return {
      estimate: {
        billingMode: 'platform_credit',
        billingMetric: pricing.billingMetric,
        currency: pricing.currency,
        estimatedCost: pricing.estimatedCost,
        model: config.model,
        ...(pricingInput.pricingKey ? { pricingKey: pricingInput.pricingKey } : {}),
        provider: config.provider,
        taskKind: config.kind,
        usageAmount: pricing.usageAmount,
        unitPrice: pricing.unitPrice,
      },
      pricing,
    }
  }

  private async recordTaskEvent(
    task: Task,
    eventType: string,
    message: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await this.taskEventLog.record({
      eventType,
      message,
      payload: {
        ...taskEventPayload(task),
        ...payload,
      },
      taskId: task.id,
    })
  }
}
