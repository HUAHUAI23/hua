/** Local diagnostic JSON. Raw crash reports and operation history are never inputs. */
import { posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CrashReportInput } from '../crash-report.ts'
import type { DesktopUpdateState } from '../ipc.ts'
import type { DesktopUpdateChannel } from '../update-channel.ts'
import type { CloudEnvironmentName } from '../cloud-environment.ts'

/** A native process exit carries no JavaScript failure details into diagnostics. */
export class ProcessExitError extends Error {
  constructor(message: string, readonly exitCode: number | null) {
    super(message)
  }
}

const statuses = ['queued', 'submitting', 'running', 'downloading', 'succeeded', 'failed', 'cancelled', 'unknown'] as const

/** Only main-owned facts and pre-aggregated counts can supplement a failure. */
export interface DiagnosticContext {
  readonly root: string
  readonly username: string
  readonly home: string
  readonly osVersion: string
  readonly memoryBytes: number
  readonly freeBytes?: number
  readonly channel?: DesktopUpdateChannel | null
  readonly cloud?: CloudEnvironmentName
  readonly commit?: string
  readonly update?: DesktopUpdateState
  readonly plugins?: { failedBuiltins: readonly string[]; thirdPartyCount: number }
  readonly database?: { migrations: readonly { module: string; version: number }[]; quickCheck: boolean; bytes: number }
  readonly tasks?: Partial<Record<typeof statuses[number], number>>
}

/** UTF-16 positions refer to the original description, before JSON escaping. */
export type DiagnosticResult =
  | { ok: true; text: string }
  | { ok: false; field: 'description' | 'record'; start: number; end: number }

const sensitive = [
  /\b(?:sk-|pk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{4,}/iu,
  /\b(?:AKIA|ASIA|AIza)[\w-]{4,}/u,
  /(?:\bBearer\s+|-----BEGIN [A-Z ]*PRIVATE KEY)[\w.+/=-]*/iu,
  /\beyJ[\w-]*\.[\w-]+\.[\w-]*/u,
  /[^\s@"/\\]{1,128}@[^\s@"/\\]+\.[a-z]{2,}/iu,
  /(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}/u,
]

function scan(text: string, context: DiagnosticContext, field: 'description' | 'record',
  externalValues: readonly (string | undefined)[]): DiagnosticResult | undefined {
  for (const pattern of sensitive) {
    const match = pattern.exec(text)
    if (match) return { ok: false, field, start: match.index, end: match.index + match[0].length }
  }
  if (context.username) {
    const literal = context.username.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const adjacent = field === 'description'
      ? '[[\\p{L}\\p{N}_]--\\p{Script=Han}]'
      : '[\\p{L}\\p{N}_]'
    const username = new RegExp('(?<!' + adjacent + ')' + literal + '(?!' + adjacent + ')', 'iv')
    for (const value of externalValues) {
      if (!value) continue
      const match = username.exec(value)
      if (!match) continue
      if (field === 'description') return { ok: false, field, start: match.index, end: match.index + match[0].length }
      const prefix = JSON.stringify(value.slice(0, match.index)).slice(0, -1)
      const start = text.indexOf(JSON.stringify(value).slice(0, -1)) + prefix.length
      return { ok: false, field, start, end: start + JSON.stringify(match[0]).length - 2 }
    }
  }
  const folded = text.toLowerCase()
  for (const value of [context.home, context.home.replaceAll('\\', '/')]) {
    if (!value) continue
    const needle = field === 'record' ? JSON.stringify(value).slice(1, -1) : value
    const start = folded.indexOf(needle.toLowerCase())
    if (start >= 0) return { ok: false, field, start, end: start + needle.length }
  }
  return undefined
}

function bucket(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return undefined
  const limit = [0.125, 1, 4, 8, 16, 32, 64, 128, 256].find(size => bytes < size * 2 ** 30)
  return limit === undefined ? '>=256 GiB' : '<' + String(limit) + ' GiB'
}

function frame(line: string, root: string): string {
  const match = /^\s+at (?:async )?(?:.* \()?((?:file:\/\/|[A-Za-z]:[\\/]|\/).+):(\d+):\d+\)?$/u.exec(line)
  if (!match?.[1] || !match[2]) return '<external>'
  const path = win32.isAbsolute(root) && !posix.isAbsolute(root) ? win32 : posix
  let file = match[1]
  if (file.startsWith('file://')) {
    try { file = fileURLToPath(file, { windows: path === win32 }) }
    catch (_error) { return '<external>' } // Invalid URLs cannot identify an application frame.
  }
  if (!path.isAbsolute(file) || !path.isAbsolute(root)) return '<external>'
  const local = path.relative(root, file).replaceAll('\\', '/')
  if (!/^(?:[\w@.-]+\/)*[\w.-]+\.[cm]?[jt]sx?$/u.test(local) || local.startsWith('../')) return '<external>'
  return local + ':' + match[2]
}

const codes = new Set(['ENOENT', 'EPERM', 'EACCES', 'ENOSPC', 'EBUSY', 'EIO', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'SQLITE_BUSY', 'SQLITE_CORRUPT', 'SQLITE_NOTADB', 'HUA_UPDATE_MANIFEST_INVALID', 'HUA_UPDATE_ARTIFACT_INVALID'])

function failure(error: unknown, root: string) {
  if (error instanceof ProcessExitError) return { exitCode: error.exitCode }
  if (!(error instanceof Error)) return {}
  const code = 'code' in error && typeof error.code === 'string' && codes.has(error.code) ? error.code : undefined
  const name = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'AggregateError'].find(n => n === error.name)
  // V8 includes the full multiline message before the first frame.
  const stack = error.stack
  const header = error.name + ': ' + error.message
  const trace = stack?.startsWith(header) ? stack.slice(header.length) : stack
  const frames = trace?.split('\n').filter(line => /^\s+at /u.test(line)).slice(-32).map(line => frame(line, root))
  return { name, code, frames }
}

function version(value?: string): string | undefined {
  return value && /^v?\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|nightly|dev)(?:\.\d+)*)?$/u.test(value) ? value : undefined
}

/**
 * Build fresh JSON and withhold the entire text on a sensitive match.
 * @param input - Local failure facts.
 * @param context - Trusted installation and system facts.
 * @param description - Optional text supplied for a preview.
 * @returns Scanned JSON or a location without the matched value.
 */
export function renderDiagnostic(input: Pick<CrashReportInput, 'app' | 'error' | 'source' | 'time' | 'phase'>,
  context: DiagnosticContext, description = ''): DiagnosticResult {
  const rejected = scan(description, context, 'description', [description])
  if (rejected) return rejected
  const { app } = input
  const { update, plugins, database, tasks, commit } = context
  const details = failure(input.error, context.root)
  const text = JSON.stringify({
    app: { version: version(app.version), channel: context.channel, cloud: context.cloud,
      commit: commit && /^[a-f\d]{7,40}$/iu.test(commit) ? commit : undefined,
      electron: version(app.electron), node: version(app.node) },
    system: { platform: app.platform, arch: app.arch, locale: app.locale, version: context.osVersion,
      memory: bucket(context.memoryBytes), freeDisk: bucket(context.freeBytes) },
    failure: { time: input.time.toISOString(), source: input.source, phase: input.phase, ...details },
    update: update && { from: version(app.version), to: version(update.version), phase: update.phase,
      category: update.downloadFailure ?? update.preparationFailure ?? update.failedOperation, percent: update.percent },
    plugins: plugins && { failedBuiltins: plugins.failedBuiltins, thirdPartyCount: plugins.thirdPartyCount },
    database: database && { migrations: database.migrations.map(({ module, version }) => ({ module, version })),
      quickCheck: database.quickCheck, size: bucket(database.bytes) },
    tasks: tasks && Object.fromEntries(statuses.map(status => [status, tasks[status]])),
    description,
  }, null, 2)
  const frames = 'frames' in details ? details.frames : undefined
  const paths = frames?.filter(frame => frame !== '<external>').map(frame => frame.replace(/:\d+$/u, ''))
  return scan(text, context, 'record', [
    context.osVersion, app.locale, ...(paths ?? []),
    ...(plugins?.failedBuiltins ?? []), ...(database?.migrations.map(item => item.module) ?? []),
  ]) ?? { ok: true, text }
}
