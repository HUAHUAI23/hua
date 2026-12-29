/** Prepare the pinned LGPL FFmpeg payload packaged under `resources/ffmpeg/<platform>-<arch>`. */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import extractZip from 'extract-zip'
import { downloadPrimaryRuntimeAsset } from '../../../scripts/primary-runtime/prepare.ts'
import { FFMPEG_CAPTION_FONT, verifyFfmpegResources, writeFfmpegManifest } from '../src/ffmpeg-resources.ts'
import lock from './ffmpeg-lock.json' with { type: 'json' }

const BUILD_SCRIPT = join(import.meta.dirname, 'build-ffmpeg.sh')
// Checked in so that packaging does not depend on fetching them; the lock records their source URLs and digests.
const LICENSE_TEXTS = join(import.meta.dirname, 'ffmpeg-licenses')

/** Inputs selected by Desktop runtime preparation. */
export interface FfmpegPreparation {
  readonly platform: 'darwin' | 'win32' | 'linux'
  readonly arch: 'arm64' | 'x64'
  /** Payload directory, replaced as a whole. */
  readonly output: string
  /** Verified downloads and finished native builds, reusable across packaging runs. */
  readonly cache: string
  /** Oldest macOS release the application supports. Required for macOS. */
  readonly minimumMacOS?: string
}

/** Download a locked source from its address, falling back to its mirrors. */
function downloadLocked(source: { url: string; mirrors?: readonly string[]; sha256: string }, cache: string): Promise<string> {
  const { url, mirrors = [], sha256 } = source
  return downloadPrimaryRuntimeAsset([url, ...mirrors], sha256, cache)
}

function sourceList(entries: readonly { name: string; version: string; url: string; sha256: string }[]): string {
  return entries.map(({ name, version, url, sha256 }) => `${name} ${version}\n  ${url}\n  SHA-256 ${sha256}\n`).join('\n')
}

async function prepareWindows(output: string, cache: string): Promise<string> {
  const { windows } = lock
  const archive = await downloadLocked(windows, cache)
  const extracted = mkdtempSync(join(cache, 'extract-'))
  try {
    await extractZip(archive, { dir: extracted })
    const root = join(extracted, windows.directory)
    for (const file of readdirSync(join(root, 'bin'))) {
      if (file.endsWith('.dll') || file === 'ffmpeg.exe' || file === 'ffprobe.exe') {
        copyFileSync(join(root, 'bin', file), join(output, 'bin', file))
      }
    }
    copyFileSync(join(root, 'LICENSE.txt'), join(output, 'licenses', 'FFmpeg-LGPL-3.0.txt'))
  } finally { rmSync(extracted, { recursive: true, force: true }) }
  // LGPL 3 incorporates the GPL 3 text by reference. The build itself contains no GPL components.
  copyFileSync(join(LICENSE_TEXTS, 'COPYING.GPLv3'), join(output, 'licenses', 'GPL-3.0-referenced-by-LGPL-3.0.txt'))
  writeFileSync(join(output, 'licenses', 'SOURCES.txt'), `${sourceList([
    { name: 'FFmpeg (LGPL shared build)', ...windows },
  ])}  FFmpeg source ${windows.source}\n`)
  return windows.version
}

/**
 * Name a finished native build by everything that changes its bytes.
 * @param arch - Payload architecture.
 * @param minimumMacOS - Deployment target, or an empty string on Linux.
 * @param platform - Build host operating system.
 * @returns Cache directory name.
 */
export function nativeBuildName(arch: string, minimumMacOS: string, platform: 'darwin' | 'linux'): string {
  const inputs = createHash('sha256').update(readFileSync(BUILD_SCRIPT)).update(JSON.stringify(lock.macos)).update(minimumMacOS)
  return `${platform === 'darwin' ? 'macos' : 'linux'}-${arch}-${lock.macos.version}-${inputs.digest('hex').slice(0, 16)}`
}

async function buildNative(platform: 'darwin' | 'linux', arch: string, cache: string, minimumMacOS: string): Promise<string> {
  const finished = join(cache, nativeBuildName(arch, minimumMacOS, platform))
  if (existsSync(finished)) return finished
  if (process.platform !== platform || process.arch !== arch) {
    throw new Error(`FFmpeg: build on ${platform} ${arch} or copy ${basename(finished)} from a matching build into ${cache}`)
  }
  const work = mkdtempSync(join(cache, 'build-'))
  try {
    const { sources } = lock.macos
    const archives = await Promise.all(sources.map(source => downloadLocked(source, cache)))
    const build = join(work, 'payload')
    const licenses = join(build, 'licenses')
    mkdirSync(licenses, { recursive: true })
    for (const [index, source] of sources.entries()) {
      const directory = join(work, 'sources', source.name)
      mkdirSync(directory, { recursive: true })
      execFileSync('/usr/bin/tar', ['-xf', archives[index]!, '-C', directory, '--strip-components', '1'], { stdio: 'inherit' })
      for (const license of source.licenses) copyFileSync(join(directory, license), join(licenses, `${source.name}-${basename(license)}`))
    }
    execFileSync('/bin/bash', [BUILD_SCRIPT, join(work, 'sources'), join(work, 'build'), build], {
      stdio: 'inherit', env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: minimumMacOS },
    })
    renameSync(join(build, 'configure.txt'), join(licenses, 'ffmpeg-configure.txt'))
    writeFileSync(join(licenses, 'SOURCES.txt'), sourceList(sources))
    renameSync(build, finished)
    return finished
  } finally { rmSync(work, { recursive: true, force: true }) }
}

/**
 * Replace the payload directory with the pinned build for one release target. The manifest is written last, so a
 * failed preparation leaves no directory that packaging accepts.
 * @param options - Target, directories and macOS deployment target.
 * @returns Resolves after the payload passes its file checks.
 */
export async function prepareFfmpeg(options: FfmpegPreparation): Promise<void> {
  const { platform, arch, output, cache } = options
  rmSync(output, { recursive: true, force: true })
  for (const directory of ['bin', 'fonts', 'licenses']) mkdirSync(join(output, directory), { recursive: true })
  mkdirSync(cache, { recursive: true })
  let version: string
  if (platform === 'win32') {
    if (arch !== 'x64') throw new Error(`desktop FFmpeg: no pinned Windows ${arch} build`)
    version = await prepareWindows(output, cache)
  } else {
    if (platform === 'darwin' && options.minimumMacOS === undefined) throw new Error('desktop FFmpeg: macOS preparation needs a deployment target')
    cpSync(await buildNative(platform, arch, cache, options.minimumMacOS ?? ''), output, { recursive: true })
    version = lock.macos.version
  }
  const { font } = lock
  copyFileSync(await downloadLocked(font, cache), join(output, 'fonts', FFMPEG_CAPTION_FONT))
  copyFileSync(join(LICENSE_TEXTS, 'NotoSansCJK-OFL-1.1.txt'), join(output, 'licenses', 'NotoSansCJK-OFL-1.1.txt'))
  await writeFfmpegManifest(output, version, platform)
  await verifyFfmpegResources(output, platform)
}
