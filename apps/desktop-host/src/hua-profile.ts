/** Fail Desktop startup when the Hua profile's product bundle was skipped. */

import { basename } from 'node:path'
import { loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import type { HuaDataFailure } from './types.ts'

const HUA_BUNDLE = '@hua/hua-base'

/** Stable Host-to-Desktop classification for an unavailable Hua profile bundle. */
export class HuaProfileStartupError extends Error {
  readonly failureKind = 'hua-profile' as const

  /**
   * @param bundleName - Unavailable built-in Hua profile bundle.
   * @param reason - Resolver diagnostic retained for the crash report.
   */
  constructor(bundleName: string, reason: string) {
    super(`HUA_PROFILE_BUNDLE_UNAVAILABLE: ${bundleName}: ${reason}`)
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
   * @param failure - Database error code and migration identity when available.
   * @param cause - Original failure for the Host diagnostic.
   */
  constructor(readonly failure: HuaDataFailure, cause: unknown) {
    super('Hua database startup failed', { cause })
    this.name = 'HuaDataStartupError'
  }
}

/**
 * Upgrade the Hua database before reading any profile patches or starting plugins.
 * @param projectDir - Profile directory whose basename identifies the profile.
 * @param installAnchor - Installed CLI manifest used to resolve profile bundles.
 * @returns The loaded profile after the database connection has closed.
 */
export async function loadDesktopProfile(projectDir: string, installAnchor: string) {
  if (basename(projectDir) === 'hua') {
    const { upgradeHuaDatabase, HuaDbError } = await import('@hua/hua-base/migrations')
    try {
      const version = process.env.DSH_CLIENT_VERSION
      if (!version) throw new Error('Missing Desktop client version')
      upgradeHuaDatabase(version)
    } catch (cause) {
      if (cause instanceof HuaDbError) {
        throw new HuaDataStartupError({ failureKind: 'hua-data', code: cause.code, ...cause.migration }, cause)
      }
      // SQLite can reject a corrupt file while enabling WAL, before quick_check.
      const corrupt = cause instanceof Error && 'errcode' in cause && (cause.errcode === 11 || cause.errcode === 26)
      throw new HuaDataStartupError({ failureKind: 'hua-data', code: corrupt ? 'HUA_DB_CORRUPT' : 'HUA_DB_OPEN_FAILED' }, cause)
    }
  }
  return loadProfileDirectory('dsh', projectDir, installAnchor)
}
