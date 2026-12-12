/** Filesystem ownership for the Electron-managed desktop installation. */

import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve the Electron-owned profile while retaining the shared installation home.
 * @param dshHome - Harness home shared with npm-installed dsh.
 * @param profileDirectory - Absolute development profile override.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(dshHome: string = resolveDshHome(), profileDirectory?: string): DesktopPaths {
  const profile = profileDirectory ?? join(dshHome, 'profiles', 'desktop')
  return { profile, lock: join(profile, 'lock') }
}
