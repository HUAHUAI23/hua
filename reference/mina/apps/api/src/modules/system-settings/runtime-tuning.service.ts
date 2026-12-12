import {
  RUNTIME_TUNING_LIMITS,
  RuntimeTuningConfigSchema,
  SaveRuntimeTuningSchema,
  type RuntimeTuningConfig,
  type RuntimeTuningView,
  type SaveRuntimeTuning,
} from '@mina/contracts/modules/admin'
import { apiEnv } from '../../config/env'
import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { StoredRuntimeTuning, StoredSettingRow, SystemSettingsRepository } from './system-settings.repository'

/**
 * Another module's settings kept fresh by this refresh: its rows are read in the same
 * statement, so the module adds no query and no timer of its own.
 */
export interface RuntimeTuningCompanion {
  keys: readonly string[]
  apply(rows: readonly StoredSettingRow[]): void
}

const DEFAULT_REFRESH_MS = 15_000
const CHANGE_CHANNEL = 'runtime-tuning'
const conflict = () => new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', { fallbackMessage: 'Configuration changed. Reload before saving again.', messageKey: 'api_error_system_settings_conflict' })
const clamp = (value: number, limits: { min: number; max: number }) => Math.min(Math.max(value, limits.min), limits.max)

/** The environment's values, brought inside the editable ranges. */
export const runtimeTuningDefaults = (env: typeof apiEnv = apiEnv): RuntimeTuningConfig => {
  const L = RUNTIME_TUNING_LIMITS
  const pollIntervalSeconds = clamp(env.taskPollDefaultIntervalSeconds, L.taskPollIntervalSeconds)
  return RuntimeTuningConfigSchema.parse({
    chat: {
      maxConcurrentRuns: clamp(env.chatMaxConcurrentRuns, L.chatMaxConcurrentRuns),
      freeChatRunsPerAccount: 3,
      agentRunsPerAccount: 2,
    },
    platformModel: { concurrency: clamp(env.aiAdmissionConcurrency, L.modelConcurrency), maxWaiting: clamp(env.aiAdmissionMaxWaiting, L.modelMaxWaiting) },
    userModel: { concurrency: clamp(env.aiUserAdmissionConcurrency, L.userModelConcurrency), maxWaiting: clamp(env.aiUserAdmissionMaxWaiting, L.modelMaxWaiting) },
    tasks: {
      startOnCreate: env.taskStartOnCreate,
      startConcurrency: clamp(env.taskStartConcurrency, L.taskConcurrency),
      pollConcurrency: clamp(env.taskPollConcurrency, L.taskConcurrency),
      claimBatchSize: clamp(env.taskPollBatchSize, L.taskClaimBatchSize),
      pollIntervalSeconds,
      pollMaxIntervalSeconds: Math.max(pollIntervalSeconds, clamp(env.taskPollMaxIntervalSeconds, L.taskPollMaxIntervalSeconds)),
      providerErrorMaxRetries: clamp(env.taskProviderErrorMaxRetries, L.taskProviderErrorMaxRetries),
      maxRunningSeconds: clamp(env.taskMaxRunningSeconds, L.taskMaxRunningSeconds),
    },
  })
}

/**
 * Concurrency and scheduling limits read on hot paths (every model call, every scheduler
 * tick), so they are served from memory. Each replica reloads them periodically; a save
 * applies at once on the saving replica and, with Redis, is announced to the others.
 */
export class RuntimeTuningService {
  #stored: StoredRuntimeTuning | undefined
  #current: RuntimeTuningConfig
  #timer: ReturnType<typeof setInterval> | undefined
  #stopChanges: (() => void) | undefined
  #refreshing: Promise<void> | undefined
  #refreshAgain = false
  readonly #refreshMs: number

  constructor(
    private readonly repository: Pick<SystemSettingsRepository, 'getRuntimeTuning' | 'saveRuntimeTuning' | 'getRuntimeTuningWith'>,
    private readonly defaults: RuntimeTuningConfig = runtimeTuningDefaults(),
    private readonly options: {
      refreshMs?: number
      bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>
      logger?: Pick<AppLogger, 'warn'>
      companion?: RuntimeTuningCompanion
    } = {},
  ) {
    this.#current = structuredClone(defaults)
    this.#refreshMs = options.refreshMs ?? DEFAULT_REFRESH_MS
  }

  /** The effective limits. Never blocks: before the first load it returns the defaults. */
  current(): RuntimeTuningConfig { return this.#current }

  start(): void {
    if (this.#timer) return
    void this.refresh()
    this.#timer = setInterval(() => void this.refresh(), this.#refreshMs)
    this.#timer.unref?.()
    this.#stopChanges = this.options.bridge?.subscribe(CHANGE_CHANNEL, () => void this.refresh())
  }

  stop(): void {
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#stopChanges?.()
    this.#stopChanges = undefined
  }

  refresh(): Promise<void> {
    // A read already in flight may predate the change that triggered this call: read again after it.
    if (this.#refreshing) {
      this.#refreshAgain = true
      return this.#refreshing
    }
    this.#refreshing = (async () => {
      do {
        this.#refreshAgain = false
        try { this.#apply(await this.#read()) }
        // Keep serving the last known limits; the next refresh retries.
        catch (error) { (this.options.logger ?? appLogger).warn({ error }, 'Runtime tuning refresh failed.') }
      } while (this.#refreshAgain)
      // Cleared in the same turn as the last check: a later call starts a new read, never joins a finished one.
      this.#refreshing = undefined
    })()
    return this.#refreshing
  }

  async #read(): Promise<StoredRuntimeTuning | undefined> {
    const companion = this.options.companion
    if (!companion || !this.repository.getRuntimeTuningWith) return this.repository.getRuntimeTuning()
    const { runtime, rows } = await this.repository.getRuntimeTuningWith(companion.keys)
    try { companion.apply(rows) }
    catch (error) { (this.options.logger ?? appLogger).warn({ error }, 'Applying companion settings failed.') }
    return runtime
  }

  async view(actor: AuthActor): Promise<RuntimeTuningView> {
    assertAdmin(actor)
    await this.refresh()
    return this.#view()
  }

  async save(actor: AuthActor, raw: SaveRuntimeTuning): Promise<RuntimeTuningView> {
    assertAdmin(actor)
    const input = SaveRuntimeTuningSchema.parse(raw)
    return this.#write(actor, input.expectedRevision, input.config)
  }

  async reset(actor: AuthActor, expectedRevision: number): Promise<RuntimeTuningView> {
    assertAdmin(actor)
    // A tombstone keeps the revision moving, so a stale form cannot recreate the override.
    return this.#write(actor, expectedRevision, null)
  }

  async #write(actor: AuthActor, expectedRevision: number, config: RuntimeTuningConfig | null): Promise<RuntimeTuningView> {
    const next = { config, revision: expectedRevision + 1, updatedAt: new Date().toISOString() }
    if (!await this.repository.saveRuntimeTuning({ ...next, expectedRevision, actorId: actor.userId })) throw conflict()
    this.#apply(next)
    this.options.bridge?.publish(CHANGE_CHANNEL, { revision: next.revision })
    return this.#view()
  }

  #apply(stored: StoredRuntimeTuning | undefined): void {
    // Never step back to an older revision a slow read returned after a newer save.
    if (stored && this.#stored && stored.revision < this.#stored.revision) return
    this.#stored = stored
    this.#current = structuredClone(stored?.config ?? this.defaults)
  }

  #view(): RuntimeTuningView {
    return {
      source: this.#stored?.config ? 'database' : 'env',
      revision: this.#stored?.revision ?? 0,
      config: structuredClone(this.#current),
      defaults: structuredClone(this.defaults),
      propagationSeconds: Math.ceil(this.#refreshMs / 1000),
      ...(this.#stored ? { updatedAt: this.#stored.updatedAt } : {}),
    }
  }
}
