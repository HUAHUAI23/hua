/** User-authorized downloads and separate installation of one version-bound Desktop release. */

import { app } from 'electron'
import electronUpdater, { type AppUpdater, type ProgressInfo, type UpdateInfo, type UpdateCheckResult } from 'electron-updater'
import { gt, valid } from 'semver'
import type { DesktopUpdateState } from './ipc.ts'
import { DesktopUpdateHttpExecutor } from './updates/electron-updater/http-executor.ts'
import { installDesktopUpdateProvider } from './updates/electron-updater/provider.ts'
import { DesktopUpdatePreparationError, downloadFailureDetails } from './update-error.ts'
import type { DesktopUpdateChannel } from './update-channel.ts'
import { ClientReleaseError, ClientReleaseSource, type ReleaseDecision } from './client-release.ts'
import { readPackagedCloud } from './cloud-environment.ts'
import { resolveHuaHome } from './paths.ts'
import { UpdateSpaceError, updateSpaceCheck } from './update-space.ts'
import { UpdateState } from './update-state.ts'
import { InvalidArtifactError, verifyDesktopArtifact } from './updates/electron-updater/artifact.ts'
import { selectUpdateChannel } from './updates/electron-updater/channel.ts'
import { clearPendingDownload, discardDesktopUpdate } from './updates/electron-updater/discard.ts'

const { autoUpdater } = electronUpdater

/** Owns one updater target until its download and installation settle. */
export class DesktopUpdateCoordinator {
  private current: DesktopUpdateState = { phase: 'idle' }
  private release: { kind: 'none' } | { kind: 'checked' | 'downloaded' | 'handed-off'; version: string } = { kind: 'none' }
  private readonly provider?: ReturnType<typeof installDesktopUpdateProvider>
  private decision: ReleaseDecision = { kind: 'none' }
  private manualCheck = false
  private checking: AbortController | undefined
  private page: string | undefined
  private retryHeader: string | undefined
  private disposed = false
  private generation = 0
  private switching = 0
  private downloadGeneration = 0
  private switchTail: Promise<void> = Promise.resolve()
  private cancellation: UpdateCheckResult['cancellationToken']
  private configurationError: 'startup' | 'cleanup' | undefined
  private checkOperation: Promise<DesktopUpdateState> | undefined
  private downloadOperation: Promise<DesktopUpdateState> | undefined
  private installOperation: Promise<DesktopUpdateState> | undefined

  private readonly onProgress = (progress: ProgressInfo): void => {
    if (this.downloadGeneration !== this.generation || this.downloadOperation === undefined || this.downloaded) return
    const percent = Math.min(100, Math.max(0, progress.percent))
    this.setState({ phase: percent >= 100 ? 'verifying' : 'downloading', ...this.target(), percent })
  }

  private readonly onDownloaded = (info: UpdateInfo): void => {
    if (this.downloadGeneration !== this.generation || this.downloadOperation === undefined || info.version !== this.candidate) return
    this.release = { kind: 'downloaded', version: info.version }
  }

  private readonly onError = (error: Error): void => {
    // Check/download promises own their failures. Installation can fail after quitAndInstall returns.
    if (this.current.phase === 'installing') {
      this.setState(this.failure(error, 'install'))
    }
  }

  /**
   * @param publish - Receives observable states for every Desktop window.
   * @param beforeRestart - Requests confirmation and calls the verifier under the admission lock before stopping the Host.
   * @param updater - Process-owned Electron updater, replaceable at the network/platform test boundary.
   * @param enabled - Whether this process has a packaged update source.
   * @param currentVersion - Actual installed application version.
   * @param downloadResult - Once per completed download attempt, including platform preparation failures.
   * @param channel - Initial runtime channel; omitted test/local callers retain nightly.
   * @param discard - Clears settled library targets and platform resources before another channel is used.
   * @param history - Persistent state for packaged installations or a local test directory.
   * @param checkSpace - Checks the signed download size or the installation and backup volumes.
   * @param checkRelease - Local qualification source for an injected NSIS updater.
   */
  constructor(
    private readonly publish: (state: DesktopUpdateState) => DesktopUpdateState,
    private readonly beforeRestart: (verify: () => Promise<void>, afterCountdown: boolean) => Promise<boolean>,
    private readonly updater: AppUpdater = autoUpdater,
    private readonly enabled: () => boolean = () => false,
    private readonly currentVersion: () => string = () => app.getVersion(),
    private readonly downloadResult?: (success: boolean, reason?: string) => void,
    private channel: DesktopUpdateChannel = 'nightly',
    private readonly discard: (updater: AppUpdater) => Promise<void> = discardDesktopUpdate,
    checkRelease?: (channel: DesktopUpdateChannel, signal: AbortSignal) => Promise<ReleaseDecision>,
    private readonly history?: UpdateState,
    private readonly checkSpace = updater === autoUpdater ? updateSpaceCheck(updater, resolveHuaHome()) : undefined,
  ) {
    if (updater === autoUpdater) {
      // electron-updater omits this internal transport property from its public declarations.
      // Real-Electron qualification exercises the pinned dependency integration.
      const transportOwner = updater as AppUpdater & { httpExecutor: DesktopUpdateHttpExecutor }
      transportOwner.httpExecutor = new DesktopUpdateHttpExecutor(
        Number(process.env.DSH_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        (authInfo, callback) => { updater.emit('login', authInfo, callback) },
      )
      const state = this.history ??= new UpdateState(app.getPath('userData'))
      checkRelease = async (channel, signal) => {
        if (channel === 'develop') throw new Error('desktop update: unsupported release channel')
        const cloud = await readPackagedCloud(process.resourcesPath)
        this.page = cloud.environment === 'none' ? undefined : cloud.downloadPageUrl
        return new ClientReleaseSource(cloud, {
          channel, platform: 'windows', arch: 'x64', currentVersion: this.currentVersion(),
        }, state).check(signal)
      }
    }
    if (checkRelease) {
      const check = checkRelease
      this.provider = installDesktopUpdateProvider(updater, this.currentVersion, () => {
        if (!this.checking) throw new Error('desktop update: no active check')
        return check(this.channel, AbortSignal.any([this.checking.signal, AbortSignal.timeout(
          Number(process.env.DSH_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        )]))
      })
    }
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    selectUpdateChannel(this.updater, channel)
    this.updater.on('download-progress', this.onProgress)
    this.updater.on('update-downloaded', this.onDownloaded)
    this.updater.on('error', this.onError)
  }

  /** Latest observable state; complete download identity remains main-process-owned. */
  get state(): DesktopUpdateState { return this.current }

  /** Signed metadata for the current optional release. */
  get optionalRelease() {
    return this.decision.kind === 'optional' ? this.decision.release : undefined
  }

  /** Whether the current signed policy requires an update. */
  get mandatory(): boolean { return this.decision.kind === 'mandatory' }

  /** The package owns the fallback URL independently of the remote manifest. */
  get downloadPage(): string | undefined { return this.page }

  /** Retry-After for the failed manifest request, kept out of renderer state. */
  get retryAfter(): string | undefined { return this.retryHeader }

  /** Reason ordinary updates are suspended, independently of the last operation result. */
  get configurationFailure(): 'startup' | 'cleanup' | undefined { return this.configurationError }

  /** Selected runtime channel, including while a new feed is being checked. */
  get selectedChannel(): DesktopUpdateChannel { return this.channel }

  /** Revision captured by confirmations so channel changes invalidate old user actions. */
  get revision(): number { return this.generation }

  /**
   * Suspend ordinary updates when settings or previous-target cleanup are invalid.
   * @param detail - File path and safe diagnostic, without document contents.
   * @param reason - Startup validation or retirement of a previous target.
   */
  suspendConfiguration(detail: string, reason: 'startup' | 'cleanup' = 'startup'): void {
    this.configurationError = reason
    this.setState({ phase: 'error', failedOperation: 'configuration', message: detail })
  }

  /**
   * Persist a UI choice, retire the old target, and check the selected feed.
   * Accepted choices serialize; installation cannot start while any choice is pending.
   * Persistence failure leaves the previous channel and target intact. Cleanup failure
   * suspends updates until another explicit switch successfully retires the target.
   * @param channel - Validated UI choice.
   * @param persist - Atomic settings save; rejects before a choice is applied on failure.
   * @returns Whether the selection changed; healthy repeated choices preserve the current operation.
   */
  switchChannel(
    channel: DesktopUpdateChannel,
    persist: () => Promise<void>,
  ): Promise<'applied' | 'unchanged'> {
    this.assertLive()
    if (this.installOperation !== undefined || this.current.phase === 'installing' || this.release.kind === 'handed-off') {
      return Promise.reject(new Error('desktop update: installation is in progress'))
    }
    this.switching++
    const operation = this.switchTail.then(async () => {
      this.assertLive()
      if (channel === this.channel && this.configurationError === undefined) return 'unchanged' as const
      await persist()
      this.generation++
      this.checking?.abort()
      this.cancellation?.cancel()
      await Promise.allSettled([this.checkOperation, this.downloadOperation])
      this.assertLive()
      this.release = { kind: 'none' }
      this.decision = { kind: 'none' }
      this.cancellation = undefined
      try { await this.discard(this.updater) } catch (error) {
        this.suspendConfiguration('desktop update: could not retire the previous update', 'cleanup')
        throw error
      }
      this.channel = channel
      selectUpdateChannel(this.updater, channel)
      this.configurationError = undefined
      this.setState({ phase: 'checking' })
      const result = await this.doCheck()
      if (result.phase === 'error') this.setState(result)
      return 'applied' as const
    }).finally(() => { this.switching-- })
    this.switchTail = operation.then(() => {}).catch(() => { /* The caller reports this selection's failure; later choices may retry. */ })
    return operation
  }

  /**
   * Check metadata without downloading, joining any current check.
   * @param manual - Publish check failures unless the user can install or retry a download.
   * @returns The check result, including failures that leave the current action intact.
   */
  async check(manual = false): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.configurationError !== undefined || this.switching > 0
      || this.downloadOperation !== undefined || this.installOperation !== undefined || this.release.kind === 'handed-off'
      || (!this.provider && (this.downloaded || (!manual && this.downloadFailed)))) return this.current
    this.manualCheck ||= manual
    this.checkOperation ??= Promise.resolve().then(() => this.doCheck())
      .finally(() => { this.checkOperation = undefined; this.manualCheck = false })
    const result = await this.checkOperation
    if (manual && result.failedOperation === 'check' && !result.invalidManifest && !this.downloaded && !this.downloadFailed) this.setState(result)
    return result
  }

  /**
   * Cancel only the active transfer, leaving its checked metadata available.
   * @param version - Version displayed when the user requested cancellation.
   */
  cancelDownload(version: string): void {
    if (this.current.phase === 'downloading' && version === this.candidate) this.cancellation?.cancel()
  }

  /**
   * @param version - Version shown in the user's download confirmation.
   * @param revision - Revision captured by the download confirmation; omitted uses the current target.
   * @returns Download readiness or failure, without authorizing installation.
   */
  async download(version: string, revision = this.generation): Promise<DesktopUpdateState> {
    this.assertLive()
    if (revision !== this.generation || this.configurationError !== undefined || this.switching > 0) return this.current
    if (this.downloaded || this.installOperation !== undefined) return this.current
    const generation = this.generation
    this.downloadGeneration = generation
    this.downloadOperation ??= Promise.resolve().then(async () => {
      await this.checkOperation
      if (generation !== this.generation) return this.current
      this.assertLive()
      if (this.candidate === undefined) throw new Error('desktop update: no checked update is available')
      if (version !== this.candidate) throw new Error('desktop update: download confirmation is stale')
      // A cancelled token is single-use. Retries need the same runtime class as the pinned updater.
      if (this.cancellation?.cancelled) {
        const Token = this.cancellation.constructor as new () => NonNullable<UpdateCheckResult['cancellationToken']>
        this.cancellation = new Token()
      }
      const token = this.cancellation
      this.setState({ phase: 'downloading', version, percent: 0 })
      try {
        if (this.decision.kind !== 'none' && this.checkSpace) await this.checkSpace(this.decision.release.length)
        if (generation !== this.generation) return this.current
        this.assertLive()
        if (!token?.cancelled) await this.updater.downloadUpdate(token)
        if (token?.cancelled) return await this.discardDownload(version, generation)
        if (generation !== this.generation || this.disposed) return this.current
        if (!this.downloaded) throw new Error('desktop update: platform preparation did not report readiness')
        await this.verifyArtifact()
        if (token?.cancelled) return await this.discardDownload(version, generation)
        if (generation !== this.generation) return this.current
        this.downloadResult?.(true)
        return this.setState({ phase: 'ready', version })
      } catch (error) {
        if (generation !== this.generation || this.disposed) return this.current
        this.release = { kind: 'checked', version }
        if (token?.cancelled) return this.discardDownload(version, generation)
        this.downloadResult?.(false, error instanceof DesktopUpdatePreparationError ? error.kind : 'download_failed')
        if (error instanceof InvalidArtifactError) return this.discardDownload(version, generation, error)
        if (error instanceof Error && 'code' in error && error.code === 'ERR_CHECKSUM_MISMATCH') {
          return this.discardDownload(version, generation, new InvalidArtifactError(error))
        }
        return this.setState(this.failure(error, 'download'))
      }
    }).finally(() => { this.downloadOperation = undefined })
    return this.downloadOperation
  }

  /**
   * Install a prepared target after a separate user confirmation.
   * @param version - Exact version displayed in the confirmation, never a renderer-selected URL.
   * @param revision - Revision captured when the confirmation began; omitted uses the current target.
   * @param afterCountdown - A main-process countdown already confirmed this restart.
   * @returns Installation handoff or a recoverable preparation error.
   */
  async install(version: string, revision = this.generation, afterCountdown = false): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.checkOperation) {
      await this.checkOperation
      this.assertLive()
    }
    if (revision !== this.generation) return this.current
    if (this.configurationError !== undefined || this.switching > 0) throw new Error('desktop update: channel selection is not ready')
    if (!this.downloaded || this.downloadOperation !== undefined || version !== this.candidate) throw new Error('desktop update: confirmed target is not ready')
    this.installOperation ??= Promise.resolve().then(async () => {
      this.setState({ phase: 'installing', version })
      try {
        let verification: Promise<void> | undefined
        const verify = () => verification ??= this.verifyInstallation()
        if (!await this.beforeRestart(verify, afterCountdown)) return this.setState({ phase: 'ready', version })
        await verify()
        this.assertLive()
        if (this.decision.kind !== 'none' && this.history) {
          await this.history.setInstallation({
            from: this.currentVersion(), to: version, sha256: this.decision.release.sha256, startedAt: new Date().toISOString(),
          })
          this.assertLive()
        }
        this.release = { kind: 'handed-off', version }
        this.updater.quitAndInstall(true, true)
        return this.current
      } catch (error) {
        if (error instanceof InvalidArtifactError) {
          return this.discardDownload(version, revision, error)
        }
        if (this.current.phase === 'error' && this.current.failedOperation === 'install') return this.current
        return this.setState(this.failure(error, 'install'))
      }
    }).finally(() => { this.installOperation = undefined })
    return this.installOperation
  }

  /** Remove owned listeners and prevent pending library operations from publishing into closed UI. */
  dispose(): void {
    this.disposed = true
    this.cancellation?.cancel()
    this.checking?.abort()
    this.updater.off('download-progress', this.onProgress)
    this.updater.off('update-downloaded', this.onDownloaded)
    // Pending updater promises can still emit EventEmitter errors during shutdown.
    void Promise.allSettled([this.checkOperation, this.downloadOperation, this.installOperation, this.switchTail])
      .then(() => { this.updater.off('error', this.onError) })
  }

  private async discardDownload(version: string, generation: number, invalid?: InvalidArtifactError): Promise<DesktopUpdateState> {
    const stale = () => generation !== this.generation || this.disposed
    if (stale()) return this.current
    this.release = { kind: 'checked', version }
    try {
      await clearPendingDownload(this.updater)
    } catch (error) {
      if (stale()) return this.current
      return this.setState(this.failure(error, 'download'))
    }
    if (stale()) return this.current
    if (invalid) return this.setState(this.failure(invalid, 'download'))
    return this.setState({ phase: 'available', version })
  }

  private async verifyInstallation(): Promise<void> {
    await this.verifyArtifact()
    await this.checkSpace?.('install')
    this.assertLive()
  }

  private async verifyArtifact(): Promise<void> {
    if (this.decision.kind !== 'none') await verifyDesktopArtifact(this.updater, this.decision.release)
    this.assertLive()
  }

  private get candidate(): string | undefined { return this.release.kind === 'none' ? undefined : this.release.version }

  private get downloaded(): boolean { return this.release.kind === 'downloaded' || this.release.kind === 'handed-off' }

  private get downloadFailed(): boolean { return this.current.phase === 'error' && this.current.failedOperation === 'download' }

  private assertLive(): void {
    if (this.disposed) throw new Error('desktop update: coordinator is disposed')
  }

  private setState(state: DesktopUpdateState): DesktopUpdateState {
    if (!this.disposed) {
      this.current = state
      this.publish(state)
    }
    return state
  }

  private failure(error: unknown, failedOperation: 'check' | 'download' | 'install'): DesktopUpdateState {
    return { phase: 'error', ...this.target(), failedOperation,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof UpdateSpaceError ? { missingBytes: error.missingBytes } : {}),
      ...(error instanceof ClientReleaseError && error.code === 'HUA_UPDATE_MANIFEST_INVALID' ? { invalidManifest: true } : {}),
      ...(error instanceof InvalidArtifactError ? { invalidArtifact: true } : {}),
      ...(failedOperation === 'download' ? downloadFailureDetails(error) : {}),
      ...(error instanceof DesktopUpdatePreparationError ? {
        preparationFailure: error.kind,
        ...(error.technicalDetails === undefined ? {} : { technicalDetails: error.technicalDetails }),
      } : {}) }
  }

  private target(): { version?: string } {
    return this.candidate === undefined ? {} : { version: this.candidate }
  }

  private async doCheck(): Promise<DesktopUpdateState> {
    const generation = this.generation
    this.retryHeader = undefined
    try {
      this.assertLive()
      if (!this.enabled()) throw new Error('desktop update: this application has no packaged update source')
      this.checking = new AbortController()
      const result = await this.updater.checkForUpdates()
      if (generation !== this.generation || this.disposed) return this.current
      if (result === null) throw new Error('desktop update: no check result was returned')
      const version = result.updateInfo.version
      if (valid(version) === null) throw new Error('desktop update: feed version is invalid')
      const decision = this.provider?.decision(result.updateInfo) ?? { kind: 'none' }
      if (this.history && !this.downloaded && !this.downloadFailed) {
        const { failed } = await this.history.read()
        if (generation !== this.generation) return this.current
        this.assertLive()
        if (!this.manualCheck && failed?.version === version && failed.count >= 2) {
          this.decision = { kind: 'none' }
          this.release = { kind: 'none' }
          return this.setState({ phase: 'idle' })
        }
      }
      const previous = this.decision
      this.decision = decision
      this.cancellation = result.cancellationToken
      // A policy change must reach the windows even when the install or retry action stays the same.
      if ((this.downloaded || this.downloadFailed) && previous.kind !== 'none' && decision.kind !== 'none'
        && this.candidate === version && previous.release.sha256 === decision.release.sha256
        && previous.release.length === decision.release.length) {
        if (previous.kind !== decision.kind) this.setState(this.current)
        return this.current
      }
      this.release = result.isUpdateAvailable && gt(version, this.currentVersion())
        ? { kind: 'checked', version } : { kind: 'none' }
      return this.setState(this.candidate === undefined ? { phase: 'idle' } : { phase: 'available', version })
    } catch (error) {
      if (generation !== this.generation || this.disposed) return this.current
      if (error instanceof ClientReleaseError && (error.status === 429 || error.status === 503)) {
        this.retryHeader = error.retryAfter ?? undefined
      }
      return this.failure(error, 'check')
    } finally {
      this.checking = undefined
    }
  }
}
