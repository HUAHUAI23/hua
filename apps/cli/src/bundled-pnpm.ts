/** Locate the pnpm that an installation ships for plugin operations. */

import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProfileContext } from '@deepseek-ai/dsh-app-boot'

/**
 * Select the installation's own pnpm when the user has none on `PATH`.
 * @param path - Executable search path of this process.
 * @param resolve - Module resolver of the installation; it throws when the package is absent.
 * @returns Invocation through the current Node, or undefined when `PATH` has pnpm or the installation ships none.
 */
export function bundledPnpm(
  path = process.env.PATH ?? '',
  resolve: (specifier: string) => string = specifier => import.meta.resolve(specifier),
): ProfileContext['packageManager'] {
  const names = process.platform === 'win32' ? ['pnpm.exe', 'pnpm.cmd'] : ['pnpm']
  if (path.split(delimiter).some(dir => dir !== '' && names.some(name => existsSync(join(dir, name))))) return undefined
  let manifest: string
  try {
    manifest = resolve('pnpm')
  } catch {
    // ERR_MODULE_NOT_FOUND: the optional package is not installed; the operation then reports the missing pnpm.
    return undefined
  }
  // pnpm exports only its package.json.
  return { command: process.execPath, args: [fileURLToPath(new URL('bin/pnpm.mjs', manifest))], env: {} }
}
