/** Resolve the Host account's Documents directory for first-use Workspace creation. */

import { randomUUID } from 'node:crypto'
import { mkdir, open, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'
import { runNativeCommand, type NativeCommandRunner } from '@deepseek-ai/dsh-native-command'
import { DEFAULT_WORKSPACE_DIRECTORY } from './default-workspace.ts'

/** Platform observations replaceable in directory-resolution tests. */
interface DocumentsDirectoryInternals {
  readonly platform?: NodeJS.Platform
  readonly home?: string
  readonly run?: NativeCommandRunner
}

/**
 * Validate a configured or OS-returned Documents path without resolving it against cwd.
 * @param directory - fully qualified directory spelling.
 * @param platform - Host platform.
 * @returns the normalized directory.
 */
export function validateDocumentsDirectory(directory: string, platform: NodeJS.Platform = process.platform): string {
  const paths = platform === 'win32' ? win32 : posix
  const root = paths.parse(directory).root
  if (!paths.isAbsolute(directory) || (platform === 'win32' && (root === '\\' || root === '/'))) {
    throw new Error(`Documents directory must be fully qualified: '${directory}'`)
  }
  return paths.normalize(directory)
}

/**
 * Resolve the first-use directory on the Host without creating files.
 * @param documentsDirectory - explicit deployment override for the system Documents directory.
 * @param signal - caller lifetime and lookup deadline.
 * @param internals - platform facts and native command runner.
 * @returns the absolute candidate path.
 */
export async function defaultWorkspaceDirectory(
  documentsDirectory: string | undefined,
  signal: AbortSignal,
  internals: DocumentsDirectoryInternals = {},
): Promise<string> {
  const platform = internals.platform ?? process.platform
  const paths = platform === 'win32' ? win32 : posix
  signal.throwIfAborted()
  let directory = documentsDirectory
  if (directory === undefined) {
    const run = internals.run ?? runNativeCommand
    let stdout: string
    switch (platform) {
      case 'darwin':
        ({ stdout } = await run('osascript', [
          '-e', 'POSIX path of (path to documents folder from user domain without folder creation)',
        ], signal, 'hidden'))
        break
      case 'win32':
        ({ stdout } = await run('powershell.exe', [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); '
          + '[Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments, '
          + '[Environment+SpecialFolderOption]::DoNotVerify)',
        ], signal, 'hidden'))
        break
      case 'linux':
        ({ stdout } = await run('xdg-user-dir', ['DOCUMENTS'], signal, 'hidden'))
        break
      default:
        throw new Error(`system Documents directory is unavailable on ${platform}`)
    }
    directory = stdout.replace(/[\r\n]+$/, '')
    // XDG reports the home directory when this user directory is disabled.
    if (directory === '' || (platform === 'linux' && paths.normalize(directory) === (internals.home ?? homedir()))) {
      throw new Error('system Documents directory is unavailable')
    }
  }
  directory = validateDocumentsDirectory(directory, platform)
  signal.throwIfAborted()
  return paths.join(directory, 'deepseek-harness', DEFAULT_WORKSPACE_DIRECTORY)
}

async function prepareDirectory(path: string): Promise<string> {
  const base = dirname(dirname(path))
  if (!(await stat(base)).isDirectory()) throw new Error('Workspace parent is not a directory')
  await mkdir(path, { recursive: true })
  // Windows access checks can succeed even when the directory ACL denies writes.
  const probe = join(path, `.workspace-${randomUUID()}.tmp`)
  const file = await open(probe, 'wx', 0o600)
  try {
    await using handle = file
    await handle.writeFile('1')
  } finally {
    await unlink(probe)
  }
  return path
}

/**
 * Verify file creation, writing and cleanup before adopting an automatic directory. Explicit deployment paths stay authoritative.
 * @param documentsDirectory - configured Documents override, if present.
 * @param signal - caller lifetime, independent of the native lookup deadline.
 * @param timeoutMs - maximum duration of system directory lookup.
 * @param internals - account and native lookup observations for tests.
 * @returns a directory ready for registry adoption.
 */
export async function prepareDefaultWorkspace(
  documentsDirectory: string | undefined,
  signal: AbortSignal,
  timeoutMs: number,
  internals: DocumentsDirectoryInternals = {},
): Promise<string> {
  if (documentsDirectory !== undefined) return defaultWorkspaceDirectory(documentsDirectory, signal)
  try {
    const lookup = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    const path = await defaultWorkspaceDirectory(undefined, lookup, internals)
    return await prepareDirectory(path)
  } catch (error) {
    signal.throwIfAborted()
    const home = validateDocumentsDirectory(internals.home ?? homedir())
    try {
      return await prepareDirectory(join(home, 'deepseek-harness', DEFAULT_WORKSPACE_DIRECTORY))
    } catch (fallbackError) {
      throw new AggregateError([error, fallbackError], 'Unable to prepare default workspace')
    }
  }
}

/** Characters rejected in a file name by at least one supported platform. */
const INVALID_NAME_CHARACTERS = /[\p{Cc}\\/:*?"<>|]+/gu
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu

/**
 * Convert a Workspace title to one directory name valid on every supported platform.
 * @param title - display title.
 * @returns the directory name, or `workspace` when the title has no usable characters.
 */
export function workspaceDirectoryName(title: string): string {
  const name = Array.from(title.normalize('NFC').replace(INVALID_NAME_CHARACTERS, ' ').replace(/\s+/gu, ' '))
    .slice(0, 60).join('').replace(/^[. ]+|[. ]+$/gu, '')
  return name === '' || RESERVED_NAME.test(name) ? `workspace${name === '' ? '' : ` ${name}`}` : name
}

/**
 * Create an empty directory beside the default Workspace. An existing entry is never adopted; the name gets a numeric suffix.
 * @param documentsDirectory - configured Documents override, if present.
 * @param title - Workspace title that names the directory.
 * @param signal - caller lifetime, independent of the native lookup deadline.
 * @param timeoutMs - maximum duration of system directory lookup.
 * @param internals - account and native lookup observations for tests.
 * @returns the created directory.
 */
export async function createNamedDirectory(
  documentsDirectory: string | undefined,
  title: string,
  signal: AbortSignal,
  timeoutMs: number,
  internals: DocumentsDirectoryInternals = {},
): Promise<string> {
  const name = workspaceDirectoryName(title)
  const create = async (defaultPath: string): Promise<string> => {
    const parent = dirname(defaultPath)
    await mkdir(parent, { recursive: true })
    for (let suffix = 1; ; suffix += 1) {
      signal.throwIfAborted()
      const path = join(parent, suffix === 1 ? name : `${name} ${suffix}`)
      try {
        await mkdir(path)
        return path
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  }
  if (documentsDirectory !== undefined) return create(await defaultWorkspaceDirectory(documentsDirectory, signal))
  try {
    const path = await defaultWorkspaceDirectory(undefined, AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), internals)
    if (!(await stat(dirname(dirname(path)))).isDirectory()) throw new Error('Workspace parent is not a directory')
    return await create(path)
  } catch (error) {
    signal.throwIfAborted()
    try {
      return await create(join(validateDocumentsDirectory(internals.home ?? homedir()), 'deepseek-harness', DEFAULT_WORKSPACE_DIRECTORY))
    } catch (fallbackError) {
      throw new AggregateError([error, fallbackError], 'Unable to create a Workspace directory')
    }
  }
}
