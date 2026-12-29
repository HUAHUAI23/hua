/** FFmpeg preparation assembles the Windows payload and reuses only macOS builds made from the same inputs. */

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import lock from '../scripts/ffmpeg-lock.json' with { type: 'json' }
import { nativeBuildName, prepareFfmpeg } from '../scripts/prepare-ffmpeg.ts'

const download = vi.hoisted(() => vi.fn())
vi.mock('../../../scripts/primary-runtime/prepare.ts', () => ({ downloadPrimaryRuntimeAsset: download }))
vi.mock('extract-zip', () => ({
  default: async (_archive: string, { dir }: { dir: string }) => {
    const root = join(dir, lock.windows.directory)
    mkdirSync(join(root, 'bin'), { recursive: true })
    for (const file of ['ffmpeg.exe', 'ffprobe.exe', 'ffplay.exe', 'avcodec-62.dll']) {
      writeFileSync(join(root, 'bin', file), `${file} ${lock.windows.version} --enable-shared`)
    }
    writeFileSync(join(root, 'LICENSE.txt'), 'LGPL 3')
  },
}))

let root: string
let output: string
let cache: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'desktop-prepare-ffmpeg-'))
  output = join(root, 'output')
  cache = join(root, 'cache')
  download.mockReset().mockImplementation(async ([url]: [string], sha256: string) => {
    expect(sha256).toMatch(/^[a-f0-9]{64}$/u)
    const path = join(cache, basename(new URL(url).pathname))
    writeFileSync(path, 'download')
    return path
  })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('packages the Windows programs, libraries, font and license texts without ffplay', async () => {
  mkdirSync(output)
  writeFileSync(join(output, 'stale'), '')
  await prepareFfmpeg({ platform: 'win32', arch: 'x64', output, cache })
  expect(readdirSync(output).sort()).toEqual(['bin', 'fonts', 'licenses', 'manifest.json'])
  expect(readdirSync(join(output, 'bin')).sort()).toEqual(['avcodec-62.dll', 'ffmpeg.exe', 'ffprobe.exe'])
  expect(readdirSync(join(output, 'licenses')).sort()).toEqual([
    'FFmpeg-LGPL-3.0.txt', 'GPL-3.0-referenced-by-LGPL-3.0.txt', 'NotoSansCJK-OFL-1.1.txt', 'SOURCES.txt',
  ])
  expect(readFileSync(join(output, 'licenses', 'SOURCES.txt'), 'utf8')).toContain(lock.windows.sha256)
  const digest = (name: string): string => createHash('sha256').update(readFileSync(join(output, 'licenses', name))).digest('hex')
  expect(digest('GPL-3.0-referenced-by-LGPL-3.0.txt')).toBe(lock.windows.gplTextSha256)
  expect(digest('NotoSansCJK-OFL-1.1.txt')).toBe(lock.font.licenseSha256)
  expect(download.mock.calls.map(([urls]) => urls as string[]).sort()).toEqual([[lock.windows.url], [lock.font.url]].sort())
  expect(readdirSync(cache).filter(name => name.startsWith('extract-'))).toEqual([])
})

it.each(['linux', 'darwin'] as const)('reuses a finished %s build for the same inputs on any host', async (platform) => {
  const minimumMacOS = platform === 'darwin' ? '12.0' : ''
  const build = join(cache, nativeBuildName('x64', minimumMacOS, platform))
  for (const directory of ['bin', 'lib', 'licenses']) mkdirSync(join(build, directory), { recursive: true })
  for (const tool of ['ffmpeg', 'ffprobe']) writeFileSync(join(build, 'bin', tool), `${lock.macos.version} --enable-shared`)
  const library = platform === 'darwin' ? 'libavcodec.62.dylib' : 'libavcodec.so.62'
  writeFileSync(join(build, 'lib', library), 'library')
  await prepareFfmpeg({ platform, arch: 'x64', output, cache, minimumMacOS })
  expect(JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'))).toMatchObject({ version: lock.macos.version })
  expect(readdirSync(join(output, 'lib'))).toEqual([library])
  expect(nativeBuildName('x64', '13.0', 'darwin')).not.toBe(nativeBuildName('x64', '12.0', 'darwin'))
})

it.skipIf(process.platform === 'darwin')('names the cache entry to copy when this host cannot build macOS', async () => {
  await expect(prepareFfmpeg({ platform: 'darwin', arch: 'arm64', output, cache, minimumMacOS: '12.0' }))
    .rejects.toThrow(`copy ${nativeBuildName('arm64', '12.0', 'darwin')}`)
})

it('rejects targets without a pinned build or deployment target', async () => {
  await expect(prepareFfmpeg({ platform: 'win32', arch: 'arm64', output, cache })).rejects.toThrow('no pinned Windows arm64 build')
  await expect(prepareFfmpeg({ platform: 'darwin', arch: 'arm64', output, cache })).rejects.toThrow('needs a deployment target')
})
