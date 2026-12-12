/** Desktop resource locations and signing-aware verification for the shared runtime builder. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { preparePrimaryRuntime as preparePayload, smokePrimaryRuntime as smokePayload } from '../../../scripts/primary-runtime/prepare.ts'
import { parsePrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import {
  desktopDevelopmentTargetBuildPaths,
  resolveDesktopBuildTarget,
  resolveDesktopTargetBuildPaths,
  type DesktopDevelopmentTarget,
} from './desktop-build-paths.mjs'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

/**
 * Prepare Desktop resources for its selected packaging target.
 * @param options - Signed Windows packaging defers execution until its supervised signing stage.
 * @returns Resolves after preparation and, unless deferred, native-target execution checks.
 */
export async function preparePrimaryRuntime(options: { deferSmoke?: boolean } = {}): Promise<void> {
  const paths = resolveDesktopTargetBuildPaths()
  await preparePrimaryRuntimeAt(resolveDesktopBuildTarget(), paths, options.deferSmoke ?? false)
}

/**
 * Prepare the locked primary runtime for an unpackaged development target.
 * @param target - Development platform whose runtime will launch Electron.
 * @returns The prepared runtime directory after native-target smoke checks.
 */
export async function prepareDevelopmentPrimaryRuntime(target: DesktopDevelopmentTarget): Promise<string> {
  const paths = desktopDevelopmentTargetBuildPaths(target)
  await preparePrimaryRuntimeAt(target, paths, false)
  return join(paths.runtime, 'primary-runtime')
}

async function preparePrimaryRuntimeAt(
  target: DesktopDevelopmentTarget,
  paths: { runtime: string; downloads: string },
  deferSmoke: boolean,
): Promise<void> {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  await preparePayload({ target, output: paths.runtime, cache: paths.downloads, version })
  if (!deferSmoke) smokePrimaryRuntime(join(paths.runtime, 'primary-runtime'))
}

/**
 * Verify Desktop's complete payload after preparation or platform signing.
 * @param root - Final payload directory, including any platform signatures.
 */
export function smokePrimaryRuntime(root: string): void {
  const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')))
  if (manifest.platform !== process.platform || manifest.arch !== process.arch) return
  if (Object.keys(manifest.pythonPackages).length === 0) throw new Error('primary runtime: missing Python distribution versions; prepare the payload before running its smoke checks.')
  const entries = workspaceDependencyPaths(root, manifest)
  if (entries.node === undefined || entries.pnpm === undefined) throw new Error('primary runtime: the Desktop payload must declare node and pnpm components.')
  smokePayload(root, scrubWindowsSigningEnvironment(process.env))
}

if (import.meta.main) await preparePrimaryRuntime()
