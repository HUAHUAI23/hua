import { Cron } from 'croner'

import { appLogger, type AppLogger } from '../lib/logger/logger'
import type { ChatService } from '../modules/chat/chat.service'
import type { TasksService } from '../modules/tasks/tasks.service'
import type { WorkflowsService } from '../modules/workflows/workflows.service'
import type { ScriptStagesService } from '../modules/screenwriting/services/script-stages.service'

interface BackgroundSchedulerInput {
  knowledgeTasks?: { reconcile(): Promise<void> }
  billingService?: { reconcileKnowledgeUsageHolds(): Promise<void> }
  /** Lifts timed blacklist entries whose deadline has passed. */
  adminUsersService?: { releaseExpiredBlocks(): Promise<number> }
  /** Discards uploads that were started and never finished. */
  mediaObjectService?: { cleanupExpiredUploading(cutoffIso: string): Promise<unknown> }
  /** Reclaims the bytes of deletions whose retention has run out. */
  storageLifecycleService?: { sweep(): Promise<unknown>; sweepOverage?(): Promise<unknown>; sweepRuntimeRetention?(): Promise<unknown> }
  chatService: Pick<ChatService, 'reconcileAssistantRuns'>
  studioOperationsService?: { reconcile(): Promise<number> }
  cronPattern: string
  storageSweepIntervalMs?: number
  now?: () => number
  logger?: AppLogger
  screenwritingService?: Pick<ScriptStagesService, 'reconcileStepRuns'>
  tasksService: TasksService
  workflowsService: WorkflowsService
  /** 真人素材备案: submits, watches and releases registrations. */
  mediaReviewEngine?: { advance(onSettled: (taskIds: string[]) => Promise<unknown>): Promise<void> }
  /** Settles, expires and withdraws open payments (leased per payment, shared across replicas). */
  payments?: { advance(): Promise<void> }
  /** The creative market: settlements, rankings, trial clean-up (claimed per row, shared across replicas). */
  market?: { advance(): Promise<void> }
  /** Free chat: removes conversations deleted past their undo window. */
  freeChat?: { advance(): Promise<unknown> }
  /** Help assistant: builds a due search index (claimed per build, shared across replicas). */
  productHelp?: { advance(): Promise<unknown> }
  /** Agent sessions: missed job events, deadlines, deferred wakes, expired sessions. */
  agents?: { advance(): Promise<unknown> }
  /** Compositions: joins queued clips, one at a time in this process. */
  mediaCompositions?: { advance(): Promise<unknown> }
  mediaPreviews?: { advance(): Promise<unknown> }
}

export class BackgroundTaskScheduler {
  #stopped = false
  #runningPhases = new Set<string>()
  #inFlight = new Set<Promise<void>>()
  #nextStorageSweepAt = 0
  #job: Cron | undefined
  readonly #logger: AppLogger

  constructor(private readonly input: BackgroundSchedulerInput) {
    this.#logger = input.logger ?? appLogger
  }

  start(): void {
    if (this.#job) {
      return
    }

    this.#stopped = false
    void this.tick()
    this.#job = new Cron(
      this.input.cronPattern,
      {
        catch: (error) => {
          this.#logger.error({ error }, 'Background task scheduler cron failed.')
        },
        name: 'mina-background-task-scheduler',
        // Each phase has its own guard; task methods reserve bounded slots before awaiting.
        protect: false,
      },
      () => this.tick(),
    )
  }

  stop(): void {
    this.#stopped = true
    this.#job?.stop()
    this.#job = undefined
  }

  /** Stop scheduling first, then let shutdown wait for a bounded drain. */
  async drain(timeoutMs: number): Promise<boolean> {
    this.stop()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        Promise.allSettled([...this.#inFlight]).then(() => true),
        new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs) }),
      ])
    } finally { if (timer) clearTimeout(timer) }
  }

  async tick(): Promise<void> {
    if (this.#stopped) return
    // Slow external calls must not delay polling, expiry or recovery. The three
    // task entry points enforce shared process-wide slot budgets themselves.
    await Promise.all([
      this.runPhase('startQueuedTasks', () => this.input.tasksService.startQueuedTasks(), true),
      this.runPhase('pollAsyncTasks', () => this.input.tasksService.pollAsyncTasks(), true),
      this.runPhase('failExpiredTasks', () => this.input.tasksService.failExpiredTasks(), true),
      this.runPhase('advancePreparingTasks', () => this.input.tasksService.advancePreparingTasks(), true),
      this.runPhase('advanceMediaReviews', async () => this.input.mediaReviewEngine?.advance(ids =>
        this.#stopped ? Promise.resolve() : this.input.tasksService.advancePreparingTasks(ids))),
      this.runPhase('advancePayments', async () => this.input.payments?.advance()),
      this.runPhase('advanceMarket', async () => this.input.market?.advance()),
      this.runPhase('advanceFreeChat', async () => this.input.freeChat?.advance()),
      this.runPhase('advanceProductHelp', async () => this.input.productHelp?.advance()),
      this.runPhase('advanceAgents', async () => this.input.agents?.advance()),
      this.runPhase('advanceMediaCompositions', async () => this.input.mediaCompositions?.advance()),
      this.runPhase('advanceMediaPreviews', async () => this.input.mediaPreviews?.advance()),
      this.runPhase('reconcileRunningRuns', () => this.input.workflowsService.reconcileRunningRuns()),
      this.runPhase('reconcileStudioOperations', async () => this.input.studioOperationsService?.reconcile()),
      this.runPhase('reconcileAssistantRuns', () => this.input.chatService.reconcileAssistantRuns()),
      this.runPhase('reconcileStepRuns', async () => this.input.screenwritingService?.reconcileStepRuns()),
      this.runPhase('reconcileKnowledgeTasks', async () => this.input.knowledgeTasks?.reconcile()),
      this.runPhase('reconcileKnowledgeUsageHolds', async () => this.input.billingService?.reconcileKnowledgeUsageHolds()),
      this.runPhase('releaseExpiredBlocks', async () => this.input.adminUsersService?.releaseExpiredBlocks()),
      this.runPhase('runtimeRetention', async () => this.input.storageLifecycleService?.sweepRuntimeRetention?.()),
    ])
    // Preserve the existing producer-before-cleanup barrier across overlapping
    // ticks. A subsequent change can relax it only with per-object write fencing.
    if (this.#stopped || this.#inFlight.size > 0) return
    const now = (this.input.now ?? Date.now)()
    if (now < this.#nextStorageSweepAt) return
    this.#nextStorageSweepAt = now + (this.input.storageSweepIntervalMs ?? 300_000)
    await this.runPhase('storageCleanup', async () => {
      await this.runPhase('cleanupExpiredUploads', async () =>
        this.input.mediaObjectService?.cleanupExpiredUploading(new Date(now).toISOString()))
      // Before the purge: files the overage pass moves are in the bin, not yet due for deletion.
      await this.runPhase('enforceStorageOverage', async () => this.input.storageLifecycleService?.sweepOverage?.())
      await this.runPhase('purgeExpiredStorage', async () => this.input.storageLifecycleService?.sweep())
    })
  }

  private runPhase(phase: string, run: () => Promise<unknown>, selfBounded = false): Promise<void> {
    if (this.#stopped || (!selfBounded && this.#runningPhases.has(phase))) return Promise.resolve()
    if (!selfBounded) this.#runningPhases.add(phase)
    const work = Promise.resolve().then(() => this.#stopped ? undefined : run()).then(() => {}).catch(error => {
      this.#logger.error({ error, phase }, 'Background task scheduler phase failed.')
    }).finally(() => {
      this.#inFlight.delete(work)
      if (!selfBounded) this.#runningPhases.delete(phase)
    })
    this.#inFlight.add(work)
    return work
  }
}
