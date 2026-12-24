/** The packaged FFmpeg payload is checked against its manifest and configures the Host without inherited variables. */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FFMPEG_CAPTION_FONT, packagedFfmpegEnvironment, readFfmpegManifest, verifyFfmpegResources, writeFfmpegManifest,
} from '../src/ffmpeg-resources.ts'

let resources: string
let root: string

async function payload(platform: NodeJS.Platform = 'darwin', configuration = '--enable-shared') {
  const suffix = platform === 'win32' ? '.exe' : ''
  for (const directory of ['bin', 'fonts', 'licenses']) mkdirSync(join(root, directory), { recursive: true })
  for (const tool of ['ffmpeg', 'ffprobe']) writeFileSync(join(root, 'bin', tool + suffix), `${tool} 8.1.4 ${configuration}`)
  writeFileSync(join(root, 'fonts', FFMPEG_CAPTION_FONT), 'font')
  writeFileSync(join(root, 'licenses', 'LGPL.txt'), 'license')
  return writeFfmpegManifest(root, '8.1.4', platform)
}

beforeEach(() => {
  resources = mkdtempSync(join(tmpdir(), 'desktop-ffmpeg-resources-'))
  root = join(resources, 'ffmpeg', 'darwin-arm64')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(resources, { recursive: true, force: true })
})

describe('packaged FFmpeg resources', () => {
  it.each(['darwin', 'win32'] as const)('accepts a complete %s payload', async (platform) => {
    const manifest = await payload(platform)
    await expect(verifyFfmpegResources(root, platform)).resolves.toBeUndefined()
    expect(await readFfmpegManifest(root)).toEqual(manifest)
  })

  it('requires a rewritten manifest after signing changes a program', async () => {
    await payload()
    writeFileSync(join(root, 'bin', 'ffprobe'), 'ffprobe 8.1.4 --enable-shared signed')
    await expect(verifyFfmpegResources(root, 'darwin')).rejects.toThrow('ffprobe does not match its manifest')
    await writeFfmpegManifest(root, '8.1.4', 'darwin')
    await expect(verifyFfmpegResources(root, 'darwin')).resolves.toBeUndefined()
  })

  it.each([
    ['--enable-shared --enable-gpl', 'was configured with --enable-gpl'],
    ['--enable-shared --enable-nonfree', 'was configured with --enable-nonfree'],
    ['--enable-static', 'is not the shared 8.1.4 build'],
  ])('rejects a build configured with %s', async (configuration, error) => {
    await payload('darwin', configuration)
    await expect(verifyFfmpegResources(root, 'darwin')).rejects.toThrow(error)
  })

  it('rejects a second font and missing license texts', async () => {
    await payload()
    writeFileSync(join(root, 'fonts', 'Other.ttf'), 'font')
    await expect(verifyFfmpegResources(root, 'darwin')).rejects.toThrow(`expected only ${FFMPEG_CAPTION_FONT}`)
    await rm(join(root, 'fonts', 'Other.ttf'))
    await rm(join(root, 'licenses', 'LGPL.txt'))
    await expect(verifyFfmpegResources(root, 'darwin')).rejects.toThrow('no license texts')
  })

  it('configures the Host from the manifest beside the application', async () => {
    const manifest = await payload()
    expect(await packagedFfmpegEnvironment(resources, 'darwin', 'arm64')).toEqual({
      HUA_FFMPEG_ROOT: root, HUA_FFMPEG_VERSION: '8.1.4',
      HUA_FFMPEG_SHA256: manifest.ffmpegSha256, HUA_FFPROBE_SHA256: manifest.ffprobeSha256,
    })
  })

  it.each([undefined, 'null', '{"schemaVersion":1,"version":"8.1.4","ffmpegSha256":"0"}'])(
    'blanks inherited settings when the manifest is %s', async (contents) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      mkdirSync(root, { recursive: true })
      if (contents !== undefined) writeFileSync(join(root, 'manifest.json'), contents)
      expect(await packagedFfmpegEnvironment(resources, 'darwin', 'arm64')).toEqual({
        HUA_FFMPEG_ROOT: root, HUA_FFMPEG_VERSION: '', HUA_FFMPEG_SHA256: '', HUA_FFPROBE_SHA256: '',
      })
      expect(warn).toHaveBeenCalledOnce()
    })
})
