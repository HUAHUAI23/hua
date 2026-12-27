/** Best-effort local storage independent of the raw crash log. */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, statfs, unlink, writeFile } from 'node:fs/promises'
import { release, totalmem, userInfo } from 'node:os'
import { join } from 'node:path'
import { CRASH_REPORTS_RETAINED, type CrashReportInput } from '../crash-report.ts'
import { renderDiagnostic, type DiagnosticContext } from './record.ts'

const filename = /^diagnostic-\d{13}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/u

/**
 * Persist a scanned record and rotate only files owned by this writer.
 * @param directory - Desktop log directory.
 * @param input - Failure captured by the shell.
 * @param context - Main process installation and update facts.
 * @param preview - Receives only the scanned contents of this report, even if the subsequent write fails.
 * @returns Whether the scanned record was saved and retention succeeded.
 */
export async function saveDiagnostic(directory: string, input: CrashReportInput,
  context: Pick<DiagnosticContext, 'root' | 'channel' | 'cloud' | 'update'>, preview?: (text: string) => void): Promise<boolean> {
  try {
    await mkdir(directory, { recursive: true })
    const { username, homedir } = userInfo()
    const disk = await statfs(directory)
    const result = renderDiagnostic(input, {
      ...context, username, home: homedir, memoryBytes: totalmem(), osVersion: release(), freeBytes: disk.bavail * disk.bsize,
    })
    if (!result.ok) return false
    preview?.(result.text)
    const name = 'diagnostic-' + String(input.time.getTime()) + '-' + randomUUID() + '.json'
    await writeFile(join(directory, name), result.text, { flag: 'wx', mode: 0o600 })
    const names = (await readdir(directory)).filter(entry => filename.test(entry)).sort().reverse()
    for (const old of names.slice(CRASH_REPORTS_RETAINED)) {
      await unlink(join(directory, old))
    }
    return true
  } catch (_error) {
    // Recovery remains available even when local system facts or storage are inaccessible.
    return false
  }
}
