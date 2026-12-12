import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { normalizePath, type Plugin } from 'vite'

/** Generated message namespaces must update together, including existing locale proxies. */
export function i18nHmr(): Plugin {
  const generatedRoot = normalizePath(fileURLToPath(new URL('../../../packages/i18n/src/paraglide/', import.meta.url)))
  const compileLock = fileURLToPath(new URL('../../../packages/i18n/src/.paraglide-compile.lock', import.meta.url))
  let timer: ReturnType<typeof setTimeout> | undefined

  return {
    name: 'mina-i18n-hmr',
    apply: 'serve',
    configureServer(server) {
      server.httpServer?.once('close', () => clearTimeout(timer))
    },
    hotUpdate({ file, modules, timestamp }) {
      if (this.environment.name !== 'client' || !normalizePath(file).startsWith(generatedRoot)) return
      const { moduleGraph, hot } = this.environment
      const invalidated = new Set<typeof modules[number]>()
      for (const mod of modules) moduleGraph.invalidateModule(mod, invalidated, timestamp, true)
      clearTimeout(timer)
      const reloadWhenCompiled = () => {
        // The compiler writes multiple locale modules. Wait for its lock to be
        // released so a reload cannot observe an incomplete namespace.
        if (existsSync(compileLock)) timer = setTimeout(reloadWhenCompiled, 100)
        else hot.send({ type: 'full-reload' })
      }
      timer = setTimeout(reloadWhenCompiled, 100)
      return []
    },
  }
}
