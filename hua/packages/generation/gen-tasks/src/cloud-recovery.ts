/** 云端生成任务重启对账、只读按键恢复、取消竞争与未知结果（`unknown`）契约及 fake（CLD-CLIENT §3.5、§8）。 */

import type { AccountBinding } from '@hua/account'
import type { CloudTaskDisplayPhase, GenTaskStatus } from '@hua/contracts'
import type { ConnectionRoute } from '@hua/generation'
import type { GenTaskId } from '@hua/ids'
import type { ProviderPoll, ProviderStart, ProviderTask } from '@hua/provider-callers'
import { GenTaskError, type TaskCaller } from './index.ts'

/** 云端任务入队时固化的账号与环境绑定（对应 `gen_tasks` v4 的 `cloud_account_id` / `cloud_environment`）。 */
export interface CloudTaskBinding {
  readonly accountId: string
  readonly environment: string
}

/** 重启扫描 `submitting`（缺 `provider_task_id`）云端任务时的单条对账输入。 */
export interface CloudSubmittingRecoveryInput {
  readonly taskId: GenTaskId
  readonly submissionToken: string
  readonly binding: CloudTaskBinding
  readonly task: ProviderTask
  readonly cancelRequestedAt?: number | null
  readonly resolveRoute: (signal: AbortSignal, binding: CloudTaskBinding) => Promise<ConnectionRoute>
  readonly caller: Pick<TaskCaller, 'queryByToken'>
  readonly signal: AbortSignal
}

/** 重启对账 `submitting` 云端任务的确定性结果，绝不自动通过 `POST /media/tasks` 重提或探测。 */
export type CloudTaskRecoveryOutcome =
  | {
    readonly kind: 'paused'
    readonly reason: 'signed_out' | 'offline' | 'account_mismatch' | 'environment_mismatch'
  }
  | {
    readonly kind: 'recovered'
    readonly providerTaskId?: string
    readonly receipt: ProviderStart
    /** 若重启前已记录 `cloud_cancel_requested_at` 且远端仍在途，恢复后立即按找回的网关 ID 发起取消。 */
    readonly resumeCancel: boolean
  }
  | {
    readonly kind: 'unknown'
    readonly errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN'
  }

/**
 * 判断当前登录身份与在线状态是否允许恢复或轮询指定云端任务。
 * @param current - `ctx.huaAccount.current()` 当前身份绑定。
 * @param online - 当前账号会话是否在线可发请求。
 * @param expected - 任务持久化固化的云端账号与环境。
 * @returns 不匹配或离线时返回暂停原因；匹配且在线时返回 `null`。
 */
export function checkCloudTaskBinding(
  current: Pick<AccountBinding, 'accountId' | 'environment'> | null,
  online: boolean,
  expected: CloudTaskBinding,
): Extract<CloudTaskRecoveryOutcome, { kind: 'paused' }>['reason'] | null {
  if (!current) return 'signed_out'
  if (current.environment !== expected.environment) return 'environment_mismatch'
  if (String(current.accountId) !== expected.accountId) return 'account_mismatch'
  if (!online) return 'offline'
  return null
}

/**
 * 计算云端生成任务在任务卡上的展示阶段（区分排队、生成中、取消待确认、核账中、下载中与各终态）。
 * @param state - 本机任务状态与可选的取消意图、网关核账标记。
 * @returns 界面可直接本地化展示的 {@link CloudTaskDisplayPhase}。
 */
export function deriveCloudTaskDisplayPhase(state: {
  readonly status: GenTaskStatus
  readonly cancelRequestedAt?: number | null
  readonly reconciling?: boolean
}): CloudTaskDisplayPhase {
  switch (state.status) {
    case 'queued':
      return 'queued'
    case 'submitting':
    case 'running':
      if (state.reconciling) return 'reconciling'
      if (state.cancelRequestedAt !== undefined && state.cancelRequestedAt !== null) return 'cancel_pending'
      return 'running'
    case 'downloading':
      return 'downloading'
    case 'succeeded':
      return 'succeeded'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
    case 'unknown':
      return 'unknown'
  }
}

/**
 * 按 CLD-CLIENT §3.5 与 §8 对缺网关 ID 的 `submitting` 云端任务执行只读按键对账。
 * 报价是否过期或是否存在取消意图均不阻断只读查询；404 或查询失败统一进入 `unknown`。
 * @param input - 待恢复任务、原账号绑定、路由解析器与网关 caller。
 * @returns `paused`（不发请求）、`recovered`（找回原回执）或 `unknown`（`HUA_TASK_SUBMISSION_UNKNOWN`）。
 */
export async function reconcileCloudSubmittingTask(
  input: CloudSubmittingRecoveryInput,
  currentAccount: Pick<AccountBinding, 'accountId' | 'environment'> | null,
  online: boolean,
): Promise<CloudTaskRecoveryOutcome> {
  input.signal.throwIfAborted()
  const pauseReason = checkCloudTaskBinding(currentAccount, online, input.binding)
  if (pauseReason !== null) {
    return { kind: 'paused', reason: pauseReason }
  }
  if (!input.caller.queryByToken || !input.submissionToken) {
    return { kind: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' }
  }
  let receipt: ProviderStart | undefined
  try {
    const route = await input.resolveRoute(input.signal, input.binding)
    input.signal.throwIfAborted()
    receipt = await input.caller.queryByToken(input.task, {
      ...route,
      submissionToken: input.submissionToken,
      cloudAccountId: input.binding.accountId,
      cloudEnvironment: input.binding.environment,
    })
  } catch (error) {
    input.signal.throwIfAborted()
    void error
    return { kind: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' }
  }
  if (!receipt || (receipt.status === 'running' && !receipt.providerTaskId)) {
    return { kind: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' }
  }
  const hasCancelIntent = input.cancelRequestedAt !== undefined && input.cancelRequestedAt !== null
  return {
    kind: 'recovered',
    ...(receipt.providerTaskId === undefined ? {} : { providerTaskId: receipt.providerTaskId }),
    receipt,
    resumeCancel: hasCancelIntent && receipt.status === 'running' && receipt.providerTaskId !== undefined,
  }
}

/** 内存态云端任务恢复与取消竞争 fake 记录。 */
export interface FakeRecoverableCloudTask {
  readonly taskId: GenTaskId
  readonly binding: CloudTaskBinding
  readonly task: ProviderTask
  status: GenTaskStatus
  submissionToken: string
  providerTaskId?: string
  cancelRequestedAt?: number
  reconciling: boolean
  errorCode?: string
  outputs?: ProviderStart['outputs']
}

/**
 * 内存态云端任务恢复协调器 fake：覆盖请求未送达（404 → `unknown`）、丢失 202 按键查回、换号暂停、
 * 取消待确认（202）与交付抢先的竞争契约，无需真实进程崩溃即可复用断言。
 */
export class FakeCloudTaskRecovery {
  private readonly records = new Map<GenTaskId, FakeRecoverableCloudTask>()
  private currentAccount: Pick<AccountBinding, 'accountId' | 'environment'> | null = null
  private online = false

  constructor(
    private readonly caller: TaskCaller,
    private readonly resolveRoute: (
      taskId: GenTaskId,
      submissionToken: string,
      signal: AbortSignal,
      binding: CloudTaskBinding,
    ) => Promise<ConnectionRoute>,
    private readonly createToken: () => string,
    private readonly now: () => number = Date.now,
  ) {}

  /** 更新当前 Host 登录身份与在线状态。 */
  setSession(account: Pick<AccountBinding, 'accountId' | 'environment'> | null, online = account !== null): void {
    this.currentAccount = account
    this.online = account !== null && online
  }

  /** 读取一条任务的当前投影。 */
  get(taskId: GenTaskId): FakeRecoverableCloudTask | undefined {
    const row = this.records.get(taskId)
    return row ? { ...row } : undefined
  }

  /** 计算任务卡展示阶段。 */
  displayPhase(taskId: GenTaskId): CloudTaskDisplayPhase {
    const row = this.require(taskId)
    return deriveCloudTaskDisplayPhase(row)
  }

  /** 模拟提交键已落库（`submitting`），可选立即调用 `caller.start` 或在发出前/丢失 202 时中断。 */
  async stageSubmission(input: {
    readonly taskId: GenTaskId
    readonly binding: CloudTaskBinding
    readonly task: ProviderTask
    readonly submissionToken?: string
    readonly mode: 'crash_before_send' | 'drop_202_after_send' | 'normal'
    readonly signal?: AbortSignal
  }): Promise<FakeRecoverableCloudTask> {
    const signal = input.signal ?? new AbortController().signal
    const submissionToken = input.submissionToken ?? this.createToken()
    const record: FakeRecoverableCloudTask = {
      taskId: input.taskId,
      binding: input.binding,
      task: input.task,
      status: 'submitting',
      submissionToken,
      reconciling: false,
    }
    this.records.set(input.taskId, record)
    if (input.mode === 'crash_before_send') {
      return { ...record }
    }
    const route = await this.resolveRoute(input.taskId, submissionToken, signal, input.binding)
    const started = await this.caller.start(input.task, {
      ...route,
      submissionToken,
      cloudAccountId: input.binding.accountId,
      cloudEnvironment: input.binding.environment,
    })
    if (input.mode === 'drop_202_after_send') {
      return { ...record }
    }
    this.applyStartReceipt(record, started)
    return { ...record }
  }

  /** 记录用户的取消意图；已拿到网关 ID 时调用 `caller.cancel`，若交付抢先则保留成功结果。 */
  async requestCancel(taskId: GenTaskId, signal = new AbortController().signal): Promise<FakeRecoverableCloudTask> {
    const row = this.require(taskId)
    if (row.status === 'queued') {
      row.status = 'cancelled'
      row.errorCode = 'HUA_TASK_CANCELLED'
      return { ...row }
    }
    row.cancelRequestedAt ??= this.now()
    if (row.status === 'running' && row.providerTaskId) {
      if (!this.caller.cancel) throw new GenTaskError('HUA_TASK_CANCEL_UNCONFIRMED')
      const pause = checkCloudTaskBinding(this.currentAccount, this.online, row.binding)
      if (pause !== null) return { ...row }
      const route = await this.resolveRoute(row.taskId, row.submissionToken, signal, row.binding)
      try {
        await this.caller.cancel(row.task, {
          ...route,
          providerTaskId: row.providerTaskId,
          cloudAccountId: row.binding.accountId,
          cloudEnvironment: row.binding.environment,
        })
        row.status = 'cancelled'
        row.reconciling = false
        row.errorCode = 'HUA_TASK_CANCELLED'
      } catch (_unconfirmedOrRaceWonByDelivery) {
        await this.pollOnce(taskId, signal)
      }
    }
    return { ...row }
  }

  /** 重启后对账一条在途任务：绝不用 POST 重提；有取消意图时在查回原 ID 后继续取消。 */
  async recover(taskId: GenTaskId, signal = new AbortController().signal): Promise<CloudTaskRecoveryOutcome> {
    const row = this.require(taskId)
    if (row.status === 'running' && row.providerTaskId) {
      const pause = checkCloudTaskBinding(this.currentAccount, this.online, row.binding)
      if (pause !== null) return { kind: 'paused', reason: pause }
      if (row.cancelRequestedAt !== undefined) {
        await this.requestCancel(taskId, signal)
      } else {
        await this.pollOnce(taskId, signal)
      }
      const after = this.require(taskId)
      return {
        kind: 'recovered',
        ...(after.providerTaskId === undefined ? {} : { providerTaskId: after.providerTaskId }),
        receipt: {
          status: after.status === 'succeeded' || after.status === 'cancelled' || after.status === 'failed'
            ? after.status
            : 'running',
          ...(after.providerTaskId === undefined ? {} : { providerTaskId: after.providerTaskId }),
          ...(after.outputs === undefined ? {} : { outputs: after.outputs }),
        },
        resumeCancel: false,
      }
    }
    const outcome = await reconcileCloudSubmittingTask(
      {
        taskId: row.taskId,
        submissionToken: row.submissionToken,
        binding: row.binding,
        task: row.task,
        ...(row.cancelRequestedAt === undefined ? {} : { cancelRequestedAt: row.cancelRequestedAt }),
        resolveRoute: (opSignal, binding) => this.resolveRoute(row.taskId, row.submissionToken, opSignal, binding),
        caller: this.caller,
        signal,
      },
      this.currentAccount,
      this.online,
    )
    if (outcome.kind === 'unknown') {
      row.status = 'unknown'
      row.errorCode = outcome.errorCode
      return outcome
    }
    if (outcome.kind === 'recovered') {
      this.applyStartReceipt(row, outcome.receipt)
      if (outcome.resumeCancel) {
        await this.requestCancel(taskId, signal)
      }
    }
    return outcome
  }

  /** 按已恢复的网关 ID 执行一次只读轮询。 */
  async pollOnce(taskId: GenTaskId, signal = new AbortController().signal): Promise<ProviderPoll> {
    const row = this.require(taskId)
    if (!row.providerTaskId || !this.caller.poll) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const pause = checkCloudTaskBinding(this.currentAccount, this.online, row.binding)
    if (pause !== null) throw new GenTaskError('HUA_TASK_ROUTE_UNAVAILABLE')
    const route = await this.resolveRoute(row.taskId, row.submissionToken, signal, row.binding)
    const polled = await this.caller.poll(row.task, {
      ...route,
      providerTaskId: row.providerTaskId,
      cloudAccountId: row.binding.accountId,
      cloudEnvironment: row.binding.environment,
    })
    row.reconciling = polled.reconciling ?? false
    if (polled.status === 'succeeded') {
      row.status = 'succeeded'
      row.outputs = polled.outputs
      delete row.errorCode
    } else if (polled.status === 'cancelled') {
      row.status = 'cancelled'
      row.errorCode = 'HUA_TASK_CANCELLED'
    } else if (polled.status === 'failed') {
      row.status = 'failed'
      row.errorCode = polled.errorCode ?? 'HUA_GEN_PROVIDER_FAILED'
    } else {
      row.status = 'running'
    }
    return polled
  }

  /** 仅在用户显式确认可能重复收费（`confirmUnknown: true`）后，才允许为 `unknown` 任务分配新键重试。 */
  retryUnknown(taskId: GenTaskId, options: { readonly confirmUnknown?: boolean } = {}): FakeRecoverableCloudTask {
    const row = this.require(taskId)
    if (row.status !== 'unknown' || options.confirmUnknown !== true) {
      throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    row.status = 'queued'
    row.submissionToken = this.createToken()
    delete row.providerTaskId
    delete row.cancelRequestedAt
    delete row.errorCode
    row.reconciling = false
    return { ...row }
  }

  private applyStartReceipt(row: FakeRecoverableCloudTask, receipt: ProviderStart): void {
    if (receipt.providerTaskId !== undefined) row.providerTaskId = receipt.providerTaskId
    row.reconciling = receipt.reconciling ?? false
    if (receipt.status === 'succeeded') {
      row.status = 'succeeded'
      row.outputs = receipt.outputs
      delete row.errorCode
    } else if (receipt.status === 'cancelled') {
      row.status = 'cancelled'
      row.errorCode = 'HUA_TASK_CANCELLED'
    } else if (receipt.status === 'failed') {
      row.status = 'failed'
      row.errorCode = receipt.errorCode ?? 'HUA_GEN_PROVIDER_FAILED'
    } else {
      row.status = 'running'
    }
  }

  private require(taskId: GenTaskId): FakeRecoverableCloudTask {
    const row = this.records.get(taskId)
    if (!row) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    return row
  }
}
