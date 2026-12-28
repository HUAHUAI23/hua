import { access, constants, mkdir, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { NativeCommandRunner } from '@deepseek-ai/dsh-native-command'
import { defaultWorkspaceDirectory, prepareDefaultWorkspace, validateDocumentsDirectory } from '../src/default-directory.ts'

describe('system Documents directory', () => {
  it.each([
    ['darwin', '/Users/a/文档/\n', '/Users/a/文档/deepseek-harness/default-workspace', 'osascript'],
    ['win32', 'D:\\Redirected Documents\r\n', 'D:\\Redirected Documents\\deepseek-harness\\default-workspace', 'powershell.exe'],
    ['linux', '/home/a/My Documents\n', '/home/a/My Documents/deepseek-harness/default-workspace', 'xdg-user-dir'],
  ] as const)('uses the %s account directory and preserves spaces and Unicode', async (platform, stdout, path, command) => {
    const run = vi.fn<NativeCommandRunner>(async () => ({ stdout, stderr: '' }))
    const signal = new AbortController().signal
    await expect(defaultWorkspaceDirectory(undefined, signal, { platform, run })).resolves.toBe(path)
    expect(run).toHaveBeenCalledWith(command, expect.any(Array), signal, 'hidden')
  })

  it('uses the configured directory without a system lookup', async () => {
    const run = vi.fn<NativeCommandRunner>()
    await expect(defaultWorkspaceDirectory('/documents', new AbortController().signal, { platform: 'linux', run }))
      .resolves.toBe('/documents/deepseek-harness/default-workspace')
    expect(run).not.toHaveBeenCalled()
  })

  it.each(['', '\r\n', '/home/a\n'])('rejects an unavailable XDG directory %j', async (stdout) => {
    const run: NativeCommandRunner = async () => ({ stdout, stderr: '' })
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, { platform: 'linux', home: '/home/a', run }))
      .rejects.toThrow('unavailable')
  })

  it('propagates lookup failure and cancellation', async () => {
    const run: NativeCommandRunner = async () => { throw new Error('lookup denied') }
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, { platform: 'darwin', run }))
      .rejects.toThrow('lookup denied')
    await expect(defaultWorkspaceDirectory('/documents', AbortSignal.abort(), { platform: 'linux' }))
      .rejects.toThrow()
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, { platform: 'freebsd' }))
      .rejects.toThrow('unavailable')
  })

  it.each(['relative', 'C:relative', '\\rooted'])('rejects a Windows path without a fully qualified root: %s', (path) => {
    expect(() => validateDocumentsDirectory(path, 'win32')).toThrow('fully qualified')
  })

  it('accepts redirected UNC Documents directories', () => {
    expect(validateDocumentsDirectory('\\\\server\\share\\Documents', 'win32')).toBe('\\\\server\\share\\Documents')
    expect(() => validateDocumentsDirectory('relative', 'linux')).toThrow('fully qualified')
  })
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open) }
})

describe('first-use directory preparation', () => {
  it('falls back when an existing directory passes access but rejects the write', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workspace-home-'))
    try {
      const documents = join(home, 'Documents')
      const candidate = join(documents, 'deepseek-harness', 'default-workspace')
      const fallback = join(home, 'deepseek-harness', 'default-workspace')
      await mkdir(candidate, { recursive: true })
      await access(candidate, constants.W_OK | constants.X_OK)
      const run: NativeCommandRunner = async () => ({ stdout: documents, stderr: '' })
      const options = { home, run }
      const signal = new AbortController().signal
      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      const denied = Object.assign(new Error('write denied'), { code: 'EACCES' })
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const file = await fs.open(...args)
        vi.spyOn(file, 'writeFile').mockRejectedValueOnce(denied)
        return file
      })
      await expect(prepareDefaultWorkspace(undefined, signal, 1000, options)).resolves.toBe(fallback)
      expect(await readdir(candidate)).toEqual([])
      expect(await readdir(fallback)).toEqual([])

      vi.mocked(open).mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
      await expect(prepareDefaultWorkspace(undefined, signal, 1000, options)).rejects.toMatchObject({
        errors: [denied, denied],
      })
    } finally {
      vi.mocked(open).mockReset()
      await rm(home, { recursive: true, force: true })
    }
  })

  it.each(['linux', 'darwin', 'win32'] as const)('uses the home directory after %s lookup failure', async (platform) => {
    const home = await mkdtemp(join(tmpdir(), 'workspace-home-'))
    try {
      const run: NativeCommandRunner = async () => { throw new Error('lookup denied') }
      const options = { platform, home, run }
      const path = await prepareDefaultWorkspace(undefined, new AbortController().signal, 1000, options)
      expect(path).toBe(join(home, 'deepseek-harness', 'default-workspace'))
      await writeFile(join(path, 'draft'), 'hello')
      await expect(prepareDefaultWorkspace(undefined, AbortSignal.abort(), 1000, options)).rejects.toThrow()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
