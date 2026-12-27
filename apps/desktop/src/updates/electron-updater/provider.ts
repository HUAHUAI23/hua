/** Adapts signed release decisions to the pinned electron-updater NSIS downloader. */
import type { AppUpdater, ResolvedUpdateFileInfo, UpdateInfo } from 'electron-updater'
import { Provider, type ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import type { ReleaseDecision } from '../../client-release.ts'

/** The downloader and the mandatory window must refer to the same checked manifest. */
export class DesktopUpdateProvider extends Provider<UpdateInfo> {
  private readonly decisions = new WeakMap<UpdateInfo, ReleaseDecision>()

  constructor(
    runtime: ProviderRuntimeOptions,
    private readonly currentVersion: () => string,
    private readonly check: () => Promise<ReleaseDecision>,
  ) {
    super(runtime)
  }

  override async getLatestVersion(): Promise<UpdateInfo> {
    const decision = await this.check()
    const release = decision.kind === 'none' ? undefined : decision.release
    const name = release ? `Hua-${release.version}-win-x64.exe` : ''
    // 6.8.9 types require sha512, but the executor selects sha2 only when sha512 is absent.
    const info = {
      version: release?.version ?? this.currentVersion(),
      files: release ? [{ url: name, size: release.length, sha2: release.sha256 }] : [],
      path: name,
      releaseDate: release?.publishedAt ?? '',
    } as object as UpdateInfo
    this.decisions.set(info, decision)
    return info
  }

  /**
   * @param info - Metadata returned by this provider for a single check.
   * @returns The validated decision associated with that exact result.
   */
  decision(info: UpdateInfo): ReleaseDecision {
    const decision = this.decisions.get(info)
    if (!decision) throw new Error('desktop update: unknown release')
    return decision
  }

  override resolveFiles(info: UpdateInfo): ResolvedUpdateFileInfo[] {
    const decision = this.decision(info)
    if (decision.kind === 'none') return []
    return info.files.map(file => ({ url: new URL(decision.release.url), info: file }))
  }
}

/**
 * @param updater - NSIS updater with its HTTP executor installed.
 * @param currentVersion - Version to report on an empty channel.
 * @param check - Reads the signed release for the selected channel.
 * @returns Provider owning the association between checks and artifacts.
 */
export function installDesktopUpdateProvider(
  updater: AppUpdater,
  currentVersion: () => string,
  check: () => Promise<ReleaseDecision>,
): DesktopUpdateProvider {
  // These integration fields are private in electron-updater 6.8.9.
  const owner = updater as object as {
    clientPromise: Promise<DesktopUpdateProvider>
    createProviderRuntimeOptions(): ProviderRuntimeOptions
  }
  const provider = new DesktopUpdateProvider(owner.createProviderRuntimeOptions(), currentVersion, check)
  owner.clientPromise = Promise.resolve(provider)
  updater.disableDifferentialDownload = true
  updater.disableWebInstaller = true
  return provider
}
