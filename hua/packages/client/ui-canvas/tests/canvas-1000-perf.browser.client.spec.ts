// @vitest-environment node
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'
import { browserFixture } from './browser-fixture.client.ts'

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForFunction(fn: () => unknown, arg?: unknown, options?: { timeout?: number }): Promise<unknown>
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
      } catch (_error) {
        // Try next candidate resolver when playwright is not installed at this anchor.
      }
    }
  }
  return null
}

const VIRTUAL_ENTRY_ID = '/@hua-canvas-1000-perf.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-canvas-1000-perf.tsx'

function perfFixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newEdgeId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

const dict = {
  preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图',
  loading: '正在打开画布…', empty: '添加文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  flowGroupTitle: '流程组', nodeGroupTitle: '节点组',
  runGroup: '运行组', collapseGroup: '收起', expandGroup: '展开',
  videoNodeTitle: '生视频', imageNodeTitle: '生图',
}

function build1000NodeM2Update() {
  const doc = new Y.Doc()
  const nodesMap = doc.getMap('nodes')
  const framesMap = doc.getMap('nodeFrames')
  const edgesMap = doc.getMap('edges')

  // 40 groups (20 flow_group + 20 node_group), each containing 24 child nodes (960 children + 40 groups = 1000 nodes).
  // Child mix per group: 6 video_generation, 6 image_generation, 12 text, with edges connecting text -> image -> video chains.
  const GROUP_COUNT = 40
  const COLS = 8
  const GROUP_W = 1480
  const GROUP_H = 1120
  const GAP_X = 120
  const GAP_Y = 120

  let totalNodes = 0
  let totalEdges = 0
  let videoCount = 0
  let groupCount = 0
  let firstVideoNodeId = null

  for (let g = 0; g < GROUP_COUNT; g++) {
    const groupId = newNodeId()
    const gx = (g % COLS) * (GROUP_W + GAP_X)
    const gy = Math.floor(g / COLS) * (GROUP_H + GAP_Y)
    const isFlow = g % 2 === 0

    const groupNode = new Y.Map()
    groupNode.set('id', groupId)
    groupNode.set('createdBy', 'person')
    const groupData = new Y.Map()
    groupData.set('nodeType', isFlow ? 'flow_group' : 'node_group')
    groupData.set('title', (isFlow ? '流程组 ' : '节点组 ') + (g + 1))
    groupNode.set('data', groupData)
    nodesMap.set(groupId, groupNode)

    const groupFrame = new Y.Map()
    groupFrame.set('position', { x: gx, y: gy })
    groupFrame.set('size', { width: GROUP_W, height: GROUP_H })
    framesMap.set(groupId, groupFrame)
    totalNodes += 1
    groupCount += 1

    // 6 chains of (text -> text -> image_generation -> video_generation) = 24 child nodes per group
    for (let chain = 0; chain < 6; chain++) {
      const rowY = gy + 64 + chain * 172
      const promptId = newNodeId()
      const noteId = newNodeId()
      const imageId = newNodeId()
      const videoId = newNodeId()

      const specs = [
        { id: promptId, nodeType: 'text', title: '分镜提示 ' + (g * 6 + chain + 1), x: gx + 32, y: rowY, w: 280, h: 132 },
        { id: noteId, nodeType: 'text', title: '镜头说明 ' + (g * 6 + chain + 1), x: gx + 360, y: rowY, w: 280, h: 132 },
        { id: imageId, nodeType: 'image_generation', title: '关键帧 ' + (g * 6 + chain + 1), x: gx + 690, y: rowY, w: 300, h: 150 },
        { id: videoId, nodeType: 'video_generation', title: '镜头视频 ' + (g * 6 + chain + 1), x: gx + 1040, y: rowY, w: 320, h: 150 },
      ]

      for (const spec of specs) {
        const node = new Y.Map()
        node.set('id', spec.id)
        node.set('createdBy', chain % 2 === 0 ? 'person' : 'agent')
        const data = new Y.Map()
        data.set('nodeType', spec.nodeType)
        data.set('title', spec.title)
        if (spec.nodeType === 'text') {
          data.set('text', new Y.Text('镜头描述与构图提示'))
        } else if (spec.nodeType === 'image_generation') {
          data.set('prompt', new Y.Text('cinematic keyframe'))
          data.set('model', 'image/openai/gpt-image-1')
          data.set('params', { size: '1024x1024' })
          data.set('mediaSlots', {})
          data.set('mediaView', { versions: [] })
        } else if (spec.nodeType === 'video_generation') {
          data.set('prompt', new Y.Text('smooth dolly shot'))
          data.set('model', 'video/volcengine/seedance-2-0-mini')
          data.set('params', { durationSeconds: 5, resolution: '720p' })
          data.set('mediaSlots', {})
          data.set('mediaView', { versions: [] })
          videoCount += 1
          if (!firstVideoNodeId) firstVideoNodeId = spec.id
        }
        node.set('data', data)
        nodesMap.set(spec.id, node)

        const frame = new Y.Map()
        frame.set('position', { x: spec.x, y: spec.y })
        frame.set('size', { width: spec.w, height: spec.h })
        frame.set('parentId', groupId)
        framesMap.set(spec.id, frame)
        totalNodes += 1
      }

      const chainEdges = [
        { id: newEdgeId(), source: promptId, target: imageId, kind: 'reference' },
        { id: newEdgeId(), source: noteId, target: videoId, kind: 'reference' },
        { id: newEdgeId(), source: imageId, target: videoId, kind: 'continuation' },
      ]
      for (const edgeSpec of chainEdges) {
        const edge = new Y.Map()
        edge.set('id', edgeSpec.id)
        edge.set('source', edgeSpec.source)
        edge.set('target', edgeSpec.target)
        edge.set('kind', edgeSpec.kind)
        edgesMap.set(edgeSpec.id, edge)
        totalEdges += 1
      }
    }
  }

  return {
    update: Y.encodeStateAsUpdate(doc),
    firstVideoNodeId,
    stats: { totalNodes, totalEdges, videoCount, groupCount },
  }
}

const fixture = build1000NodeM2Update()
let currentRoot = null

window.__bench = { stats: fixture.stats, ready: false, openMs: 0 }

window.startCanvasPerfTrial = (mode) => {
  const host = document.getElementById('root')
  if (currentRoot) {
    currentRoot.unmount()
    currentRoot = null
  }
  window.__bench = { stats: fixture.stats, ready: false, openMs: 0, mode }
  const startedAt = performance.now()
  const canvasId = newCanvasId()
  const actions = {
    changed: () => {},
    snapshot: async () => ({ ok: true, value: { seq: 1, update: fixture.update } }),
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
    runNode: async () => ({ id: 'run-unused', createdAt: 1000 }),
    cancelRun: async () => {},
    nodeRunStates: async () => [],
    followRuns: async function* (_cid, signal) {
      await new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }) })
    },
  }

  currentRoot = createRoot(host)
  currentRoot.render(
    React.createElement(
      'div',
      { style: { width: '100vw', height: '100vh', position: 'relative' } },
      React.createElement(Surface, {
        canvasId,
        ...(mode === 'working' ? { focus: { canvasId, nodeId: fixture.firstVideoNodeId } } : {}),
        actions,
        images,
        generation,
        t: (key) => dict[key] ?? key,
      }),
    ),
  )

  const checkReady = () => {
    const hasOverview = Boolean(document.querySelector('canvas[data-nodes="1000"]'))
    const hasNodes = Boolean(document.querySelector('.react-flow__node'))
    const rendered = mode === 'working' ? hasNodes : (hasOverview || hasNodes)
    if (!rendered) {
      requestAnimationFrame(checkReady)
      return
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.__bench.openMs = performance.now() - startedAt
        window.__bench.domNodes = document.querySelectorAll('.react-flow__node').length
        window.__bench.domEdges = document.querySelectorAll('.react-flow__edge').length
        window.__bench.ready = true
      })
    })
  }
  requestAnimationFrame(checkReady)
}

window.measureGestureFps = async (gestureMode) => {
  const pane = document.querySelector('.react-flow__pane') || document.querySelector('[data-canvas-surface="true"]')
  if (!pane) throw new Error('Canvas pane not mounted')
  const rect = pane.getBoundingClientRect()
  const cx = Math.round(rect.left + rect.width / 2)
  const cy = Math.round(rect.top + rect.height / 2)

  const durations = []
  const start = await new Promise(resolve => requestAnimationFrame(resolve))
  let previous = start
  let step = 0

  if (gestureMode === 'pan') {
    pane.dispatchEvent(new MouseEvent('mousedown', { view: window, bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: cx, clientY: cy }))
  }

  await new Promise(resolve => {
    const frame = (now) => {
      durations.push(now - previous)
      previous = now
      const elapsed = (now - start) / 1000
      if (elapsed >= 2.0) {
        if (gestureMode === 'pan') {
          window.dispatchEvent(new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true, button: 0, buttons: 0, clientX: cx, clientY: cy }))
        }
        resolve()
        return
      }
      step += 1
      const offset = Math.round(Math.sin(elapsed * Math.PI * 2) * 160)
      if (gestureMode === 'pan') {
        window.dispatchEvent(new MouseEvent('mousemove', { view: window, bubbles: true, cancelable: true, buttons: 1, clientX: cx + offset, clientY: cy + Math.round(offset / 3) }))
      } else {
        // Alternate gentle zoom-in / zoom-out steps to stay within the active LOD band (working or overview).
        const deltaY = step % 20 < 10 ? -8 : 8
        pane.dispatchEvent(new WheelEvent('wheel', { view: window, bubbles: true, cancelable: true, clientX: cx, clientY: cy, deltaY, ctrlKey: true }))
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })

  const totalMs = durations.reduce((sum, dt) => sum + dt, 0)
  const sorted = [...durations].sort((a, b) => a - b)
  return {
    mode: gestureMode,
    frames: durations.length,
    fps: totalMs > 0 ? (1000 * durations.length) / totalMs : 0,
    frameP95Ms: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0,
  }
}
`
  return {
    name: 'hua-canvas-1000-perf-fixture',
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
<head><meta charset="utf-8" /><style>body { margin: 0; overflow: hidden; }</style></head>
<body><div id="root"></div><script type="module" src="${VIRTUAL_ENTRY_ID}"></script></body>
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

interface PerfWindow extends Window {
  startCanvasPerfTrial?: (mode: string) => void
  measureGestureFps?: (mode: string) => Promise<{ mode: string; frames: number; fps: number; frameP95Ms: number }>
  __bench?: {
    ready?: boolean
    openMs: number
    domNodes?: number
    domEdges?: number
    stats: { totalNodes: number; totalEdges: number; videoCount: number; groupCount: number }
  }
}

function percentile(values: readonly number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0
}

const chromium = loadChromium()

describe.skipIf(!chromium)('1000-node M2 canvas performance regression (video_generation + groups + edges)', () => {
  it('opens in < 1s and maintains >= 50fps during pan and zoom', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [browserFixture('canvas-1000-perf'), tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }), perfFixturePlugin(repoRoot)],
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const baseUrl = `http://127.0.0.1:${port}`
    const browser = await chromium!.launch({ headless: true })

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => typeof (window as PerfWindow).startCanvasPerfTrial === 'function', undefined, { timeout: 20_000 })

      const openSamples: number[] = []
      for (let trial = 0; trial < 5; trial++) {
        await page.evaluate(() => {
          (window as PerfWindow).startCanvasPerfTrial?.('working')
        })
        await page.waitForFunction(() => Boolean((window as PerfWindow).__bench?.ready), undefined, { timeout: 20_000 })
        const sample = await page.evaluate(() => (window as PerfWindow).__bench!)
        expect(sample.stats.totalNodes).toBe(1000)
        expect(sample.stats.videoCount).toBe(240)
        expect(sample.stats.groupCount).toBe(40)
        expect(sample.stats.totalEdges).toBe(720)
        if (trial > 0) openSamples.push(sample.openMs)
      }

      const workingDomNodes = await page.evaluate(() => (window as PerfWindow).__bench?.domNodes ?? 0)
      const workingPan = await page.evaluate(async () => (
        await (window as PerfWindow).measureGestureFps!('pan')
      ))
      const workingZoom = await page.evaluate(async () => (
        await (window as PerfWindow).measureGestureFps!('zoom')
      ))

      // Let any trailing wheel zoom transition settle before remounting for overview mode.
      await page.evaluate(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })

      // Also verify overview mode (dense low-zoom) open + pan + zoom
      await page.evaluate(() => {
        (window as PerfWindow).startCanvasPerfTrial?.('overview')
      })
      await page.waitForFunction(() => Boolean((window as PerfWindow).__bench?.ready), undefined, { timeout: 20_000 })
      const overviewOpen = await page.evaluate(() => (window as PerfWindow).__bench!.openMs)
      const overviewPan = await page.evaluate(async () => (
        await (window as PerfWindow).measureGestureFps!('pan')
      ))
      const overviewZoom = await page.evaluate(async () => (
        await (window as PerfWindow).measureGestureFps!('zoom')
      ))

      const openMedianMs = percentile(openSamples, 0.5)
      const openP95Ms = percentile(openSamples, 0.95)
      console.info(JSON.stringify({
        benchmark: 'canvas-1000-m2',
        nodes: 1000,
        videoNodes: 240,
        groups: 40,
        edges: 720,
        working: {
          openMedianMs: Math.round(openMedianMs),
          openP95Ms: Math.round(openP95Ms),
          domNodes: workingDomNodes,
          panFps: Number(workingPan.fps.toFixed(1)),
          zoomFps: Number(workingZoom.fps.toFixed(1)),
        },
        overview: { openMs: Math.round(overviewOpen), panFps: Number(overviewPan.fps.toFixed(1)), zoomFps: Number(overviewZoom.fps.toFixed(1)) },
      }))

      expect(errors).toEqual([])
      expect(openMedianMs).toBeLessThan(1000)
      expect(overviewOpen).toBeLessThan(1000)
      expect(workingPan.fps).toBeGreaterThanOrEqual(50)
      expect(workingZoom.fps).toBeGreaterThanOrEqual(50)
      expect(overviewPan.fps).toBeGreaterThanOrEqual(50)
      expect(overviewZoom.fps).toBeGreaterThanOrEqual(50)
    } finally {
      await browser.close()
      await server.close()
    }
  }, 90_000)
})
