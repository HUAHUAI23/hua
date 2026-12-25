// @vitest-environment node
/** Layout, focus, and discard behavior of the migrated dialogs in a real browser with the product theme. */
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin, type ViteDevServer } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

interface BrowserPage {
  on(event: 'pageerror', listener: (error: unknown) => void): void
  setDefaultTimeout(milliseconds: number): void
  goto(url: string): Promise<unknown>
  waitForSelector(selector: string): Promise<unknown>
  screenshot(options: { path: string }): Promise<Uint8Array>
  evaluate<R>(fn: () => R): Promise<R>
  click(selector: string): Promise<void>
  fill(selector: string, value: string): Promise<void>
  readonly keyboard: { press(key: string): Promise<void> }
  readonly mouse: { click(x: number, y: number): Promise<void> }
  setViewportSize(size: { width: number; height: number }): Promise<void>
  close(): Promise<void>
}

interface BrowserInstance {
  newPage(options: { viewport: { width: number; height: number }; reducedMotion: 'reduce' }): Promise<BrowserPage>
  close(): Promise<void>
}

interface ChromiumLauncher {
  executablePath(): string
  launch(options?: { headless?: boolean }): Promise<BrowserInstance>
}

type Scene = 'asset' | 'document' | 'staleness' | 'presets'

const SCENES: readonly Scene[] = ['asset', 'document', 'staleness', 'presets']
const ROOT = process.cwd()
const CLIENT = resolve(ROOT, 'hua/packages/client')
const ENTRY = '/@hua-ui-kit-dialogs-fixture.tsx'

function loadChromium(): ChromiumLauncher | null {
  for (const anchor of ['hua/benchmarks/canvas-render', 'hua/e2e', 'apps/web', '.']) {
    const manifest = resolve(ROOT, anchor, 'package.json')
    if (!existsSync(manifest)) continue
    const load = createRequire(manifest)
    for (const name of ['playwright-core', 'playwright']) {
      try {
        const { chromium } = load(name) as { chromium?: ChromiumLauncher }
        if (chromium && existsSync(chromium.executablePath())) return chromium
      } catch (_error) {
        // This workspace does not install the package; the next anchor may.
      }
    }
  }
  return null
}

const source = (path: string): string => JSON.stringify(resolve(CLIENT, path))
const theme = (name: string): string => JSON.stringify(resolve(ROOT, `packages/client/ui-theme/src/styles/${name}.css`))

const FIXTURE = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import ${theme('design-platform')}
import ${theme('base')}
import ${theme('gradient-shadow-text')}
import { installIconSprite } from ${JSON.stringify(resolve(ROOT, 'packages/client/ui-theme/src/client/icon-sprite.ts'))}
import { AssetFormModal } from ${source('ui-assets/src/client/AssetFormModal.tsx')}
import { zh as assetsZh } from ${source('ui-assets/src/client/locales.ts')}
import { CreateDocumentModal } from ${source('ui-documents/src/client/CreateDocumentModal.tsx')}
import { StalenessBanner } from ${source('ui-documents/src/client/StalenessBanner.tsx')}
import { createDocumentsQueryClient } from ${source('ui-documents/src/client/queries.ts')}
import { QueryClientProvider } from '@tanstack/react-query'
import { zh as documentsZh } from ${source('ui-documents/src/client/locales.ts')}
import { PresetManagerModal } from ${source('ui-free-chat/src/client/PresetManagerModal.tsx')}
import { zh as chatZh } from ${source('ui-free-chat/src/client/locales.ts')}

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.body.setAttribute('data-ds-dark-theme', '')
const translate = dictionary => (key, values) => Object.entries(values ?? {})
  .reduce((text, [name, value]) => text.replaceAll('{' + name + '}', String(value)), dictionary[key] ?? key)
const noop = () => {}
installIconSprite({ effect: run => { run() }, on: noop }, undefined)
const script = line => Array.from({ length: 40 }, (_, index) => '第' + (index + 1) + '场：' + line).join('\\n')

function Asset() {
  const [open, setOpen] = useState(true)
  return open ? <AssetFormModal asset={null} error={null} existingAssets={[]} onClose={() => setOpen(false)}
    onSubmit={noop} scopeDataState="ready" submitting={false} t={translate(assetsZh)} takenRefKeys={new Set()} /> : null
}

function CreateDocument() {
  const [open, setOpen] = useState(true)
  return open ? <CreateDocumentModal defaultKind="script" isSubmitting={false} onCancel={() => setOpen(false)}
    onSubmit={noop} t={translate(documentsZh)} /> : null
}

const actions = {
  readDocument: async (documentId, { version }) => ({
    document: { id: documentId, title: '总剧本' }, version, content: script(version === 1 ? '雨夜，主角独自出场' : '暴风雨夜，主角与反派同时出场'),
  }),
}
function Staleness() {
  return <StalenessBanner actions={actions} documentTitle="第一集分镜" isAskingAgent={false} isSyncing={false}
    onAskAgent={noop} onSyncBasis={noop} t={translate(documentsZh)} upstreamTitles={{ a: '总剧本', b: '人物小传' }}
    staleness={{ stale: true, changes: [{ documentId: 'a', version: 1, currentVersion: 2 }, { documentId: 'b', version: 1, currentVersion: 3 }] }} />
}

const preset = (id, builtin, name, category) => ({ id, builtin, name, category, variables: [], template: '把下面的内容改写成更有画面感的镜头描述，保留人物关系和时间顺序。' })
const presets = [
  preset('u1', false, '快节奏剪辑', '剪辑'), preset('u2', false, '旁白改写', '文案'),
  ...[['人物小传', '故事'], ['场景描写', '故事'], ['剧本润色', '剧本'], ['对白优化', '剧本'], ['分镜拆解', '分镜'], ['节奏检查', '分镜']]
    .map(([name, category], index) => preset('b' + index, true, name, category)),
]
function Presets() {
  const [open, setOpen] = useState(true)
  return <PresetManagerModal onClose={() => setOpen(false)} onCreate={async input => input} onDelete={async () => {}}
    onUpdate={async (_id, input) => input} open={open} presets={presets} t={translate(chatZh)} />
}

const scene = { asset: Asset, document: CreateDocument, staleness: Staleness, presets: Presets }[params.get('scene')]
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={createDocumentsQueryClient()}>{React.createElement(scene)}</QueryClientProvider>,
)
`

const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; font-family: 'Noto Sans SC', 'Noto Sans CJK SC', sans-serif; }
body { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
</style></head><body><div id="root"></div><script type="module" src="${ENTRY}"></script></body></html>`

const fixture: Plugin = {
  name: 'hua-ui-kit-dialogs-fixture',
  resolveId: id => id === ENTRY ? ENTRY : undefined,
  load: id => id === ENTRY ? FIXTURE : undefined,
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (!request.url?.startsWith('/?')) {
        next()
        return
      }
      void server.transformIndexHtml(request.url, HTML).then((html) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(html)
      }, next)
    })
  },
}

/** Read the geometry of the top dialog and whether its content scrolls. */
function measure(): { top: number; bottom: number; right: number; footerBottom: number; footerTop: number; scrolls: boolean; pageScrolls: boolean } {
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!
  const buttons = [...dialog.querySelectorAll<HTMLElement>('button')]
  // The close button is last in DOM order; the action row sits right before it.
  const action = buttons.at(-2)!.getBoundingClientRect()
  const box = dialog.getBoundingClientRect()
  return {
    top: box.top, bottom: box.bottom, right: box.right, footerTop: action.top, footerBottom: action.bottom,
    scrolls: [...dialog.querySelectorAll<HTMLElement>('*')].some(item => (
      getComputedStyle(item).overflowY === 'auto' && item.tagName !== 'TEXTAREA' && item.scrollHeight > item.clientHeight + 1)),
    pageScrolls: document.documentElement.scrollWidth > window.innerWidth,
  }
}

const chromium = loadChromium()

describe.skipIf(!chromium)('migrated dialogs in a browser', () => {
  let server: ViteDevServer
  let browser: BrowserInstance
  let origin = ''

  beforeAll(async () => {
    server = await createServer({
      // The fixture entry resolves its bare imports from this package.
      root: resolve(CLIENT, 'ui-documents'),
      cacheDir: resolve(CLIENT, 'ui-kit/node_modules/.vite-dialogs'),
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, fs: { allow: [ROOT] } },
      plugins: [tsconfigPaths({ projects: [resolve(ROOT, 'tsconfig.base.json')] }), fixture],
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('fixture server has no port')
    origin = `http://127.0.0.1:${address.port}`
    browser = await chromium!.launch({ headless: true })
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
    await server?.close()
  })

  async function open(scene: Scene, width: number, height: number, mode: 'light' | 'dark' = 'light') {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(10_000)
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(String(error)) })
    await page.goto(`${origin}/?scene=${scene}&theme=${mode}`)
    expect(errors).toEqual([])
    if (scene === 'staleness') await page.click('[data-testid="document-staleness-banner"] button')
    await page.waitForSelector('[role="dialog"]')
    if (scene === 'staleness') await page.waitForSelector('[data-testid="version-diff-content"]')
    expect(errors).toEqual([])
    return page
  }

  it('keeps every dialog inside the window with its actions visible', async () => {
    for (const scene of SCENES) {
      const page = await open(scene, 1440, 900)
      for (const [width, height] of [[1440, 900], [1100, 700], [1100, 320]] as const) {
        await page.setViewportSize({ width, height })
        const box = await page.evaluate(measure)
        const at = `${scene} ${width}x${height} ${JSON.stringify(box)}`
        expect(box.top, at).toBeGreaterThanOrEqual(0)
        expect(box.bottom, at).toBeLessThanOrEqual(height)
        expect(box.right, at).toBeLessThanOrEqual(width)
        expect(box.footerTop, at).toBeGreaterThan(box.top)
        expect(box.footerBottom, at).toBeLessThanOrEqual(box.bottom)
        expect(box.pageScrolls, at).toBe(false)
        if (height === 320) expect(box.scrolls, at).toBe(true)
      }
      await page.close()
    }
  }, 60_000)

  it('focuses the invalid field and keeps typed content after a mask click', async () => {
    const page = await open('asset', 1100, 700)
    await page.click('button[type="submit"]')
    const invalid = await page.evaluate(() => {
      const field = document.activeElement as HTMLInputElement
      const message = document.getElementById(field.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '')
      return {
        invalid: field.getAttribute('aria-invalid'), message: message?.textContent,
        below: (message?.getBoundingClientRect().top ?? 0) >= field.getBoundingClientRect().bottom,
      }
    })
    expect(invalid).toEqual({ invalid: 'true', message: '请输入名称。', below: true })

    await page.fill('[role="dialog"] input', '林晚')
    await page.mouse.click(5, 5)
    await page.waitForSelector('[role="dialog"] [role="alert"]')
    expect(await page.evaluate(() => document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value)).toBe('林晚')
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => [document.querySelectorAll('[role="dialog"]').length, document.querySelector('[role="dialog"] [role="alert"]')]))
      .toEqual([1, null])
    await page.close()
  }, 60_000)

  it('opens a dropdown above the dialog, next to its trigger, and closes only the dropdown on Escape', async () => {
    const page = await open('staleness', 1100, 700)
    await page.click('[role="dialog"] [aria-haspopup]')
    await page.waitForSelector('[role="menu"], [role="listbox"]')
    const menu = await page.evaluate(() => {
      const trigger = document.querySelector('[role="dialog"] [aria-haspopup]')!.getBoundingClientRect()
      const list = document.querySelector('[role="menu"], [role="listbox"]')!
      const box = list.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return { onTop: list.contains(hit), gap: box.top - trigger.bottom, left: Math.abs(box.left - trigger.left), width: box.width - trigger.width }
    })
    expect(menu.onTop).toBe(true)
    expect(menu.gap).toBeGreaterThanOrEqual(0)
    expect(menu.gap).toBeLessThan(16)
    expect(menu.left).toBeLessThan(4)
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => [
      document.querySelectorAll('[role="menu"], [role="listbox"]').length,
      document.querySelectorAll('[role="dialog"]').length,
    ])).toEqual([0, 1])
    await page.close()
  }, 60_000)

  it.runIf(process.env.CAPTURE_SCREENSHOTS === '1')('captures light and dark screenshots', async () => {
    const directory = resolve(CLIENT, 'ui-kit/tests/__screenshots__')
    mkdirSync(directory, { recursive: true })
    for (const scene of SCENES) {
      for (const mode of ['light', 'dark'] as const) {
        const page = await open(scene, 1440, 900, mode)
        if (scene === 'asset') await page.click('button[type="submit"]')
        for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
          await page.setViewportSize({ width, height })
          await page.screenshot({ path: resolve(directory, `${scene}-${mode}-${width}.png`) })
        }
        if (scene === 'asset') {
          await page.fill('[role="dialog"] input', '旧港口')
          // The border still fades from the error color.
          await page.evaluate(async () => { await Promise.all(document.getAnimations().map(animation => animation.finished)) })
          await page.screenshot({ path: resolve(directory, `asset-named-${mode}-1100.png`) })
        }
        await page.close()
      }
    }
  }, 60_000)
})
