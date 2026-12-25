/** Select the cloud environment one package ships and write it for electron-builder. */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import environments from '../packaging/cloud-environments.json' with { type: 'json' }
import { resolvePackagedCloud, type CloudEnvironmentName, type PackagedCloud } from '../src/cloud-environment.ts'

/** Packaging mode that decides which environments are acceptable. */
export interface CloudSelection {
  readonly cloud: CloudEnvironmentName | undefined
  readonly unsigned: boolean
  readonly skipNotarization: boolean
}

/**
 * Resolve the explicitly selected environment. Release builds must be connected, and builds for the production update
 * channel must use the production cloud.
 * @param selection - Parsed packaging command.
 * @param updateEnvironment - `DSH_DESKTOP_AUTO_UPDATE_ENV` of a release build.
 * @param settings - Settings by environment name; defaults to `packaging/cloud-environments.json`.
 * @returns Settings to package.
 * @throws When no environment is selected, the mode forbids it, or one of its settings is missing.
 */
export function selectPackagedCloud(
  selection: CloudSelection, updateEnvironment: string | undefined, settings: Readonly<Record<string, unknown>> = environments,
): PackagedCloud {
  const { cloud } = selection
  if (cloud === undefined) throw new Error('desktop package: select the cloud environment with --cloud staging, production or none')
  if (!selection.unsigned && !selection.skipNotarization) {
    if (cloud === 'none') throw new Error('desktop package: a release build requires --cloud staging or production')
    if (updateEnvironment === 'production' && cloud !== 'production') {
      throw new Error('desktop package: the production update channel requires --cloud production')
    }
  }
  return resolvePackagedCloud(cloud, settings[cloud])
}

/**
 * Write the selected settings, replacing those of an earlier build.
 * @param path - Target-owned file that electron-builder copies into the application resources.
 * @param cloud - Validated settings.
 */
export function writePackagedCloud(path: string, cloud: PackagedCloud): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(cloud, null, 2)}\n`)
}
