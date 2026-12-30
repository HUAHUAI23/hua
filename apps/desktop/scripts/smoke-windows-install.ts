/** Silent installation and same-directory replacement of the final Windows package. */
import { execFileSync, spawnSync } from 'node:child_process'
import { globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

function installerReport(directory: string): string {
  const cwd = process.env.LOCALAPPDATA
  if (!cwd) return '\nCannot locate installer reports without LOCALAPPDATA'
  const root = directory.toLowerCase()
  try {
    for (const path of globSync('*-updater/installer-logs/{directory,extract}-failure-*.log', { cwd })) {
      const report = readFileSync(join(cwd, path), 'utf8')
      for (const [, value] of report.matchAll(/^(?:Source|Destination): (.+)$/gmu)) {
        const target = value!.toLowerCase()
        if (target === root || target.startsWith(root + '.new-') || target.startsWith(root + '.old-')) {
          return `\n${basename(path)}\n${report}`
        }
      }
    }
  } catch (error) {
    return `\nCannot read installer report: ${String(error)}`
  }
  return '\nNo matching installer report'
}

/**
 * @param directory Private directory whose executable paths must match, including 8.3 aliases.
 * @param phase Verify the detector, require natural exit before replacement, or report cleanup diagnostics.
 */
export function checkWindowsProcesses(directory: string, phase: 'probe' | 'replace' | 'cleanup'): void {
  execFileSync('pwsh', [
    '-NoProfile', '-NonInteractive', '-File', join(import.meta.dirname, 'smoke-windows-processes.ps1'),
    '-Directory', directory, '-Phase', phase,
  ], { stdio: 'inherit', timeout: 20_000, windowsHide: true })
}

/**
 * @param artifact Final NSIS executable, reused for both installations.
 * @param directory Private installation directory.
 * @param home User data shared by both launches.
 * @param replace Whether the installer must replace the existing directory.
 */
export function installWindowsPackage(artifact: string, directory: string, home: string, replace: boolean): void {
  const root = realpathSync.native(directory)
  const env = { ...process.env, HUA_HOME: home, DSH_HOME: join(home, 'dsh') }
  if (replace) checkWindowsProcesses(root, 'replace')
  // NSIS requires /D last. Keep both runs confined to the same private directory.
  const args = ['/S', `/D=${root}`]
  const previous = statSync(root, { bigint: true }).ino
  const start = Date.now()
  const result = spawnSync(artifact, args, { env, stdio: 'inherit', timeout: 120_000, windowsHide: true })
  const summary = `desktop acceptance: Windows installer ${args.join(' ')} in ${Date.now() - start}ms, exit=${result.status}, signal=${result.signal}`
  console.log(summary)
  if (result.error || result.status !== 0 || result.signal !== null) {
    const report = installerReport(root)
    console.error(`desktop acceptance: Windows installer diagnostics${report}`)
    throw new Error(`${summary}, error=${String(result.error)}${report}`, { cause: result.error })
  }
  if (replace && statSync(root, { bigint: true }).ino === previous) {
    throw new Error('desktop acceptance: Windows installer did not replace the original installation directory')
  }
}
