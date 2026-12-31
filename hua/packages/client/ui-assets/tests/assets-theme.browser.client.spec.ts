// @vitest-environment node
import { mkdirSync } from 'node:fs'
import { loadChromium } from '../../ui-kit/tests/chromium.client.ts'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  click(selector: string): Promise<void>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  screenshot(options: { path: string; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
  close?(): Promise<void>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

const VIRTUAL_ENTRY_ID = '/@hua-ui-assets-theme-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-ui-assets-theme-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const boardPath = resolve(repoRoot, 'hua/packages/client/ui-assets/src/client/AssetLibrary.tsx')
  const queriesPath = resolve(repoRoot, 'hua/packages/client/ui-assets/src/client/queries.ts')
  const localesPath = resolve(repoRoot, 'hua/packages/client/ui-assets/src/client/locales.ts')
  const themeCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/design-platform.css')
  const baseCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/base.css')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { newCanvasId, newProjectId, uuidv7 } from '@hua/ids'
import ${JSON.stringify(themeCssPath)}
import ${JSON.stringify(baseCssPath)}
import ${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-brand/src/client/theme.css'))}
import { AssetLibrary } from ${JSON.stringify(boardPath)}
import { createStoryAssetsQueryClient } from ${JSON.stringify(queriesPath)}
import { zh } from ${JSON.stringify(localesPath)}

const params = new URLSearchParams(window.location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
if (theme === 'dark') {
  document.body.setAttribute('data-ds-dark-theme', '')
} else {
  document.body.removeAttribute('data-ds-dark-theme')
}

const t = (key, values) => {
  let text = zh[key] ?? key
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      text = text.replace(new RegExp('\\\\{' + k + '\\\\}', 'g'), String(v))
    }
  }
  return text
}

const canvasId = newCanvasId()
const emptyCanvas = newCanvasId()
const scope = { kind: 'project', id: newProjectId() }
const destination = newProjectId()
const now = Date.UTC(2026, 11, 22, 12, 0, 0)
const assetId1 = uuidv7(now)
const assetId2 = uuidv7(now - 1)
const assetId3 = uuidv7(now - 2)

const assets = [
  {
    id: assetId1,
    scope,
    type: 'character',
    refKey: 'char_1',
    name: '林晚',
    description: '女侦探，常穿浅灰风衣，冷静克制。',
    tags: ['主角', '雨夜'],
    origin: { author: 'person' },
    variantCount: 2,
    imageCount: 0,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: assetId2,
    scope,
    type: 'scene',
    refKey: 'scene_1',
    name: '旧港码头',
    description: '雾气弥漫的深夜货运码头，霓虹倒影。',
    tags: ['外景', '夜景'],
    origin: { author: 'person' },
    variantCount: 1,
    imageCount: 0,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: assetId3,
    scope,
    type: 'prop',
    refKey: 'prop_1',
    name: '黄铜钥匙',
    description: '刻有旧港编号 7 的复古钥匙。',
    tags: ['关键线索'],
    origin: { author: 'person' },
    variantCount: 1,
    imageCount: 0,
    createdAt: now,
    updatedAt: now,
  },
]

let offline = params.has('offline')
document.addEventListener('click', () => { offline = false }, { capture: true, once: true })
const actions = {
  directory: async () => {
    if (offline) throw new Error('HUA_STORAGE_FAILED')
    return {
      items: [
        { id: canvasId, projectId: scope.id, title: '主画布 · 第一集', createdAt: now, updatedAt: now },
        { id: emptyCanvas, title: '空画布', createdAt: now, updatedAt: now },
      ],
      unreadableIds: params.has('brokenDirectory') ? ['broken-canvas'] : [],
      currentProjectId: destination,
      workspaces: [{ projectId: scope.id, title: '海边来信' }, { projectId: destination, title: '雪原' }],
    }
  },
  copyAsset: async () => { throw new Error('unused') },
  listAssets: async (_scope, filter) => {
    if (_scope.id !== scope.id) return []
    if (filter?.type) return assets.filter(item => item.type === filter.type)
    return assets
  },
  listReservedRefs: async () => [],
  getAsset: async (id) => {
    const asset = assets.find(item => item.id === id) ?? assets[0]
    return {
      ...asset,
      variants: [
        {
          id: uuidv7(),
          assetId: asset.id,
          title: '默认造型', stateKey: 'base',
          refKey: 'var_' + asset.refKey.replace('_', '-') + '-base',
          description: asset.description,
          isDefault: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
      images: [],
      videos: [],
      voices: [],
    }
  },
  upsertAsset: async () => { throw new Error('unused') },
  deleteAsset: async () => undefined,
}

const originals = Array.from({ length: 1000 }, (_, index) => ({
  id: uuidv7(), revision: 0, kind: 'audio', title: '夜色-' + String(index + 1) + '.wav',
  createdAt: now - index, mime: 'audio/wav', source: 'upload', projectIds: [], canvasIds: [],
}))

function App() {
  return React.createElement(
    'div',
    { style: { width: '100vw', height: '100vh' } },
    React.createElement(AssetLibrary, {
      actions,
      queryClient: createStoryAssetsQueryClient(),
      listMedia: async ({ kind, cursor, limit, canvasId: selected }) => {
        if (offline) throw new Error('HUA_STORAGE_FAILED')
        if (params.has('brokenDirectory')) return { items: [] }
        if (selected === emptyCanvas || (params.has('offline') && kind === 'audio')) return { items: [] }
        if (kind !== 'audio') return { items: [], unreadableCanvasIds: [canvasId] }
        const start = Number(cursor ?? 0)
        const end = start + limit
        return { items: originals.slice(start, end), next: end < originals.length ? String(end) : undefined }
      },
      library: { currentCanvas: () => canvasId, uses: async () => [] },
      openStory: () => {},
      t,
    }),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(App))
`

  return {
    name: 'hua-ui-assets-theme-browser-fixture',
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
    <style>
      html, body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
      body { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
    </style>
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

describe.skipIf(!chromium)('AssetLibrary real theme browser acceptance', () => {
  it('renders the global assets page cleanly under real light and dark themes', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-assets')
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
      throw new Error('Failed to resolve fixture server port')
    }

    const browser = await chromium!.launch({ headless: true })
    const screenshotDir = resolve(pkgRoot, 'tests/__screenshots__')
    if (process.env.CAPTURE_SCREENSHOTS === '1') {
      mkdirSync(screenshotDir, { recursive: true })
    }

    try {
      const bgByTheme: Record<string, string> = {}
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        const pageErrors: string[] = []
        page.on?.('pageerror', error => { pageErrors.push(String(error)) })
        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}`, { waitUntil: 'networkidle' })
        await page.waitForSelector('[data-testid="hua-library"]', { timeout: 10_000 })
        await page.waitForSelector('text=林晚', { timeout: 10_000 })
        await page.waitForSelector('text=复制到工作区…', { timeout: 10_000 })

        await page.waitForSelector('text=有 1 张画布无法读取')
        await page.click('summary')
        await page.waitForSelector('details li:text-is("主画布 · 第一集 · 海边来信")')
        const info = await page.evaluate(() => ({
          bodyBg: getComputedStyle(document.body).backgroundColor,
          bodyFg: getComputedStyle(document.body).color,
        }))
        expect(pageErrors, `${theme} page errors`).toEqual([])
        bgByTheme[theme] = info.bodyBg

        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({
            path: resolve(screenshotDir, `assets-theme-${theme}.png`),
            fullPage: false,
          })
        }
        await page.click('button:text-is("音频")')
        await page.waitForSelector('text=夜色-1.wav')
        await page.click('input[type=checkbox]')
        await page.waitForSelector('text=已选 1 项')
        await page.click('button:text-is("下一页")')
        await page.waitForSelector('text=夜色-49.wav')
        expect(await page.evaluate(() => document.querySelectorAll('[data-testid="hua-library-audio"]').length)).toBe(48)
        await page.click('button:text-is("上一页")')
        await page.waitForSelector('input[type=checkbox]:checked')
        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}&offline`, { waitUntil: 'networkidle' })
        await page.waitForSelector('[role=alert] h2:text-is("无法加载资产")')
        expect(await page.evaluate(() => {
          const bounds = ['h2', 'p', 'button'].map(tag =>
            document.querySelector('[role=alert] ' + tag)?.getBoundingClientRect())
          return bounds.every(rect => rect && Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 2)
        })).toBe(true)
        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({ path: resolve(screenshotDir, `assets-error-${theme}.png`), fullPage: true })
        }
        await page.click('button:text-is("重试")')
        await page.waitForSelector('text=林晚')
        await page.click('button[aria-label^="所属画布"]')
        await page.click('[role=menuitem] span:text-is("空画布")')
        await page.waitForSelector('[data-testid="hua-assets-empty"]')
        expect(await page.evaluate(() => document.querySelector('[role=alert]'))).toBeNull()
        await page.click('button[aria-label^="所属画布"]')
        await page.click('[role=menuitem] span:text-is("全部画布")')
        await page.waitForSelector('text=林晚')
        await page.click('button:text-is("音频")')
        await page.waitForSelector('[data-testid="hua-assets-empty"]')
        expect(await page.evaluate(() => document.querySelector('[role=alert]'))).toBeNull()
        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}&brokenDirectory`, { waitUntil: 'networkidle' })
        await page.click('button:text-is("音频")')
        await page.waitForSelector('[data-testid="hua-assets-empty"] h2:text-is("没有匹配的资产")')
        await page.click('[role=alert] summary:text-is("有 1 张画布无法读取")')
        await page.waitForSelector('details li:text-is("broken-canvas")')
        await page.click('button:text-is("全部")')
        await page.waitForSelector('text=林晚')
        await page.click('button[aria-label^="来源"]')
        await page.click('[role=menuitem] span:text-is("生成")')
        await page.waitForSelector('[data-testid="hua-assets-empty"] h2:text-is("没有匹配的资产")')
        expect(pageErrors).toEqual([])
        await page.close?.()
      }
      expect(bgByTheme.light).not.toBe(bgByTheme.dark)
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30_000)
})
