// @vitest-environment node
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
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
  close?(): Promise<void>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

interface ChromiumLauncher {
  executablePath(): string
  launch(options?: { headless?: boolean }): Promise<BrowserInstance>
}

function loadChromium(): ChromiumLauncher | null {
  const repoRoot = process.cwd()
  const candidates = [
    resolve(repoRoot, 'hua/benchmarks/canvas-render/package.json'),
    resolve(repoRoot, 'hua/e2e/package.json'),
    resolve(repoRoot, 'apps/web/package.json'),
    resolve(repoRoot, 'package.json'),
  ]
  for (const anchor of candidates) {
    if (!existsSync(anchor)) continue
    const req = createRequire(anchor)
    for (const pkg of ['playwright-core', 'playwright']) {
      try {
        const mod = req(pkg) as { chromium?: ChromiumLauncher }
        if (mod.chromium && existsSync(mod.chromium.executablePath())) {
          return mod.chromium
        }
      } catch (_error) {
        // Try the next workspace resolver when playwright is not installed at this anchor.
      }
    }
  }
  return null
}

function parseRgb(color: string, backdrop?: string): [number, number, number] {
  const match = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/u.exec(color)
  if (!match) throw new Error(`Expected rgb() color, got ${color}`)
  const rgb: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (!match[4] || !backdrop) return rgb
  const alpha = Number(match[4])
  const [r, g, b] = parseRgb(backdrop)
  return [
    rgb[0] * alpha + r * (1 - alpha),
    rgb[1] * alpha + g * (1 - alpha),
    rgb[2] * alpha + b * (1 - alpha),
  ]
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number): number => {
    const norm = value / 255
    return norm <= 0.03928 ? norm / 12.92 : ((norm + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(fg: string, bg: string, backdrop?: string): number {
  const l1 = luminance(parseRgb(fg))
  const l2 = luminance(parseRgb(bg, backdrop))
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const VIRTUAL_ENTRY_ID = '/@hua-ui-cards-approval-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-ui-cards-approval-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const cardPath = resolve(repoRoot, 'hua/packages/client/ui-cards/src/client/spend-approval-card.tsx')
  const localesPath = resolve(repoRoot, 'hua/packages/client/ui-cards/src/client/locales.ts')
  const themeCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/design-platform.css')
  const baseCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/base.css')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import ${JSON.stringify(themeCssPath)}
import ${JSON.stringify(baseCssPath)}
import { SpendApprovalCard, SpendApprovalHistoryView } from ${JSON.stringify(cardPath)}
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

const noop = async () => undefined
const canAnswer = () => true

function App() {
  return React.createElement(
    'main',
    { style: { maxWidth: 820, margin: '0 auto', padding: 32, display: 'flex', flexDirection: 'column', gap: 18 } },
    React.createElement(SpendApprovalCard, {
      requestKey: 'req-pending-1',
      callId: 'call-pending-1',
      action: 'generate_image',
      target: '节点 · 镜头 1（晨光）',
      model: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      sessionSpent: { amount: 0.4, currency: 'USD' },
      quotaSource: 'byok',
      status: 'pending',
      canAnswer,
      onAllowOnce: noop,
      onAllowSession: noop,
      onReject: noop,
      t,
    }),
    React.createElement(SpendApprovalHistoryView, {
      data: {
        callId: 'call-hist-approved',
        action: 'generate_video',
        target: '分组 · 第一幕转场',
        model: 'Seedance 1.0',
        estimate: { amount: 0.8, currency: 'USD' },
        quotaSource: 'cloud',
        budgetDecision: 'require_approval',
        status: 'approved-once',
      },
      t,
    }),
    React.createElement(SpendApprovalHistoryView, {
      data: {
        callId: 'call-hist-rejected',
        action: 'run_flow',
        target: '流程组 · 夜景批量出图',
        model: 'Seedream 3.0',
        estimate: { amount: 3.5, currency: 'CNY' },
        quotaSource: 'byok',
        budgetDecision: 'require_approval',
        status: 'rejected',
      },
      t,
    }),
    React.createElement(SpendApprovalHistoryView, {
      data: {
        callId: 'call-hist-timeout',
        action: 'generate_image',
        target: '节点 · 镜头 4（天际线）',
        model: 'GPT Image 1',
        estimate: { amount: 0.25, currency: 'USD' },
        quotaSource: 'cloud',
        budgetDecision: 'require_approval',
        status: 'timed-out',
      },
      t,
    }),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(App))
`

  return {
    name: 'hua-ui-cards-approval-browser-fixture',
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

describe('SpendApprovalCard real theme browser acceptance', () => {
  it.skipIf(!loadChromium())('renders readable badges and session approval button under real light and dark themes', async () => {
    const chromium = loadChromium()!
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-cards')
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

    const browser = await chromium.launch({ headless: true })
    const screenshotDir = resolve(pkgRoot, 'tests/__screenshots__')
    if (process.env.CAPTURE_SCREENSHOTS === '1') {
      mkdirSync(screenshotDir, { recursive: true })
    }

    try {
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        const pageErrors: string[] = []
        page.on?.('pageerror', error => { pageErrors.push(String(error)) })
        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}`, { waitUntil: 'networkidle' })
        await page.waitForSelector('[data-approval-card="interactive"]', { timeout: 10_000 })

        const colors = await page.evaluate(() => {
          const btn = document.querySelector('[data-approval-card="interactive"] footer button:last-child')
          const badges = Array.from(document.querySelectorAll('[data-approval-card]'), card => {
            const badge = card.querySelector('header strong + span')
            if (!badge) throw new Error('Missing approval badge')
            const style = getComputedStyle(badge)
            return {
              status: card.getAttribute('data-approval-status'),
              color: style.color,
              bg: style.backgroundColor,
              cardBg: getComputedStyle(card).backgroundColor,
            }
          })
          const btnStyle = btn ? getComputedStyle(btn) : null
          return {
            badges,
            btnColor: btnStyle?.color ?? '',
            btnBg: btnStyle?.backgroundColor ?? '',
          }
        })

        expect(pageErrors, `${theme} page errors`).toEqual([])
        expect(colors.badges.map(badge => badge.status)).toEqual(['pending', 'approved-once', 'rejected', 'timed-out'])
        for (const badge of colors.badges) {
          const ratio = contrastRatio(badge.color, badge.bg, badge.cardBg)
          expect(ratio, `${theme} ${badge.status} badge contrast`).toBeGreaterThanOrEqual(4.5)
        }
        expect(contrastRatio(colors.btnColor, colors.btnBg), `${theme} approval session button contrast (${colors.btnColor} on ${colors.btnBg})`).toBeGreaterThanOrEqual(4.5)

        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({
            path: resolve(screenshotDir, `spend-approval-${theme}.png`),
            fullPage: false,
          })
        }
        await page.close?.()
      }
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30_000)
})
