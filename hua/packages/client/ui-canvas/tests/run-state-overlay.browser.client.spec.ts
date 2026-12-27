// @vitest-environment node
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'
import { browserFixture } from './browser-fixture.client.ts'

interface BrowserBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  click(selector: string): Promise<void>
  screenshot(options: { path: string; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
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
      } catch {
        // Try the next workspace resolver when playwright is not installed at this anchor.
      }
    }
  }
  return null
}

const VIRTUAL_ENTRY_ID = '/@hua-run-state-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-run-state-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

const dict = {
  preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图',
  loading: '正在打开画布…', empty: '添加文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  queued: '排队中', submitting: '正在提交…', running: '生成中…',
  downloading: '正在准备结果…', cancelling: '正在取消…',
  runStateFailed: '失败', skipped: '因上游失败跳过',
  skippedDetail: '上游节点失败，已跳过此节点。',
  cancelled: '已取消', unknown: '等待确认', succeeded: '已完成',
  retryRun: '重试', cancel: '取消',
  taskError: '生成失败，请检查模型连接后重试。',
  taskDownloadFailed: '结果下载失败，请重试。',
  upstreamFailed: '上游节点失败，无法继续执行。',
  unknownConfirmTitle: '确认重试',
  unknownConfirmBody: '厂商可能已接受任务，确认后才会重试。再次运行可能产生重复费用。',
  unknownConfirmAction: '确认并重试',
}

const doc = new Y.Doc()
const entries = [
  { key: 'queued', title: '01 排队中', text: '等待前序任务释放并发槽位', x: 20, y: 30, status: 'queued' },
  { key: 'submitting', title: '02 提交中', text: '正在向生成厂商提交请求', x: 340, y: 30, status: 'submitting' },
  { key: 'running', title: '03 运行中', text: '远端模型正在渲染关键帧', x: 660, y: 30, status: 'running', progress: 68 },
  { key: 'downloading', title: '04 下载中', text: '正在下载产物并写入本地媒体库', x: 980, y: 30, status: 'downloading', progress: 92 },
  { key: 'failed', title: '05 失败态', text: '点击右侧重试按钮可重新发起', x: 20, y: 240, status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' },
  { key: 'skipped', title: '06 上游跳过', text: '上游分镜节点失败导致本节点跳过', x: 340, y: 240, status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' },
  { key: 'cancelled', title: '07 已取消', text: '用户主动取消了此次运行', x: 660, y: 240, status: 'cancelled' },
  { key: 'unknown', title: '08 结果待确认', text: '重试前弹出确认弹窗避免重复计费', x: 980, y: 240, status: 'unknown' },
]

const runStates = []
const idByKey = {}
for (const item of entries) {
  const id = newNodeId()
  idByKey[item.key] = id
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', item.key === 'running' ? 'agent' : 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', item.title)
  data.set('text', new Y.Text(item.text))
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x: item.x, y: item.y })
  if (item.key === 'running') {
    doc.getMap('nodeAttributions').set(id, {
      author: 'agent',
      action: 'created',
      seq: 1,
      sessionId: 'sess-run-state',
      callId: 'call-run-state-1',
    })
  }
  runStates.push({
    nodeId: id,
    runId: 'run-' + item.key,
    status: item.status,
    createdAt: 1000,
    updatedAt: 1000,
    ...(item.errorCode ? { errorCode: item.errorCode } : {}),
  })
}

const canvasId = newCanvasId()
window.__runStateIds = idByKey
const update = Y.encodeStateAsUpdate(doc)

const actions = {
  changed: () => {},
  snapshot: async () => ({ ok: true, value: { seq: 1, update } }),
  follow: async function* (_cid, _seq, signal) {
    await new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }) })
  },
  edit: async () => ({ ok: true, value: 1 }),
  onReset: () => () => {},
}

const images = {
  models: async () => [],
  run: async () => { throw new Error('unused') },
  read: async () => { throw new Error('unused') },
}

const generation = {
  models: async () => [],
  updateNode: async () => 1,
  runNode: async () => ({ id: 'run-retried', createdAt: 2000 }),
  cancelRun: async () => {},
  nodeRunStates: async () => runStates,
  followRuns: async function* (_cid, signal) {
    await new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }) })
  },
}

if (location.hash) {
  const [lang, theme] = location.hash.slice(1).split('-')
  const { NodeRunOverlay } = await import(${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/node-run-overlay.tsx'))})
  const { default: css } = await import(${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.module.css'))})
  const { GenerateImageCard } = await import(${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-cards/src/client/generate-image-card.tsx'))})
  const { GenerateVideoCard } = await import(${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-cards/src/client/generate-video-card.tsx'))})
  const { TaskProjectionStore } = await import(${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-cards/src/client/task-projection.ts'))})
  const locales = await import(${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-cards/src/client/locales.ts'))})
  await import(${JSON.stringify(resolve(repoRoot, 'packages/client/ui-theme/src/styles/design-platform.css'))})
  document.body.style.colorScheme = theme
  if (theme === 'dark') document.body.setAttribute('data-ds-dark-theme', '')
  const t = (key, params) => (locales[lang][key] ?? key).replace('{amount}', params?.amount ?? '{amount}')
  const canvasText = key => key === 'sourceCloud' ? (lang === 'zh' ? '云端 AI' : 'Cloud AI') : t(key)
  const samples = ['queued', 'running', 'cancel_pending', 'reconciling', 'downloading', 'expired', 'download_failed', 'offline', 'signed_out', 'account_mismatch']
  const cards = samples.map((sample, index) => {
    const pause = index >= 7 ? sample : undefined
    const phase = pause ? 'downloading' : sample
    const status = ['expired', 'download_failed'].includes(phase) ? 'failed'
      : ['cancel_pending', 'reconciling'].includes(phase) ? 'running' : phase
    const taskId = String(index)
    const runtime = { status, cloudDisplay: { phase, pause, revision: 1 },
      errorCode: phase === 'download_failed' ? 'HUA_TASK_DOWNLOAD_FAILED' : undefined }
    const video = index === 2 || index === 3
    const meta = { canvasId, taskId, nodeId: newNodeId(), status, source: 'cloud', mediaIds: [],
      modelName: video ? 'Seedance 1.0' : 'GPT Image 1', estimate: { currency: 'HUA_CREDIT', amount: 80 } }
    const actions = { tasks: new TaskProjectionStore(), onReset: () => () => {}, watchTask: () => () => {},
      getTask: async () => ({ ...runtime, taskId, source: 'cloud', media: [], statusVersion: 2 }) }
    return React.createElement('div', { key: taskId, style: { display: 'grid', gridTemplateColumns: '275px 1fr', gap: 16 } },
      React.createElement('div', { className: css.nodeShell },
        React.createElement(NodeRunOverlay, { runtime, t: canvasText, nodeId: meta.nodeId, nodeType: video ? 'video_generation' : 'image_generation', flows: {} })),
      React.createElement(video ? GenerateVideoCard : GenerateImageCard, { meta, t, actions, callId: taskId }))
  })
  createRoot(document.getElementById('root')).render(React.createElement('div', {
    className: css.surface, style: { display: 'grid', padding: 24, gap: 24, gridTemplateColumns: '1fr 1fr' }
  }, cards))
} else createRoot(document.getElementById('root')).render(
  React.createElement('div', { style: { position: 'relative', width: '1320px', height: '620px', background: '#f6f7f9' } },
    React.createElement(Surface, {
      canvasId,
      actions,
      images,
      generation,
      t: key => dict[key] ?? key,
    }),
  ),
)
`

  return {
    name: 'hua-run-state-fixture',
    resolveId(id) {
      if (id === VIRTUAL_ENTRY_ID) return RESOLVED_VIRTUAL_ENTRY_ID
      return null
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_ENTRY_ID) return entrySource
      return null
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === '/' || req.url === '/index.html') {
          const rawHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    :root {
      --dsw-alias-bg-base: #ffffff;
      --dsw-alias-bg-layer-2: #f1f5f9;
      --dsw-alias-bg-overlay: #ffffff;
      --dsw-alias-border-l3: #d8dee9;
      --dsw-alias-label-primary: #111827;
      --dsw-alias-label-secondary: #475569;
      --dsw-alias-label-caption: #64748b;
      --dsw-alias-label-primary-foreground: #ffffff;
      --dsw-alias-brand-primary: #2563eb;
      --dsw-alias-brand-text: #1d4ed8;
      --dsw-alias-button-primary-fill: #2563eb;
      --dsw-alias-state-error-primary: #dc2626;
      --dsw-alias-state-warn-primary: #d97706;
      --dsw-alias-state-success-primary: #16a34a;
      --dsw-alias-interactive-bg-hover: #eef2ff;
    }
    body { margin: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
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

const chromium = loadChromium()

describe.skipIf(!chromium)('NodeRunOverlay browser layout and screenshots', () => {
  it('renders all run states cleanly without badge collisions and opens the unknown confirmation dialog', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [
        browserFixture('run-state-overlay'),
        tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }),
        fixturePlugin(repoRoot),
      ],
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const browser = await chromium!.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 1320, height: 620 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-node-run-bar="true"][data-run-status="unknown"]', { timeout: 15_000 })

      const statuses = ['queued', 'submitting', 'running', 'downloading', 'failed', 'skipped', 'cancelled', 'unknown'] as const
      const metrics = await page.evaluate((list) => {
        const results: Record<string, { badge: BrowserBox | null; bar: BrowserBox | null; agentBadge?: BrowserBox | null }> = {}
        for (const status of list) {
          const shell = document.querySelector(`[data-run-status="${status}"][data-node-id]`)
          const badge = shell?.querySelector('[data-node-run-badge="true"]')?.getBoundingClientRect()
          const bar = shell?.querySelector('[data-node-run-bar="true"]')?.getBoundingClientRect()
          const agentBadge = shell?.getAttribute('data-agent-origin') === 'agent'
            ? shell.querySelector('button')?.getBoundingClientRect()
            : undefined
          results[status] = {
            badge: badge ? { x: badge.x, y: badge.y, width: badge.width, height: badge.height } : null,
            bar: bar ? { x: bar.x, y: bar.y, width: bar.width, height: bar.height } : null,
            ...(agentBadge ? { agentBadge: { x: agentBadge.x, y: agentBadge.y, width: agentBadge.width, height: agentBadge.height } } : {}),
          }
        }
        return results
      }, statuses)

      for (const status of statuses) {
        if (status === 'cancelled') {
          expect(metrics[status]?.bar).toBeNull()
          continue
        }
        if (status === 'skipped' || status === 'unknown') expect(metrics[status]?.badge?.width).toBe(0)
        else expect(metrics[status]?.badge?.width ?? 0).toBeGreaterThan(20)
        expect(metrics[status]?.bar?.width ?? 0).toBeGreaterThan(100)
      }
      // On the running Agent node, run badge (top-start) and AgentBadge (top-end) must not overlap horizontally.
      const runBadge = metrics.running?.badge
      const agentBadge = metrics.running?.agentBadge
      expect(runBadge).toBeTruthy()
      expect(agentBadge).toBeTruthy()
      expect((runBadge!.x + runBadge!.width)).toBeLessThan(agentBadge!.x)

      const shotDir = resolve(repoRoot, 'hua/packages/client/ui-canvas/tests/__screenshots__')
      mkdirSync(shotDir, { recursive: true })
      const gridShot = resolve(shotDir, 'node-run-states-light.png')
      await page.screenshot({ path: gridShot })

      // Open unknown confirmation dialog and capture screenshot.
      await page.click('[data-testid="node-run-unknown-retry-button"]')
      await page.waitForSelector('[data-testid="unknown-retry-dialog"]', { timeout: 5_000 })
      const dialogShot = resolve(shotDir, 'node-run-states-unknown-dialog.png')
      await page.screenshot({ path: dialogShot })

      const cloud = await browser.newPage({ viewport: { width: 1490, height: 970 } })
      cloud.on?.('pageerror', error => { errors.push(String(error)) })
      for (const lang of ['zh', 'en']) {
        for (const theme of ['light', 'dark']) {
          await cloud.goto('about:blank')
          await cloud.goto(`http://127.0.0.1:${port}/#${lang}-${theme}`, { waitUntil: 'networkidle' })
          await cloud.waitForSelector('[data-task-id="6"] footer button', { timeout: 5_000 })
          expect(await cloud.evaluate(() => document.body.innerText)).not.toMatch(/HUA_|https?:|\{amount\}/)
          await cloud.screenshot({ path: resolve(shotDir, `cloud-tasks-${lang}-${theme}.png`) })
        }
      }
      expect(existsSync(gridShot)).toBe(true)
      expect(existsSync(dialogShot)).toBe(true)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 45_000)
})
