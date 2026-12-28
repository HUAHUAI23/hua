/** Stop Desktop startup if the Hua bundle or its database is unavailable. */

import { basename } from 'node:path'
import { loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import type { HuaDataFailure } from './types.ts'

const HUA_BUNDLE = '@hua/hua-base'

/** Stable Host-to-Desktop classification for an unavailable Hua profile bundle. */
export class HuaProfileStartupError extends Error {
  readonly failureKind = 'hua-profile' as const

  /**
   * @param bundleName - Unavailable built-in Hua profile bundle.
   * @param reason - Bundle loading diagnostic retained for the crash report.
   * @param options - Original import failure when the migration entry cannot load.
   */
  constructor(bundleName: string, reason: string, options?: ErrorOptions) {
    super(`HUA_PROFILE_BUNDLE_UNAVAILABLE: ${bundleName}: ${reason}`, options)
  }
}

/** A loaded profile and the bundles that could not contribute to it. */
export interface DesktopLoadedProfile {
  readonly name: string
  readonly dir?: string
  readonly layers?: readonly { readonly packageName: string; readonly packageDir: string }[]
  readonly skippedBundles: readonly { readonly packageName: string; readonly reason: string }[]
}

/**
 * Format loaded profile, resolved bundle locations, and skipped bundle diagnostics for Host stderr logs.
 * @param profile - Loaded Desktop profile.
 * @param installAnchor - Installation package manifest used as the primary bundle anchor.
 * @returns Multi-line diagnostic summary ending with a trailing newline.
 */
export function formatProfileStartupDiagnostic(profile: DesktopLoadedProfile, installAnchor: string): string {
  const layers = (profile.layers ?? []).map(layer => `${layer.packageName}=>${layer.packageDir}`).join(', ')
  return [
    `dsh desktop host: profile=${profile.name} dir=${profile.dir ?? '(unknown)'} installAnchor=${installAnchor}`,
    `dsh desktop host: resolvedBundles=[${layers}]`,
    `dsh desktop host: skippedBundles=${JSON.stringify(profile.skippedBundles)}`,
  ].join('\n') + '\n'
}

/** Stop the Desktop Host before an incomplete Hua profile can run as baseline DSH. */
export function assertHuaProfileReady(profile: DesktopLoadedProfile): void {
  if (profile.name !== 'hua') return
  const skipped = profile.skippedBundles.find(bundle => bundle.packageName === HUA_BUNDLE)
  if (skipped !== undefined) {
    throw new HuaProfileStartupError(HUA_BUNDLE, skipped.reason)
  }
}

/** The shell receives only recovery fields outside the private diagnostic. */
export class HuaDataStartupError extends Error {
  /**
   * @param failure - Database error code with migration identity or estimated backup size when available.
   * @param cause - Original failure for the Host diagnostic.
   */
  constructor(readonly failure: HuaDataFailure, cause: unknown) {
    super('Hua database startup failed', { cause })
    this.name = 'HuaDataStartupError'
  }
}

async function importMigrations() {
  return import('@hua/hua-base/migrations').catch((cause: unknown) => {
    throw new HuaProfileStartupError(HUA_BUNDLE, String(cause), { cause })
  })
}

/** Covers the bounded exit of a Host whose desktop shell crashed, so reopening the application succeeds. */
const PREVIOUS_HOST_EXIT_MS = 20_000

/**
 * Take exclusive use of the Hua data directory until this process exits. Call before {@link loadDesktopProfile},
 * which may restore or upgrade the database.
 * @param projectDir - Profile directory whose basename identifies the profile; other profiles own no Hua data.
 * @param waitMs - Maximum wait for a previous Host to exit. A command-line task is reported immediately.
 * @param signal - Shell lifetime, when supplied. Otherwise only the wait limit applies.
 * @throws HuaProfileStartupError if the migration entry cannot load, or HuaDataStartupError while another process
 * uses the directory.
 */
export async function claimDesktopData(projectDir: string, waitMs = PREVIOUS_HOST_EXIT_MS, signal?: AbortSignal): Promise<void> {
  if (basename(projectDir) !== 'hua') return
  const { claimHuaData, HuaDataInUseError } = await importMigrations()
  try {
    await claimHuaData('desktop', waitMs, signal)
  } catch (cause) {
    signal?.throwIfAborted()
    throw new HuaDataStartupError(cause instanceof HuaDataInUseError
      ? { failureKind: 'hua-data', code: cause.code, ...(cause.holder === undefined ? {} : { program: cause.holder.program }) }
      : { failureKind: 'hua-data', code: 'HUA_DB_OPEN_FAILED' }, cause)
  }
}

/**
 * Upgrade the Hua database before reading any profile patches or starting plugins.
 * @throws HuaProfileStartupError if the migration entry cannot load, or HuaDataStartupError if the upgrade fails.
 * @param projectDir - Profile directory whose basename identifies the profile.
 * @param installAnchor - Installed CLI manifest used to resolve profile bundles.
 * @param backupFile - One user-confirmed backup to restore before migrations.
 * @param signal - Shell lifetime, when supplied. Cancellation stops startup before restore and upgrade.
 * @returns The loaded profile after the database connection has closed.
 */
export async function loadDesktopProfile(projectDir: string, installAnchor: string, backupFile?: string, signal?: AbortSignal) {
  if (basename(projectDir) === 'hua') {
    const { upgradeHuaDatabase, HuaDbError } = await importMigrations()
    signal?.throwIfAborted()
    try {
      const version = process.env.DSH_CLIENT_VERSION
      if (!version) throw new Error('Missing Desktop client version')
      upgradeHuaDatabase(version, backupFile)
    } catch (cause) {
      if (cause instanceof HuaDbError) {
        throw new HuaDataStartupError({
          failureKind: 'hua-data', code: cause.code, ...cause.migration,
          ...(cause.requiredBytes === undefined ? {} : { requiredBytes: cause.requiredBytes }),
        }, cause)
      }
      // SQLite can reject a corrupt file while enabling WAL, before quick_check.
      const corrupt = cause instanceof Error && 'errcode' in cause && (cause.errcode === 11 || cause.errcode === 26)
      throw new HuaDataStartupError({ failureKind: 'hua-data', code: corrupt ? 'HUA_DB_CORRUPT' : 'HUA_DB_OPEN_FAILED' }, cause)
    }
  }
  return loadProfileDirectory('dsh', projectDir, installAnchor)
}
