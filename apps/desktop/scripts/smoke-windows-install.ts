/** Silent installation and same-directory replacement of the final Windows package. */
import { execFileSync, spawnSync } from 'node:child_process'
import { globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'

// Electron's exit alone does not cover helpers launched from the installed runtime.
const waitForExit = `
$ErrorActionPreference = 'Stop'
$deadline = [Diagnostics.Stopwatch]::StartNew()
foreach ($p in Get-Process) {
  if ($p.Path -and $p.Path.StartsWith($env:HUA_INSTALL_ROOT, [StringComparison]::OrdinalIgnoreCase)) {
    Write-Host "desktop acceptance: waiting for $($p.Path) (PID $($p.Id))"
    if (!$p.WaitForExit([Math]::Max(0, 10000 - [int]$deadline.ElapsedMilliseconds))) {
      throw "Installed process still running: $($p.Path) (PID $($p.Id))"
    }
  }
}
Write-Host 'desktop acceptance: no installed processes left before replacement'
`

function installerReport(directory: string): string {
  const cwd = process.env.LOCALAPPDATA
  if (!cwd) return ''
  try {
    for (const path of globSync('*-updater/installer-logs/{directory,extract}-failure-*.log', { cwd })) {
      const report = readFileSync(join(cwd, path), 'utf8')
      if (report.includes(directory)) return '\n' + report
    }
  } catch (error) {
    return `\nCannot read installer report: ${String(error)}`
  }
  return ''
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
  const args = ['/S']
  if (replace) {
    execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', waitForExit], {
      env: { ...env, HUA_INSTALL_ROOT: root + sep }, stdio: 'inherit', timeout: 20_000, windowsHide: true,
    })
    args.push('--updated')
  }
  // NSIS requires /D last. Keep both runs confined to the same private directory.
  args.push(`/D=${root}`)
  const previous = statSync(root, { bigint: true }).ino
  const start = Date.now()
  const result = spawnSync(artifact, args, { env, stdio: 'inherit', timeout: 120_000, windowsHide: true })
  const summary = `desktop acceptance: Windows installer ${args.join(' ')} in ${Date.now() - start}ms, exit=${result.status}, signal=${result.signal}`
  console.log(summary)
  if (result.error || result.status !== 0 || result.signal !== null) {
    throw new Error(`${summary}, error=${String(result.error)}${installerReport(root)}`, { cause: result.error })
  }
  if (replace && statSync(root, { bigint: true }).ino === previous) {
    throw new Error('desktop acceptance: Windows installer did not replace the original installation directory')
  }
}
