/** Public dsh commands using the immutable runtime carried by the Desktop installation. */

import { readFile } from 'node:fs/promises'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { runCli } from '@deepseek-ai/dsh/lib/bin.js'

/**
 * Locate the archive containing a packaged runtime.
 * @param runtimeDir - Prepared or ASAR-contained runtime directory.
 * @returns Parent archive path, or undefined for a prepared directory.
 */
export function runtimeArchivePath(runtimeDir: string): string | undefined {
  const parent = dirname(runtimeDir)
  return basename(parent) === 'app.asar' ? parent : undefined
}

/**
 * Give `dsh hua-run` the settings the packaged Desktop shell gives its Host: call the services the user configured
 * instead of simulating them, and use the FFmpeg payload shipped beside the runtime. `@hua/ffmpeg` verifies the
 * recorded digests before running it, so a missing or invalid manifest disables only compose.
 * @param resources - Application resources directory.
 * @returns Completion after `process.env` carries the settings.
 */
async function usePackagedSettings(resources: string): Promise<void> {
  const root = join(resources, 'ffmpeg', `${process.platform}-${process.arch}`)
  const manifest = await readFile(join(root, 'manifest.json'), 'utf8')
    .then(text => JSON.parse(text) as Partial<Record<'version' | 'ffmpegSha256' | 'ffprobeSha256', string>> | null)
    .catch(() => null)
  Object.assign(process.env, {
    HUA_MODEL_MODE: process.env.HUA_MODEL_MODE || 'real',
    HUA_FFMPEG_ROOT: root,
    HUA_FFMPEG_VERSION: manifest?.version ?? '',
    HUA_FFMPEG_SHA256: manifest?.ffmpegSha256 ?? '',
    HUA_FFPROBE_SHA256: manifest?.ffprobeSha256 ?? '',
  })
}

/**
 * Run the ordinary CLI with Desktop's bundled package manager and reserved-profile plugin access.
 * @param supportDir - Physical Desktop runtime directory containing the primary-runtime payload and Node launchers.
 * @returns Completion of the selected CLI command; profile plugins own their process lifetime.
 */
export async function runDesktopCli(supportDir: string): Promise<void> {
  if (process.argv.includes('hua-run')) await usePackagedSettings(dirname(supportDir))
  await runCli({
    manageDesktopProfile: true,
    packageManager: {
      command: process.execPath,
      args: ['--expose-internals', join(supportDir, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
        PATH: `${join(supportDir, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
      },
    },
  })
}

if (import.meta.main) {
  if (process.platform === 'win32') {
    const { installWindowsCliSignals } = await import('./windows-cli-signals.ts')
    await installWindowsCliSignals()
  }
  const runtimeDir = resolve(import.meta.dirname, '../../../..')
  await runDesktopCli(join(dirname(runtimeArchivePath(runtimeDir) ?? runtimeDir), 'runtime'))
}
