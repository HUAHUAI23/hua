/** Resolve SDK fixture dependencies from the same installation as the running CLI. */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const cli = createRequire(new URL('../../../apps/cli/package.json', import.meta.url))

/**
 * Source launches use tsx workspace paths. Built launches use the CLI's installed dependencies.
 * @param name - CLI dependency name.
 * @returns ESM specifier for the active runtime.
 */
export function fixtureImport(name: string): string {
  return process.env.TSX_TSCONFIG_PATH ? name : pathToFileURL(cli.resolve(name)).href
}
