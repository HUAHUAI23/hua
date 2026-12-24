/** The FFmpeg payload packaged under `resources/ffmpeg/<platform>-<arch>` and the Host configuration derived from it. */

import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** File at the payload root that records the identity `@hua/ffmpeg` verifies before running either program. */
export const FFMPEG_MANIFEST = 'manifest.json'

/** The only file allowed in the payload's `fonts` directory; `@hua/ffmpeg` pins its digest. */
export const FFMPEG_CAPTION_FONT = 'NotoSansCJK-Regular.ttc'

/** Identity of the two packaged programs, computed after code signing because signing rewrites them. */
export interface FfmpegManifest {
  readonly schemaVersion: 1
  /** Version token printed by `ffmpeg -version`. */
  readonly version: string
  readonly ffmpegSha256: string
  readonly ffprobeSha256: string
}

function program(root: string, tool: 'ffmpeg' | 'ffprobe', platform: NodeJS.Platform): string {
  return join(root, 'bin', platform === 'win32' ? `${tool}.exe` : tool)
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Read and validate a payload manifest.
 * @param root - Payload directory containing `bin`, `fonts` and `licenses`.
 * @returns Recorded version and digests.
 * @throws When the manifest is missing or malformed.
 */
export async function readFfmpegManifest(root: string): Promise<FfmpegManifest> {
  const value = JSON.parse(await readFile(join(root, FFMPEG_MANIFEST), 'utf8')) as Partial<Record<keyof FfmpegManifest, unknown>> | null
  const { schemaVersion, version, ffmpegSha256, ffprobeSha256 } = value ?? {}
  const digest = /^[a-f0-9]{64}$/u
  if (schemaVersion !== 1 || typeof version !== 'string' || !/^\S+$/u.test(version)
    || typeof ffmpegSha256 !== 'string' || !digest.test(ffmpegSha256)
    || typeof ffprobeSha256 !== 'string' || !digest.test(ffprobeSha256)) {
    throw new Error(`desktop FFmpeg: invalid manifest in ${root}`)
  }
  return { schemaVersion, version, ffmpegSha256, ffprobeSha256 }
}

/**
 * Record the digests of the current program files. Call after every step that changes them, including signing.
 * @param root - Payload directory.
 * @param version - Version token both programs print.
 * @param platform - Payload platform.
 * @returns The written manifest.
 */
export async function writeFfmpegManifest(root: string, version: string, platform: NodeJS.Platform): Promise<FfmpegManifest> {
  const [ffmpeg, ffprobe] = await Promise.all([
    readFile(program(root, 'ffmpeg', platform)), readFile(program(root, 'ffprobe', platform)),
  ])
  const manifest: FfmpegManifest = { schemaVersion: 1, version, ffmpegSha256: sha256(ffmpeg), ffprobeSha256: sha256(ffprobe) }
  await writeFile(join(root, FFMPEG_MANIFEST), `${JSON.stringify(manifest, undefined, 2)}\n`)
  return manifest
}

/**
 * Reject an incomplete payload, stale digests, or a build configured with GPL or nonfree components.
 * Reads files only, so it also covers payloads the build host cannot execute.
 * @param root - Payload directory.
 * @param platform - Payload platform.
 * @returns Resolves when the payload is complete and matches its manifest.
 */
export async function verifyFfmpegResources(root: string, platform: NodeJS.Platform): Promise<void> {
  const manifest = await readFfmpegManifest(root)
  for (const [tool, expected] of [['ffmpeg', manifest.ffmpegSha256], ['ffprobe', manifest.ffprobeSha256]] as const) {
    const bytes = await readFile(program(root, tool, platform))
    if (sha256(bytes) !== expected) throw new Error(`desktop FFmpeg: ${tool} does not match its manifest in ${root}`)
    // Both programs embed the version and configure arguments they print in their banner.
    if (!bytes.includes(manifest.version) || !bytes.includes('--enable-shared')) {
      throw new Error(`desktop FFmpeg: ${tool} is not the shared ${manifest.version} build`)
    }
    for (const option of ['--enable-gpl', '--enable-nonfree']) {
      if (bytes.includes(option)) throw new Error(`desktop FFmpeg: ${tool} was configured with ${option}`)
    }
  }
  const fonts = await readdir(join(root, 'fonts'))
  if (fonts.length !== 1 || fonts[0] !== FFMPEG_CAPTION_FONT) throw new Error(`desktop FFmpeg: expected only ${FFMPEG_CAPTION_FONT} in ${join(root, 'fonts')}`)
  if ((await readdir(join(root, 'licenses'))).length === 0) throw new Error(`desktop FFmpeg: no license texts in ${root}`)
}

/**
 * Configure the Host of a packaged application to use only the payload shipped beside it. The result overrides
 * inherited `HUA_FF*` variables. An unreadable manifest yields an empty identity, which `@hua/ffmpeg` reports as
 * `HUA_FFMPEG_UNAVAILABLE` while the rest of the Host keeps working.
 * @param resources - `process.resourcesPath` of the packaged application.
 * @param platform - Running platform.
 * @param arch - Running architecture.
 * @returns Environment consumed by the `hua-ffmpeg` entry of `@hua/hua-base`.
 */
export async function packagedFfmpegEnvironment(
  resources: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch,
): Promise<{ HUA_FFMPEG_ROOT: string; HUA_FFMPEG_VERSION: string; HUA_FFMPEG_SHA256: string; HUA_FFPROBE_SHA256: string }> {
  const root = join(resources, 'ffmpeg', `${platform}-${arch}`)
  const manifest = await readFfmpegManifest(root).catch((error: unknown) => {
    console.warn('desktop FFmpeg: packaged resources are unavailable', error)
    return undefined
  })
  return {
    HUA_FFMPEG_ROOT: root,
    HUA_FFMPEG_VERSION: manifest?.version ?? '',
    HUA_FFMPEG_SHA256: manifest?.ffmpegSha256 ?? '',
    HUA_FFPROBE_SHA256: manifest?.ffprobeSha256 ?? '',
  }
}
