// @vitest-environment node
import { existsSync, mkdirSync } from 'node:fs'
import { loadChromium } from '../../ui-kit/tests/chromium.client.ts'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  screenshot(options: { path: string; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

const VIRTUAL_ENTRY_ID = '/@hua-free-chat-states-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = VIRTUAL_ENTRY_ID

function fixturePlugin(repoRoot: string): Plugin {
  const source = (path: string) => JSON.stringify(resolve(repoRoot, path))
  const entrySource = `
import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import ${source('packages/client/ui-theme/src/styles/design-platform.css')}
import ${source('packages/client/ui-theme/src/styles/base.css')}
import ${source('packages/client/ui-theme/src/styles/gradient-shadow-text.css')}
import ${source('hua/packages/client/ui-brand/src/client/theme.css')}
import { TemplateDock } from ${source('hua/packages/client/ui-free-chat/src/client/TemplateDock.tsx')}
import { zh } from ${source('hua/packages/client/ui-free-chat/src/client/locales.ts')}
const theme = new URLSearchParams(location.search).get('theme')
document.body.toggleAttribute('data-ds-dark-theme', theme === 'dark')
document.documentElement.style.colorScheme = theme
const editors = new Map()
const inputActions = { insertText: () => true }
const props = { editors, inputActions, binding: async () => undefined, t: key => zh[key] }
function Scene() {
  useEffect(() => {
    editors.get('chat')({ name: '分集细纲', variables: ['集数', '梗概'] })
  }, [])
  return <TemplateDock {...props} id="chat" />
}
createRoot(document.getElementById('root')).render(<Scene />)
`
  return {
    name: 'hua-free-chat-states-browser-fixture',
    resolveId(id) {
      if (id === VIRTUAL_ENTRY_ID) return RESOLVED_VIRTUAL_ENTRY_ID
      return undefined
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_ENTRY_ID) return entrySource
      return undefined
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/?') || req.url === '/' || req.url === '/index.html') {
          const rawHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>body { padding: 24px; background: var(--dsw-alias-bg-base); }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${VIRTUAL_ENTRY_ID}"></script>
  </body>
</html>`
          void server.transformIndexHtml(req.url, rawHtml).then(html => {
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(html)
          }, next)
          return
        }
        next()
      })
    },
  }
}

const chromium = loadChromium<BrowserInstance>()

describe.skipIf(!chromium)('TemplateDock light/dark theme browser screenshots', () => {
  it('shows the first blank and waits for input', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-free-chat')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [
        tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }),
        fixturePlugin(repoRoot),
      ],
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') {
      await server.close()
      throw new Error('Failed to bind local Vite test server')
    }

    const screenshotDir = resolve(pkgRoot, 'tests/__screenshots__')
    mkdirSync(screenshotDir, { recursive: true })
    const browser = await chromium!.launch({ headless: true })

    try {
      const backgrounds = new Set<string>()
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 540, height: 250 } })
        const pageErrors: string[] = []
        page.on?.('pageerror', err => { pageErrors.push(String(err)) })

        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}`, { waitUntil: 'networkidle' })
        expect(pageErrors).toEqual([])
        await page.waitForSelector('textarea', { timeout: 10_000 })
        expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA')
        expect(pageErrors).toEqual([])
        backgrounds.add(await page.evaluate(() => getComputedStyle(document.body).backgroundColor))

        const outPath = resolve(screenshotDir, `free-chat-${theme}.png`)
        await page.screenshot({ path: outPath, fullPage: true })
        expect(existsSync(outPath)).toBe(true)
      }
      expect(backgrounds.size).toBe(2)
    } finally {
      await browser.close()
      await server.close()
    }
  }, 90_000)
})
