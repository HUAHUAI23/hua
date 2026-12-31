/** Keep Electron's open files outside the directory which startup recovery can rename. */
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { homedir } from 'node:os'

function physicalPath(path: string): string {
  if (existsSync(path)) return realpathSync.native(path)
  const parent = dirname(path)
  return parent === path ? path : join(physicalPath(parent), basename(path))
}

function contains(home: string, path: string): boolean {
  const child = relative(home, path)
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`)
}

/**
 * Set Chromium's profile before the single-instance lock, logs and browser sessions use it.
 * @param app - Electron application before ready.
 * @param home - Resolved Hua data directory. Recovery refuses the filesystem root and the user's home.
 */
export function configureElectronData(app: Pick<Electron.App, 'getPath' | 'setPath'>, home: string): void {
  const directory = physicalPath(home)
  if (directory === dirname(directory) || directory === physicalPath(homedir())) return
  const userData = app.getPath('userData')
  if (!contains(home, userData) && !contains(directory, physicalPath(userData))) return
  const profile = join(dirname(directory), `${basename(directory)}-Electron`)
  if (contains(directory, physicalPath(profile))) throw new Error('Electron profile resolves inside the Hua data directory')
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
}
