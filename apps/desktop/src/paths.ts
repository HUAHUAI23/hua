/** Filesystem ownership for the Hua desktop installation. */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { brand } from './brand.ts'

/** Stable desktop installation paths under the Hua home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/** Resolve the product data directory without consulting the harness default home. */
export function resolveHuaHome(
  value: string | undefined = process.env[brand.dataEnvironmentVariable],
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const explicit = value?.trim()
  if (explicit === '~') return homedir()
  if (explicit?.startsWith('~/') || explicit?.startsWith('~\\')) return resolve(homedir(), explicit.slice(2))
  if (explicit) return resolve(explicit)
  if (platform === 'win32') {
    const appData = environment.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming')
    return join(appData, brand.productName)
  }
  return join(homedir(), brand.dataDirectory)
}

/**
 * Resolve the Electron-owned profile under Hua's independent data directory.
 * @param huaHome - Resolved Hua home, defaulting to the Hua-only user directory.
 * @param profileDirectory - Absolute development profile override.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(huaHome: string = resolveHuaHome(), profileDirectory?: string): DesktopPaths {
  const profile = profileDirectory ?? join(huaHome, 'profiles', brand.profile)
  return { profile, lock: join(profile, 'lock') }
}
