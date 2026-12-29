/** The installed CLI uses the shared pnpm distribution with Electron's package-operation environment. */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runCli } from '@deepseek-ai/dsh/lib/bin.js'
import { runDesktopCli, runtimeArchivePath } from '../../desktop-host/src/cli.ts'

vi.mock('@deepseek-ai/dsh/lib/bin.js', () => ({ runCli: vi.fn() }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it.each(['system-bin', undefined])('dispatches with bundled pnpm when PATH is %s', async (path) => {
  vi.stubEnv('PATH', path)
  const support = join('Application 中文 with spaces', 'resources', 'runtime')

  await runDesktopCli(support)

  expect(runCli).toHaveBeenCalledExactlyOnceWith({
    manageDesktopProfile: true,
    packageManager: {
      command: process.execPath,
      args: ['--expose-internals', join(support, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
        PATH: `${join(support, 'bin')}${delimiter}${path ?? ''}`,
      },
    },
  })
})

it.each([true, false])('runs hua-run against real services with the packaged FFmpeg identity when its manifest exists: %s', async (present) => {
  const resources = await mkdtemp(join(tmpdir(), 'hua-cli-ffmpeg-'))
  try {
    const root = join(resources, 'ffmpeg', `${process.platform}-${process.arch}`)
    if (present) {
      await mkdir(root, { recursive: true })
      await writeFile(join(root, 'manifest.json'), JSON.stringify({ version: '7.1', ffmpegSha256: 'a', ffprobeSha256: 'b' }))
    }
    const names = ['HUA_FFMPEG_ROOT', 'HUA_FFMPEG_VERSION', 'HUA_FFMPEG_SHA256', 'HUA_FFPROBE_SHA256'] as const
    for (const name of names) vi.stubEnv(name, 'inherited')
    vi.stubEnv('HUA_MODEL_MODE', present ? undefined : 'mock')
    const { argv } = process
    process.argv = [...argv.slice(0, 2), 'hua-run', 'task']
    try {
      await runDesktopCli(join(resources, 'runtime'))
    } finally {
      process.argv = argv
    }
    expect(process.env.HUA_MODEL_MODE).toBe(present ? 'real' : 'mock')
    expect(names.map(name => process.env[name])).toEqual(present ? [root, '7.1', 'a', 'b'] : [root, '', '', ''])
  } finally {
    await rm(resources, { recursive: true, force: true })
  }
})

it('locates the archive of an ASAR-contained runtime and leaves a prepared runtime without one', () => {
  const resources = join('Application 中文', 'resources')
  expect(runtimeArchivePath(join(resources, 'app.asar', 'dsh'))).toBe(join(resources, 'app.asar'))
  expect(runtimeArchivePath(join(resources, 'app.asar.unpacked', 'dsh'))).toBeUndefined()
  expect(runtimeArchivePath(join(resources, 'dsh'))).toBeUndefined()
})
