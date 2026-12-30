import type { NodeExecutionOutput, Task } from '@mina/contracts/modules/tasks'
import { classifyTaskError, type MessageParams } from '@mina/i18n'

import { localizedErrorFromUnknown } from '../../lib/http/localized-error'
import { taggedUpstreamDetail, upstreamFailureParams, type UpstreamFailureDetail } from '../../lib/ai/upstream-failure'
import type { BillingService } from '../billing/billing.service'
import type { TaskQuotaPort } from './tasks.service'
import { actualCostFromUsage } from './pricing'
import type { OutputPostProcessor } from './output/output-post-processor'
import type { TaskOutputFinalizer } from './output/task-output-finalizer'
import { preparePersistedTaskOutput, type PersistedTaskOutput } from './output/persisted-task-output'
import type {
  ProviderPollResult,
  ProviderStartResult,
  ProviderUsage,
  TaskProvider,
  TaskProviderControl,
} from './providers/provider'
import { taskResourceFromOutput } from './resources'
import {
  hasExpired,
  nextRetryAtFromPendingDelay,
  nextRetryAtFromProviderDelay,
  nextRetryAtFromTransportError,
  scheduledTransportRetrySeconds,
  secondsFromNow,
  type TaskRetryConfig,
} from './retry'
import { taskEventPayload, type TaskEventLog } from './task-events'
import type { TaskBillingCaptureInput, TaskRepository } from './tasks.repository'
import { getTaskExecutionBinding, parseTaskRoute, TaskExecutionLostError, withTaskRoute } from './execution-binding'
import { appLogger } from '../../lib/logger/logger'
import type { TaskProviderReceipt, TaskProviderResult } from './provider-receipt'
import {
  isProviderQuotaExhausted,
  isProviderRequestTimeout,
  providerErrorCode,
  providerFailureDiagnostics,
  providerHttpStatus,
  providerRejectionCode,
  providerRequestTimeoutMs,
  providerResponseProgress,
  type ProviderResponseProgress,
} from './provider-failure'

interface TaskLifecycleConfig {
  maxRunningSeconds: number
  providerErrorMaxRetries: number
  retry: TaskRetryConfig
}

interface TaskLifecycleDependencies {
  config: TaskLifecycleConfig
  outputPostProcessor: OutputPostProcessor
  outputFinalizer: TaskOutputFinalizer
  taskEventLog: TaskEventLog
  taskProvider: TaskProvider
  taskRepository: TaskRepository
  billingService?: BillingService
  quota?: TaskQuotaPort
}

const nowIso = (): string => new Date().toISOString()

const metadataPayload = (metadata: Record<string, unknown> | undefined): Record<string, unknown> =>
  metadata ? { providerMetadata: metadata } : {}

/** The upstream the router tagged a failure with, so its message can name that relay. */
const failureUpstream = (value: unknown): string | undefined =>
  value && typeof value === 'object' && 'upstream' in value && typeof value.upstream === 'string' ? value.upstream : undefined

/**
 * A failure's message depends on whose account it is: a platform channel's key or balance is not
 * the person's to fix, and a relay's account is named as the relay.
 */
const taskErrorOptions = (task: Task, code: string, extraParams?: MessageParams, upstream?: string): ReturnType<typeof classifyTaskError> => {
  const options = classifyTaskError(code, {
    model: task.model,
    provider: task.provider,
    source: getTaskExecutionBinding(task).source,
    ...(upstream ? { upstream } : {}),
  })
  return extraParams ? { ...options, params: { ...options.params, ...extraParams } } : options
}

/**
 * What the person's own upstream said about this failure, as error params their client shows next
 * to the classified message. The router redacts it and only tags personal connections; a platform
 * channel's words stay in the debug message an operator reads.
 */
const upstreamParams = (task: Task, detail: UpstreamFailureDetail | undefined): MessageParams | undefined => {
  if (!detail || getTaskExecutionBinding(task).source !== 'user') return undefined
  const params = upstreamFailureParams(detail)
  return Object.keys(params).length ? params : undefined
}

/** The host of a result address that has no address anywhere (see RemoteMediaUnreachableError). */
const unreachableOutputHost = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object' || (error as { code?: unknown }).code !== 'REMOTE_MEDIA_UNREACHABLE') return undefined
  const host = (error as { host?: unknown }).host
  return typeof host === 'string' && host ? host : undefined
}

const seconds = (ms: number): number => Math.max(1, Math.round(ms / 1000))

/**
 * Stated in full because the row is what an operator reads: the limit that expired, how long the
 * call really ran, whether the provider had begun answering (a relay that sent its headers had
 * taken the request; one that sent nothing may never have), and why the task was not resubmitted.
 */
const providerTimeoutFailure = (
  task: Task,
  limitMs: number | undefined,
  elapsedMs: number,
  progress: ProviderResponseProgress | undefined,
): Error => {
  const limit = `${seconds(limitMs ?? elapsedMs)}s`
  const elapsed = limitMs !== undefined ? `${seconds(elapsedMs)}s elapsed` : undefined
  const outcome = progress?.headersAfterMs !== undefined
    ? `the response began after ${seconds(progress.headersAfterMs)}s but was not complete within ${limit}`
    : `no response within ${limit}`
  const facts = [elapsed, progress ? `${progress.bytesReceived} bytes received` : undefined].filter(Boolean)
  return new Error(
    `${task.provider} request timed out: ${outcome}${facts.length ? ` (${facts.join(', ')})` : ''}.`
    + ' Whether the provider started a paid generation is unknown, so it was not resubmitted.',
  )
}

const responseProgressDiagnostics = (progress: ProviderResponseProgress | undefined): Record<string, number> => progress
  ? {
      responseBytesReceived: progress.bytesReceived,
      ...(progress.headersAfterMs !== undefined ? { responseHeadersAfterMs: progress.headersAfterMs } : {}),
    }
  : {}

/**
 * A result on a host no resolver here can name is fetched again for longer than other local
 * failures: a resolver outage lasts minutes while a relay's result link lives for most of an hour
 * (su8's were still served 38 minutes on and gone by 77), and the usual retry count ends after
 * about a quarter of an hour. Never fewer tries than other failures get; capped so a schedule
 * configured to zero cannot retry without end.
 */
const UNREACHABLE_OUTPUT_RECOVERY_SECONDS = 40 * 60
const UNREACHABLE_OUTPUT_MAX_RETRIES = 60

const completionRecoveryExhausted = (
  code: string,
  retryCount: number,
  config: Pick<TaskLifecycleConfig, 'providerErrorMaxRetries' | 'retry'>,
): boolean => {
  if (retryCount <= config.providerErrorMaxRetries) return false
  if (code !== 'TASK_OUTPUT_UNREACHABLE') return true
  return retryCount > UNREACHABLE_OUTPUT_MAX_RETRIES
    || scheduledTransportRetrySeconds(retryCount, config.retry) > UNREACHABLE_OUTPUT_RECOVERY_SECONDS
}

const billableActualUsage = (task: Task, actualUsage: ProviderUsage | undefined): ProviderUsage | undefined =>
  actualUsage?.metric === task.cost.usage.metric ? actualUsage : undefined

const terminalCredentialErrorCode = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined
  return new Set([
    'AI_CREDENTIAL_INVALID',
    'AI_CREDENTIAL_MISSING',
    'AI_CREDENTIAL_MODEL_MISMATCH',
    'AI_CREDENTIAL_PROVIDER_MISMATCH',
    'AI_CREDENTIAL_REVOKED',
    'AI_SYSTEM_CREDENTIALS_DISABLED',
    'SYSTEM_MODEL_DISABLED',
    'PROVIDER_REQUEST_TOO_LARGE',
    'PROVIDER_NOT_CONFIGURED',
    'PROVIDER_REQUEST_UNSUPPORTED',
    'MEDIA_REVIEW_NOT_READY',
    'MEDIA_REVIEW_UNAVAILABLE',
  ]).has(error.code) ? error.code : undefined
}

/**
 * A rejected request or credential is the provider's verdict, not a hiccup: retrying it spends the
 * whole backoff budget to arrive at the same answer, with the original message buried under retries.
 * Rate limits and gateway timeouts are deliberately absent here, since those do clear on their own.
 */
const terminalProviderErrorCode = (error: unknown): string | undefined => {
  const status = providerHttpStatus(error)
  return status === 400 || status === 401 || status === 402 || status === 403 ? providerRejectionCode(status, providerErrorCode(error), isProviderQuotaExhausted(error)) : undefined
}

const terminalErrorCode = (error: unknown): string | undefined =>
  terminalCredentialErrorCode(error) ?? terminalProviderErrorCode(error)

/**
 * At submission every HTTP answer is final, rate limits and 5xx included: the provider answered
 * this request without accepting it, and resubmitting it would be a new paid call this task never
 * authorized.
 */
const submissionRejectionCode = (error: unknown): string | undefined => {
  const credentialCode = terminalCredentialErrorCode(error)
  if (credentialCode) return credentialCode
  const status = providerHttpStatus(error)
  return status ? providerRejectionCode(status, providerErrorCode(error), isProviderQuotaExhausted(error)) : undefined
}

export class TaskLifecycle {
  constructor(private readonly dependencies: TaskLifecycleDependencies) {}

  async startTask(task: Task, control: TaskProviderControl = {}): Promise<Task> {
    control.signal?.throwIfAborted()
    const startedAt = nowIso()
    const { error: _error, nextRetryAt: _nextRetryAt, ...taskWithoutTransientFields } = task
    const running = await this.dependencies.taskRepository.update({
      ...taskWithoutTransientFields,
      status: 'running',
      expiresAt: secondsFromNow(this.dependencies.config.maxRunningSeconds),
      startedAt,
      retryCount: 0,
      updatedAt: startedAt,
    })
    await this.recordTaskEvent(running, 'task.started', 'Task started running.')

    // Commit intent before crossing the paid boundary. A second owner may recover the receipt,
    // but an existing intent never authorizes another non-idempotent provider submission.
    const { created, receipt } = await this.dependencies.taskRepository.beginProviderSubmission(running)
    if (!created) return this.resumeReceipt(running, receipt, control)

    let startResult: ProviderStartResult
    const submittedAt = Date.now()
    try {
      startResult = await this.dependencies.taskProvider.start(running, control)
    } catch (error) {
      if (control.signal?.aborted) {
        await this.dependencies.taskRepository.markProviderSubmissionUnknown(running, receipt.submissionToken)
        control.signal.throwIfAborted()
      }
      const diagnostics = providerFailureDiagnostics(error)
      const rejectionCode = submissionRejectionCode(error)
      if (rejectionCode) {
        const upstreamDetail = taggedUpstreamDetail(error)
        await this.dependencies.taskRepository.recordProviderResult(running, receipt.submissionToken, {
          status: 'failed', code: rejectionCode, message: error instanceof Error ? error.message : rejectionCode,
          ...(Object.keys(diagnostics).length ? { metadata: diagnostics } : {}),
          ...(upstreamDetail ? { upstreamDetail } : {}),
        })
        return this.failTask(running, rejectionCode, error, undefined, undefined, diagnostics)
      }
      // No answer, so whether the provider started a paid generation stays unknown and the receipt
      // keeps saying so. This call owned the receipt and has ended, so no late result can arrive to
      // resolve it; waiting for expiry would only hold the same failure back for hours.
      await this.dependencies.taskRepository.markProviderSubmissionUnknown(running, receipt.submissionToken)
      if (isProviderRequestTimeout(error)) {
        const limitMs = providerRequestTimeoutMs(error)
        const elapsedMs = Date.now() - submittedAt
        const progress = providerResponseProgress(error)
        return this.failTask(
          running, 'PROVIDER_REQUEST_TIMEOUT', providerTimeoutFailure(running, limitMs, elapsedMs, progress), undefined, undefined,
          {
            ...diagnostics, elapsedMs, ...(limitMs !== undefined ? { requestTimeoutMs: limitMs } : {}),
            ...responseProgressDiagnostics(progress),
          },
          { timeoutSeconds: seconds(limitMs ?? elapsedMs) },
        )
      }
      return this.failTask(running, 'TASK_SUBMISSION_UNCONFIRMED', error, undefined, undefined, diagnostics)
    }
    const saved = await this.dependencies.taskRepository.recordProviderResult(running, receipt.submissionToken, startResult)
    return this.resumeReceipt(running, saved, control)
  }

  async pollTask(task: Task, control: TaskProviderControl = {}): Promise<Task> {
    control.signal?.throwIfAborted()
    await this.recordTaskEvent(task, 'task.polling', 'Async task was claimed for provider polling.')
    let receipt = await this.dependencies.taskRepository.findProviderReceipt(task)
    if (receipt?.result && receipt.result.status !== 'submitted') return this.resumeReceipt(task, receipt, control)
    if (hasExpired(task)) {
      return this.failTask(task, 'TASK_EXPIRED', 'Task exceeded the maximum running time.')
    }
    if (!receipt) {
      // Legacy async rows can safely recover by their known provider id. Legacy running rows
      // without an id are ambiguous; never infer that the provider did not receive them.
      receipt = (await this.dependencies.taskRepository.beginProviderSubmission(task)).receipt
      if (task.externalTaskId) receipt = await this.dependencies.taskRepository.recordProviderResult(task,
        receipt.submissionToken, { status: 'submitted', externalTaskId: task.externalTaskId })
    }
    if (!receipt.result) {
      await this.dependencies.taskRepository.markProviderSubmissionUnknown(task, receipt.submissionToken)
      return this.waitForSubmission(task)
    }
    if (receipt.result.status === 'submitted' && !task.externalTaskId) return this.resumeReceipt(task, receipt, control)

    let result: ProviderPollResult
    try {
      result = await this.dependencies.taskProvider.poll(task, control)
    } catch (error) {
      control.signal?.throwIfAborted()
      return this.retryPollingTask(task, error)
    }
    if (result.status === 'pending') {
      control.signal?.throwIfAborted()
      return this.markTaskPending(task, result)
    }
    const saved = await this.dependencies.taskRepository.recordProviderResult(task, receipt.submissionToken, result)
    return this.resumeReceipt(task, saved, control)
  }

  private async resumeReceipt(task: Task, receipt: TaskProviderReceipt, control: TaskProviderControl): Promise<Task> {
    control.signal?.throwIfAborted()
    await this.dependencies.taskRepository.assertExecution(task)
    if (!receipt.result) return this.waitForSubmission(task)
    // Every path to a result passes here, so this is where the accepting channel joins the task:
    // each later write keeps it, and poll and cancel go back to it.
    const routed = withTaskRoute(task, 'route' in receipt.result ? parseTaskRoute(receipt.result.route) : undefined)
    return this.handleStartResult(routed, receipt.result, control)
  }

  private async waitForSubmission(task: Task): Promise<Task> {
    const updated = await this.dependencies.taskRepository.update({
      ...task, status: 'running',
      error: localizedErrorFromUnknown('TASK_SUBMISSION_UNKNOWN',
        'Provider submission outcome is unknown; automatic resubmission is disabled.',
        'Provider submission outcome is unknown; automatic resubmission is disabled.'),
      // Checks only local receipt storage. This does not send a generation or polling request.
      nextRetryAt: secondsFromNow(60), updatedAt: nowIso(),
    })
    if (task.error?.code !== 'TASK_SUBMISSION_UNKNOWN') {
      await this.recordTaskEvent(updated, 'task.submission.unknown', 'Submission requires a late receipt or reconciliation.')
    }
    return updated
  }

  async cancelTask(task: Task, onCommitted?: (task: Task) => void): Promise<Task> {
    // Revoke local execution first. Remote cancellation is best effort and cannot
    // resurrect the task or prevent the local cancellation from taking effect.
    const cancelled = await this.dependencies.taskRepository.cancel(task.id, task.accountId)
    if (cancelled.status !== 'cancelled') return cancelled
    onCommitted?.(cancelled)
    await this.recordTaskEvent(cancelled, 'task.cancelled', 'Task was cancelled.')
    await this.releaseTaskHold(cancelled, 'Task cancellation refund.', 'cancelled')
    await this.refundTaskQuota(cancelled)
    return cancelled
  }

  /** A real-person task whose media are all registered goes on to wait for a start slot. */
  async finishPreparation(task: Task): Promise<Task> {
    const { nextRetryAt: _nextRetryAt, error: _error, ...rest } = task
    const queued = await this.dependencies.taskRepository.update({ ...rest, status: 'queued', updatedAt: nowIso() })
    await this.recordTaskEvent(queued, 'task.media_review.ready', 'Registered media are ready; the task is queued.', {
      preparationMs: Math.max(0, Date.parse(queued.updatedAt) - Date.parse(task.createdAt)),
    })
    return queued
  }

  /** Looks again after `seconds`; registering media is asynchronous on the upstream's side. */
  async deferPreparation(task: Task, seconds: number): Promise<Task> {
    return this.dependencies.taskRepository.update({ ...task, nextRetryAt: secondsFromNow(seconds), updatedAt: nowIso() })
  }

  /** Nothing was sent to a provider, so the hold and any quota go back in full. */
  async failPreparation(task: Task, code: string, message: string, params?: MessageParams): Promise<Task> {
    return this.failTask(task, code, new Error(message), undefined, undefined, undefined, params)
  }

  async cancelProviderTask(task: Task, control: TaskProviderControl): Promise<void> {
    control.signal?.throwIfAborted()
    await this.dependencies.taskProvider.cancel?.(task, control)
  }

  /**
   * Terminates a task that outlived `expiresAt`. `pollTask` already applies this rule to async
   * tasks it claims, but a task can also strand in `running` without ever being polled again --
   * a sync task whose process died mid-provider-call, or an async task that never reached a
   * provider id. Without this entry point those rows hold their billing reservation forever and
   * their workflow node spins indefinitely, so the scheduler sweeps them here.
   */
  async expireTask(task: Task, control: TaskProviderControl = {}): Promise<Task> {
    control.signal?.throwIfAborted()
    const receipt = await this.dependencies.taskRepository.findProviderReceipt(task)
    if (receipt?.result && receipt.result.status !== 'submitted') return this.resumeReceipt(task, receipt, control)
    return this.failTask(task, 'TASK_EXPIRED', 'Task exceeded the maximum running time.')
  }

  private async handleStartResult(task: Task, result: TaskProviderResult, control: TaskProviderControl): Promise<Task> {
    if (result.status === 'succeeded') {
      return this.completeTask(task, result.output, result.actualUsage,
        'providerStatus' in result ? result.providerStatus : undefined, result.metadata, control)
    }

    if (result.status === 'failed') {
      return this.failTask(task, result.code, result.message, result.providerStatus, result.metadata, undefined,
        upstreamParams(task, result.upstreamDetail), result.upstream)
    }

    if (result.status === 'cancelled') {
      return this.cancelStartedTask(task, result)
    }

    const nextRetryAt = nextRetryAtFromProviderDelay(result.nextPollAfterSeconds, this.dependencies.config.retry)
    const submittedAt = nowIso()
    const { error: _error, nextRetryAt: _nextRetryAt, ...taskWithoutTransientFields } = task
    const submittedTask: Task = {
      ...taskWithoutTransientFields,
      mode: 'async',
      externalTaskId: result.externalTaskId,
      ...(result.providerStatus ? { providerStatus: result.providerStatus } : {}),
      ...(result.metadata ? { providerMetadata: result.metadata } : {}),
      ...(nextRetryAt ? { nextRetryAt } : {}),
      submittedAt,
      updatedAt: submittedAt,
    }
    const updated = await this.dependencies.taskRepository.update(submittedTask)
    await this.recordTaskEvent(updated, 'task.submitted', 'Async task was submitted to provider.', {
      externalTaskId: result.externalTaskId,
      nextRetryAt: updated.nextRetryAt,
      providerStatus: result.providerStatus,
      ...metadataPayload(result.metadata),
    })
    return updated
  }

  private async markTaskPending(
    task: Task,
    result: Extract<ProviderPollResult, { status: 'pending' }>,
  ): Promise<Task> {
    const timestamp = nowIso()
    const { error: _error, ...taskWithoutError } = task
    const pending: Task = {
      ...taskWithoutError,
      status: 'running',
      retryCount: 0,
      ...(result.providerStatus ? { providerStatus: result.providerStatus } : {}),
      ...(result.metadata ? { providerMetadata: result.metadata } : {}),
      lastPolledAt: timestamp,
      nextRetryAt: nextRetryAtFromPendingDelay(result.nextPollAfterSeconds, this.dependencies.config.retry),
      updatedAt: timestamp,
    }
    const updated = await this.dependencies.taskRepository.update(pending)
    await this.recordTaskEvent(updated, 'task.poll.pending', 'Provider task is still pending.', {
      nextRetryAt: updated.nextRetryAt,
      progress: result.progress,
      providerStatus: result.providerStatus,
      ...metadataPayload(result.metadata),
    })
    return updated
  }

  private async completeTask(
    task: Task,
    providerOutput: NodeExecutionOutput,
    actualUsage: ProviderUsage | undefined,
    providerStatus?: string,
    providerMetadata?: Record<string, unknown>,
    control: TaskProviderControl = {},
  ): Promise<Task> {
    const outputStartedAt = Date.now()
    const billingUsage = billableActualUsage(task, actualUsage)
    const actualCost = actualCostFromUsage(task, billingUsage)
    let finalizedOutput: PersistedTaskOutput
    let processedOutput: PersistedTaskOutput
    try {
      control.signal?.throwIfAborted()
      const receipt = await this.dependencies.taskRepository.findProviderReceipt(task)
      finalizedOutput = preparePersistedTaskOutput(receipt?.finalizedOutput
        ?? await this.dependencies.outputFinalizer.finalize(task, providerOutput, control.signal))
      control.signal?.throwIfAborted()
      if (!receipt?.finalizedOutput || finalizedOutput !== receipt.finalizedOutput) {
        await this.dependencies.taskRepository.saveProviderOutput(task, 'finalizedOutput', finalizedOutput)
      }
      processedOutput = preparePersistedTaskOutput(receipt?.processedOutput
        ?? await this.dependencies.outputPostProcessor.process(task, finalizedOutput, control.signal))
      control.signal?.throwIfAborted()
      if (!receipt?.processedOutput || processedOutput !== receipt.processedOutput) {
        await this.dependencies.taskRepository.saveProviderOutput(task, 'processedOutput', processedOutput)
      }
    } catch (error) {
      control.signal?.throwIfAborted()
      if (error instanceof TaskExecutionLostError) throw error
      const unreachable = unreachableOutputHost(error)
      if (unreachable) {
        // The person's own service handed back an address nobody here can reach: say which one.
        // A platform channel's host stays with the operator (the message names no address there).
        const params = getTaskExecutionBinding(task).source === 'user' ? { host: unreachable } : undefined
        return this.retryCompletion(task, 'TASK_OUTPUT_UNREACHABLE', error, params)
      }
      return this.retryCompletion(task, 'TASK_OUTPUT_FINALIZATION_FAILED', error)
    }
    const output: NodeExecutionOutput = {
      ...processedOutput,
      variables: {
        ...processedOutput.variables,
        actualCost,
      },
    }
    const completedAt = nowIso()
    const { error: _error, nextRetryAt: _nextRetryAt, ...taskWithoutTerminalFields } = task
    const completedTask: Task = {
      ...taskWithoutTerminalFields,
      status: 'succeeded',
      ...(providerStatus ? { providerStatus } : {}),
      ...(providerMetadata ? { providerMetadata } : {}),
      cost: {
        ...task.cost,
        actualCost,
        ...(billingUsage ? { actualUsageAmount: billingUsage.amount } : {}),
      },
      output,
      completedAt,
      ...(task.mode === 'async'
        ? { lastPolledAt: completedAt }
        : task.lastPolledAt
          ? { lastPolledAt: task.lastPolledAt }
          : {}),
      retryCount: 0,
      updatedAt: completedAt,
    }

    const billingCapture = this.taskHoldCaptureInput(completedTask, actualCost, billingUsage)
    let updated: Task
    try {
      updated = await this.completeTaskWithResources(completedTask, output, billingCapture)
    } catch (error) {
      control.signal?.throwIfAborted()
      if (error instanceof TaskExecutionLostError) throw error
      return this.retryCompletion(task, 'TASK_BILLING_FAILED', error)
    }
    if (updated.status !== 'succeeded') return updated
    await this.recordTaskEvent(updated, 'task.succeeded', 'Task completed successfully.', {
      outputProcessingMs: Math.max(0, Date.now() - outputStartedAt),
      actualUsageAmount: billingUsage?.amount,
      outputResourceCount: output.resources.length,
      providerStatus,
      ...metadataPayload(providerMetadata),
    })
    return updated
  }

  private async retryCompletion(task: Task, code: string, error: unknown, params?: MessageParams): Promise<Task> {
    // The paid result is durable. Keep the reservation during bounded local recovery; never
    // retry provider.start or provider.poll merely because output storage/settlement failed.
    const retryCount = (task.retryCount ?? 0) + 1
    if (completionRecoveryExhausted(code, retryCount, this.dependencies.config) || hasExpired(task)) {
      return this.failTask(task, code, error, undefined, undefined, undefined, params)
    }
    const updated = await this.dependencies.taskRepository.update({ ...task,
      error: localizedErrorFromUnknown(code, error, 'Task completion will be retried.', taskErrorOptions(task, code, params)),
      nextRetryAt: nextRetryAtFromTransportError(retryCount, this.dependencies.config.retry),
      retryCount, updatedAt: nowIso(),
    })
    await this.recordTaskEvent(updated, 'task.completion.retry', 'Recovering a saved provider result.', { retryCount, code })
    return updated
  }

  private async cancelStartedTask(
    task: Task,
    result: Extract<ProviderStartResult, { status: 'cancelled' }>,
  ): Promise<Task> {
    const timestamp = nowIso()
    const { nextRetryAt: _nextRetryAt, ...taskWithoutRetry } = task
    const cancelled = await this.dependencies.taskRepository.update({
      ...taskWithoutRetry,
      status: 'cancelled',
      ...(result.providerStatus ? { providerStatus: result.providerStatus } : {}),
      ...(result.metadata ? { providerMetadata: result.metadata } : {}),
      completedAt: timestamp,
      updatedAt: timestamp,
    })
    await this.recordTaskEvent(cancelled, 'task.cancelled', result.message ?? 'Provider cancelled task during start.', {
      providerStatus: result.providerStatus,
      ...metadataPayload(result.metadata),
    })
    await this.releaseTaskHold(cancelled, result.message ?? 'Provider task cancellation refund.', 'cancelled')
    return cancelled
  }

  private outputResources(task: Task, output: NodeExecutionOutput): ReturnType<typeof taskResourceFromOutput>[] {
    return output.resources.map((resource) => taskResourceFromOutput(task.id, task.accountId, resource))
  }

  private async completeTaskWithResources(
    task: Task,
    output: NodeExecutionOutput,
    billingCapture: TaskBillingCaptureInput | undefined,
  ): Promise<Task> {
    const resources = this.outputResources(task, output)
    if (billingCapture && this.dependencies.taskRepository.completeWithBillingCapture) {
      return this.dependencies.taskRepository.completeWithBillingCapture({
        billing: billingCapture,
        resources,
        task,
      })
    }
    if (billingCapture) {
      await this.captureTaskHold(billingCapture)
    }
    if (this.dependencies.taskRepository.completeWithResources) {
      return this.dependencies.taskRepository.completeWithResources(task, resources)
    }
    await this.dependencies.taskRepository.appendResources?.(task.id, resources)
    return this.dependencies.taskRepository.update(task)
  }

  private async retryPollingTask(task: Task, error: unknown): Promise<Task> {
    const terminalCode = terminalErrorCode(error)
    if (terminalCode) return this.failTask(task, terminalCode, error)
    const retryCount = (task.retryCount ?? 0) + 1
    if (retryCount > this.dependencies.config.providerErrorMaxRetries) {
      return this.failTask(task, 'TASK_POLL_RETRY_EXHAUSTED', error)
    }

    const timestamp = nowIso()
    const message = error instanceof Error ? error.message : 'Task provider polling failed.'
    const retried = await this.dependencies.taskRepository.update({
      ...task,
      error: localizedErrorFromUnknown(
        'TASK_POLL_RETRY',
        error,
        'Task provider polling failed.',
        taskErrorOptions(task, 'TASK_POLL_RETRY', upstreamParams(task, taggedUpstreamDetail(error))),
      ),
      lastPolledAt: timestamp,
      nextRetryAt: nextRetryAtFromTransportError(retryCount, this.dependencies.config.retry),
      retryCount,
      updatedAt: timestamp,
    })
    await this.recordTaskEvent(retried, 'task.poll.retry', message, {
      nextRetryAt: retried.nextRetryAt,
      retryCount,
    })
    return retried
  }

  private async failTask(
    task: Task,
    code: string,
    error: unknown,
    providerStatus?: string,
    providerMetadata?: Record<string, unknown>,
    diagnostics?: Record<string, unknown>,
    errorParams?: MessageParams,
    /** Where the failing call went, when the failure is a result rather than a tagged error. */
    upstream = failureUpstream(error),
  ): Promise<Task> {
    const failedAt = nowIso()
    const fallbackMessage = String(error || 'Task execution failed.')
    const message = error instanceof Error ? error.message : fallbackMessage
    const { nextRetryAt: _nextRetryAt, ...taskWithoutRetry } = task
    const thrownDetail = upstreamParams(task, taggedUpstreamDetail(error))
    const params = thrownDetail || errorParams ? { ...thrownDetail, ...errorParams } : undefined
    const failed = await this.dependencies.taskRepository.update({
      ...taskWithoutRetry,
      status: 'failed',
      ...(providerStatus ? { providerStatus } : {}),
      ...(providerMetadata ? { providerMetadata } : {}),
      error: localizedErrorFromUnknown(code, error, fallbackMessage, taskErrorOptions(task, code, params, upstream)),
      completedAt: failedAt,
      ...(task.mode === 'async'
        ? { lastPolledAt: failedAt }
        : task.lastPolledAt
          ? { lastPolledAt: task.lastPolledAt }
          : {}),
      updatedAt: failedAt,
    })
    await this.recordTaskEvent(failed, 'task.failed', message, {
      providerStatus,
      ...metadataPayload(providerMetadata),
      ...diagnostics,
    })
    await this.releaseTaskHold(failed, 'Task failure refund.', code)
    await this.refundTaskQuota(failed)
    return failed
  }

  private taskHoldCaptureInput(
    task: Task,
    actualCost: number,
    actualUsage: ProviderUsage | undefined,
  ): TaskBillingCaptureInput | undefined {
    const holdId = task.cost.billingHoldId
    if (!holdId) {
      return undefined
    }
    return {
      actualAmount: actualCost,
      billingMetric: task.cost.usage.metric,
      description: `${task.kind === 'image_generation' ? 'Image generation' : 'Video generation'} charge`,
      holdId,
      metadata: {
        actualCost,
        actualUsageAmount: actualUsage?.amount,
        billingMetric: task.cost.usage.metric,
        estimatedCost: task.cost.estimatedCost,
        estimatedUsageAmount: task.cost.usage.amount,
        model: task.model,
        provider: task.provider,
        taskId: task.id,
        taskKind: task.kind,
      },
      model: task.model,
      provider: task.provider,
      taskKind: task.kind,
    }
  }

  private async captureTaskHold(input: TaskBillingCaptureInput): Promise<void> {
    if (!this.dependencies.billingService) {
      throw new Error('Task billing service is required to capture a billing hold.')
    }
    await this.dependencies.billingService.captureHold(input)
  }

  private async releaseTaskHold(task: Task, description: string, reason: string): Promise<void> {
    if (this.dependencies.taskRepository.releasesBillingHoldsAtomically) return
    const holdId = task.cost.billingHoldId
    if (!holdId || !this.dependencies.billingService) {
      return
    }
    await this.dependencies.billingService.releaseHold({
      description,
      holdId,
      metadata: {
        billingMetric: task.cost.usage.metric,
        model: task.model,
        provider: task.provider,
        taskId: task.id,
        taskKind: task.kind,
      },
      reason,
    })
  }

  /** A task that produced nothing gives its membership quota back. */
  private async refundTaskQuota(task: Task): Promise<void> {
    if (!task.cost.quota) return
    await this.dependencies.quota?.refundTask(task.accountId, task.kind === 'video_generation' ? 'video' : 'image', task.cost.quota, task.id)
  }

  private async recordTaskEvent(
    task: Task,
    eventType: string,
    message: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await this.dependencies.taskEventLog.record({
      eventType,
      message,
      payload: {
        ...taskEventPayload(task),
        ...payload,
      },
      taskId: task.id,
    }).catch(error => { appLogger.warn({ error, taskId: task.id, eventType }, 'Task audit event write failed.') })
  }
}
