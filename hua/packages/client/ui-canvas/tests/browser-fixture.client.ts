/** Shared Vite setup of the browser fixtures. `@hua/canvas` also exports a Node-only plan fake, so its built-ins are stubbed. */
import type { Plugin } from 'vite'

const STUBS: Readonly<Record<string, string>> = {
  'node:crypto': 'export const createHash = () => { throw new Error("createHash is unavailable in browser fixtures") }',
  'node:util': 'export const isDeepStrictEqual = () => { throw new Error("isDeepStrictEqual is unavailable in browser fixtures") }',
}

/**
 * Stub the Node built-ins imported by `@hua/canvas` and keep each fixture's dependency cache separate, so specs can run together.
 * @param name - distinct cache directory name of the spec.
 * @returns the plugin, to be placed before other resolvers.
 */
export function browserFixture(name: string): Plugin {
  return {
    name: 'hua-browser-fixture',
    enforce: 'pre',
    config: () => ({ cacheDir: `node_modules/.vite/${name}` }),
    resolveId: id => Object.hasOwn(STUBS, id) ? `\0hua-stub:${id}` : null,
    load: id => id.startsWith('\0hua-stub:') ? STUBS[id.slice('\0hua-stub:'.length)] : null,
  }
}
