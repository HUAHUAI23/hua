// @vitest-environment node
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CANVAS_MIGRATIONS, CanvasServiceController, CanvasYjsProviderService, Config } from '@hua/canvas-yjs'
import { openTestDatabase } from '@hua/db'

interface BrowserMouse {
  move(x: number, y: number, options?: { steps?: number }): Promise<void>
  down(): Promise<void>
  up(): Promise<void>
}

interface BrowserPage {
  mouse: BrowserMouse
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  click(selector: string): Promise<void>
  screenshot(options?: { path?: string; fullPage?: boolean }): Promise<Buffer>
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

const VIRTUAL_ENTRY_ID = '/@hua-connection-slots-fixture.ts'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-connection-slots-fixture.ts'

function fixturePlugin(repoRoot: string, snapshot?: Uint8Array): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

const h = React.createElement

const dict = {
  newNode: '新建节点', preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图',
  loading: '正在打开画布…', empty: '添加文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小', close: '关闭',
  agentBadge: 'Agent', planBadge: '计划',
  noModelSelected: '未选择模型', videoEmpty: '暂无视频输出',
  videoPromptEmpty: '暂无提示词', videoFailed: '视频生成失败',
  videoPosterUnavailable: '封面预览不可用',
  nodeContextMenu: '节点操作', selectionActions: '选中节点操作',
  selectedCount: '个已选节点',
  slotInputImages: '输入图', slotFirstFrame: '首帧', slotLastFrame: '尾帧',
  slotReferenceImages: '参考图', slotReferenceVideos: '参考视频', slotReferenceAudios: '参考音频',
  slotReference: '引用', slotVideoOutput: '视频输出', slotImageOutput: '图片输出',
  slotMediaOutput: '媒体输出', slotReferenceOutput: '引用输出', slotContinuationOutput: '接续输出',
  slotUnsupportedBadge: '不兼容',
  edgeMedia: '媒体', edgeContinuation: '接续', edgeReference: '引用',
  disconnectEdge: '断开连线',
  connectionSelfLoop: '不能将节点连接到自身。',
  connectionGroupUnsupported: '分组容器不支持直接连线。',
  connectionSourceNotReady: '请先上传媒体文件后再连线。',
  connectionTypeMismatch: '来源类型与目标槽位不匹配。',
  connectionSlotUnsupported: '当前模型不支持该输入槽位。',
  connectionSlotLimit: '槽位数量已达上限',
  connectionContinuationLimit: '目标视频节点已存在接续输入。',
  connectionDuplicate: '该引用连线已存在。',
}

const doc = new Y.Doc()

function addUploadNode(id, title, x, y) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'local_upload')
  data.set('title', title)
  data.set('media', {
    mediaObjectId: newMediaObjectId(),
    kind: 'image',
    mimeType: 'image/png',
    name: title,
  })
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
  frame.set('size', { width: 220, height: 112 })
}

function addTextNode(id, title, text, x, y) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', title)
  data.set('text', new Y.Text(text))
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
  frame.set('size', { width: 220, height: 112 })
}

function addVideoNode(id, title, prompt, x, y) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'video_generation')
  data.set('title', title)
  data.set('model', 'video/seedance-2-5')
  data.set('prompt', new Y.Text(prompt))
  data.set('params', { duration: 5 })
  data.set('mediaSlots', {})
  data.set('mediaView', { versions: [] })
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
  frame.set('size', { width: 280, height: 248 })
}

const uploadId = newNodeId()
const textId = newNodeId()
const shot1Id = newNodeId()
const shot2Id = newNodeId()

const snapshot = ${JSON.stringify(snapshot && Array.from(snapshot))}
if (snapshot) Y.applyUpdate(doc, new Uint8Array(snapshot))
else {
  addUploadNode(uploadId, '港口剧照.png', 28, 56)
  addTextNode(textId, '导演镜头批注', '慢推镜头，强调晨雾层次与冷暖对比。', 28, 256)
  addVideoNode(shot1Id, '镜头 1 · 港口清晨', '晨雾笼罩港口，海鸥掠过灯塔，缓缓推近渔船。', 410, 68)
  addVideoNode(shot2Id, '镜头 2 · 接续推进', '承接上一镜头尾帧，镜头穿入船舱并聚焦航海日志。', 900, 68)
}

let seq = 1
const subscribers = new Set()
const connectCalls = []
const disconnectCalls = []

function encodeBase64(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function broadcastDelta(delta) {
  seq += 1
  const frame = { seq, update: encodeBase64(delta), origin: { author: 'person', clientId: 'local' } }
  for (const push of subscribers) push(frame)
}

function connectInDoc(edgeInit) {
  const before = Y.encodeStateVector(doc)
  const edgeId = newEdgeId()
  doc.transact(() => {
    const edgeMap = new Y.Map()
    edgeMap.set('id', edgeId)
    edgeMap.set('kind', edgeInit.kind)
    edgeMap.set('source', edgeInit.source)
    edgeMap.set('target', edgeInit.target)
    if (edgeInit.kind === 'media') {
      const targetNode = doc.getMap('nodes').get(edgeInit.target)
      const data = targetNode.get('data')
      const prevSlots = { ...(data.get('mediaSlots') ?? {}) }
      const existing = [...(prevSlots[edgeInit.targetSlot] ?? [])]
      const slotItemId = newSlotItemId()
      existing.push({
        id: slotItemId,
        order: existing.length,
        required: true,
        source: { type: 'node_output', nodeId: edgeInit.source },
      })
      prevSlots[edgeInit.targetSlot] = existing
      data.set('mediaSlots', prevSlots)
      edgeMap.set('targetSlot', edgeInit.targetSlot)
      edgeMap.set('targetSlotItemId', slotItemId)
    }
    doc.getMap('edges').set(edgeId, edgeMap)
  })
  broadcastDelta(Y.encodeStateAsUpdate(doc, before))
  return edgeId
}

function disconnectInDoc(edgeId) {
  const before = Y.encodeStateVector(doc)
  doc.transact(() => {
    const edgeMap = doc.getMap('edges').get(edgeId)
    if (!edgeMap) return
    const edge = edgeMap.toJSON()
    doc.getMap('edges').delete(edgeId)
    if (edge.kind === 'media') {
      const targetNode = doc.getMap('nodes').get(edge.target)
      if (targetNode) {
        const data = targetNode.get('data')
        const prevSlots = { ...(data.get('mediaSlots') ?? {}) }
        const filtered = (prevSlots[edge.targetSlot] ?? []).filter(item => item.id !== edge.targetSlotItemId)
        if (filtered.length) prevSlots[edge.targetSlot] = filtered
        else delete prevSlots[edge.targetSlot]
        data.set('mediaSlots', prevSlots)
      }
    }
  })
  broadcastDelta(Y.encodeStateAsUpdate(doc, before))
}

const models = [
  {
    key: 'video/seedance-2-5',
    kind: 'video',
    displayName: 'Seedance 2.5',
    ui: { defaults: {}, fields: [] },
    capabilities: {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrame: true,
      supportsReferenceImages: true,
      maxReferenceImages: 2,
      maxInputImages: 3,
      supportsLastFrameOutput: true,
    },
    hasConnection: true,
  },
  {
    key: 'video/frames-only',
    kind: 'video',
    displayName: 'Frames Only',
    ui: { defaults: {}, fields: [] },
    capabilities: {
      outputKind: 'video',
      supportsFirstFrame: true,
      supportsLastFrame: true,
      supportsReferenceImages: false,
      maxInputImages: 2,
      supportsLastFrameOutput: true,
    },
    hasConnection: true,
  },
]

function switchNodeModel(nodeId, modelKey) {
  const before = Y.encodeStateVector(doc)
  doc.transact(() => {
    const node = doc.getMap('nodes').get(nodeId)
    if (!node) return
    node.get('data').set('model', modelKey)
  })
  broadcastDelta(Y.encodeStateAsUpdate(doc, before))
}

function addMultiImageNode(x, y) {
  const before = Y.encodeStateVector(doc)
  const id = newNodeId()
  const taskId = newGenTaskId()
  doc.transact(() => {
    const node = new Y.Map()
    doc.getMap('nodes').set(id, node)
    node.set('id', id)
    node.set('createdBy', 'person')
    const data = new Y.Map()
    node.set('data', data)
    data.set('nodeType', 'image_generation')
    data.set('title', '多图节点')
    data.set('prompt', new Y.Text('两张分镜草图'))
    data.set('params', {})
    data.set('mediaSlots', {})
    data.set('mediaView', {
      versions: [{ taskId, mediaIds: [newMediaObjectId(), newMediaObjectId()] }],
    })
    const frame = new Y.Map()
    doc.getMap('nodeFrames').set(id, frame)
    frame.set('position', { x, y })
    frame.set('size', { width: 220, height: 140 })
  })
  broadcastDelta(Y.encodeStateAsUpdate(doc, before))
  return { id, taskId }
}

function selectNodeOutput(nodeId, selected) {
  const before = Y.encodeStateVector(doc)
  doc.transact(() => {
    const node = doc.getMap('nodes').get(nodeId)
    if (!node) return
    const data = node.get('data')
    const prev = data.get('mediaView') ?? { versions: [] }
    data.set('mediaView', selected ? { ...prev, selected } : { versions: prev.versions })
  })
  broadcastDelta(Y.encodeStateAsUpdate(doc, before))
}

function getNodeMediaSlots(nodeId) {
  const node = doc.getMap('nodes').get(nodeId)
  return node ? (node.get('data').get('mediaSlots') ?? {}) : {}
}

const actions = {
  changed: () => {},
  snapshot: async () => ({ ok: true, value: { seq, update: Y.encodeStateAsUpdate(doc) } }),
  follow: () => {
    const queue = []
    let wake = null
    let closed = false
    const push = frame => {
      if (closed) return
      if (wake) {
        const resolveWake = wake
        wake = null
        resolveWake({ value: frame, done: false })
      } else {
        queue.push(frame)
      }
    }
    subscribers.add(push)
    return {
      send: () => {},
      dispose: () => {
        closed = true
        subscribers.delete(push)
        if (wake) {
          const resolveWake = wake
          wake = null
          resolveWake({ value: undefined, done: true })
        }
      },
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            if (queue.length) return Promise.resolve({ value: queue.shift(), done: false })
            if (closed) return Promise.resolve({ value: undefined, done: true })
            return new Promise(resolve => { wake = resolve })
          },
        }
      },
    }
  },
  edit: async () => ({ ok: true, value: seq }),
  onReset: () => () => {},
}

const images = {
  models: async () => [],
  run: async () => { throw new Error('unused') },
  read: async () => { throw new Error('unused') },
}

window.__huaConnectionFixture = {
  ids: { uploadId, textId, shot1Id, shot2Id },
  connectCalls,
  disconnectCalls,
  switchNodeModel,
  addMultiImageNode,
  selectNodeOutput,
  getNodeMediaSlots,
}

const canvasId = newCanvasId()
createRoot(document.getElementById('root')).render(
  h(Surface, {
    canvasId,
    actions,
    images,
    models,
    onConnectEdge: async edge => {
      connectCalls.push(edge)
      connectInDoc(edge)
    },
    onDisconnectEdge: async edgeId => {
      disconnectCalls.push(edgeId)
      disconnectInDoc(edgeId)
    },
    t: key => dict[key] ?? key,
  }),
)
`

  return {
    name: 'hua-connection-slots-fixture',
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
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      :root {
        --dsw-alias-bg-base: #ffffff;
        --dsw-alias-bg-layer-2: #f1f5f9;
        --dsw-alias-bg-overlay: #ffffff;
        --dsw-alias-border-l3: #cbd5e1;
        --dsw-alias-border-selected: #2563eb;
        --dsw-alias-brand-primary: #2563eb;
        --dsw-alias-brand-text: #1d4ed8;
        --dsw-alias-label-primary: #0f172a;
        --dsw-alias-label-secondary: #475569;
        --dsw-alias-label-caption: #64748b;
        --dsw-alias-label-primary-inverted: #ffffff;
        --dsw-alias-state-error-primary: #dc2626;
        --dsw-alias-state-warn-primary: #d97706;
        --dsw-alias-interactive-bg-hover: #f8fafc;
      }
      html, body, #root { margin: 0; width: 100%; height: 100%; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; }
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

async function dragHandleToHandle(
  page: BrowserPage,
  sourceSelector: string,
  targetSelector: string,
): Promise<void> {
  const coords = await page.evaluate(
    ({ srcSel, dstSel }) => {
      const src = document.querySelector(srcSel)
      const dst = document.querySelector(dstSel)
      if (!src || !dst) return null
      const s = src.getBoundingClientRect()
      const d = dst.getBoundingClientRect()
      return {
        sx: s.left + s.width / 2,
        sy: s.top + s.height / 2,
        dx: d.left + d.width / 2,
        dy: d.top + d.height / 2,
      }
    },
    { srcSel: sourceSelector, dstSel: targetSelector },
  )
  if (!coords) throw new Error(`Missing handles: ${sourceSelector} -> ${targetSelector}`)
  await page.mouse.move(coords.sx, coords.sy)
  await page.mouse.down()
  await page.mouse.move(coords.dx, coords.dy, { steps: 12 })
  await page.mouse.up()
}

describe('UI-CANVAS-3d browser interaction & screenshot verification', () => {
  async function withCanvas(check: (page: BrowserPage) => Promise<void>, snapshot?: Uint8Array) {
    const chromium = loadChromium()
    if (!chromium) return

    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }), fixturePlugin(repoRoot, snapshot)],
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
    })

    let browser: BrowserInstance | undefined
    try {
      await server.listen()
      const address = server.httpServer?.address()
      const port = typeof address === 'object' && address ? address.port : 0
      const url = `http://127.0.0.1:${port}/`

      browser = await chromium.launch({ headless: true })
      const page = await browser.newPage({ viewport: { width: 1280, height: 640 } })
      await page.goto(url, { waitUntil: 'networkidle' })
      await check(page)
    } finally {
      await browser?.close()
      await server.close()
    }
  }

  it('keeps both ports reachable between auto-placed Agent images', async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    database.registerMigrations('canvas', CANVAS_MIGRATIONS)
    const provider = new CanvasYjsProviderService(database, Config({}))
    const context = new Context()
    onTestFinished(async () => { await context.fiber.dispose(); provider.dispose() })
    const service = new CanvasServiceController(context, provider)
    const { id } = service.create({ title: 'Batch' })
    const node = { nodeType: 'image_generation', title: 'Image' } as const
    const { created } = service.apply(id, [
      { op: 'add_node', node, tempId: 'left' },
      { op: 'add_node', node, tempId: 'right' },
    ], { author: 'agent', sessionId: 'session', callId: 'batch' })
    expect(service.read(id).nodes.find(item => item.id === created.right)?.frame).toEqual({ position: { x: 630, y: 0 } })
    const left = `[data-node-id="${created.left}"]`
    const right = `[data-node-id="${created.right}"]`
    await withCanvas(async page => {
      const source = left + ' [data-handle-id="output"]'
      const target = right + ' [data-handle-id="inputImages"]'
      await page.waitForSelector(target, { timeout: 10_000 })
      const gap = await page.evaluate(({ left, right }) => {
        const first = document.querySelector(left)!.getBoundingClientRect()
        const second = document.querySelector(right)!.getBoundingClientRect()
        return (second.left - first.right) * 390 / first.width
      }, { left, right })
      expect(gap).toBeGreaterThan(2 * (18 + 72 / 2))
      await dragHandleToHandle(page, source, target)
      await page.waitForSelector('g[data-edge-id][data-edge-slot="inputImages"]', { timeout: 5_000 })
    }, provider.snapshot(id).update)
  }, 30_000)

  it('creates media/continuation/reference edges via drag, blocks slot overflow with hint, disconnects edges, and saves screenshot', async () => {
    await withCanvas(async page => {
      await page.waitForSelector('[data-node-type="video_generation"]', { timeout: 15_000 })

      const ids = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { ids: { uploadId: string; textId: string; shot1Id: string; shot2Id: string } }
      }).__huaConnectionFixture.ids)

      // 1. Create media edge: upload[output] -> shot1[firstFrame]
      await dragHandleToHandle(
        page,
        `[data-node-id="${ids.uploadId}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot1Id}"] [data-handle-id="firstFrame"]`,
      )
      await page.waitForSelector('g[data-edge-id][data-edge-kind="media"]', { timeout: 5_000 })

      // 2. Create reference edge: text[output] -> shot1[reference]
      await dragHandleToHandle(
        page,
        `[data-node-id="${ids.textId}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot1Id}"] [data-handle-id="reference"]`,
      )
      await page.waitForSelector('g[data-edge-id][data-edge-kind="reference"]', { timeout: 5_000 })

      // 3. Create continuation edge: shot1[continuation] -> shot2[firstFrame]
      await dragHandleToHandle(
        page,
        `[data-node-id="${ids.shot1Id}"] [data-handle-id="continuation"]`,
        `[data-node-id="${ids.shot2Id}"] [data-handle-id="firstFrame"]`,
      )
      await page.waitForSelector('g[data-edge-id][data-edge-kind="continuation"]', { timeout: 5_000 })

      // Verify shot2's firstFrame handle reflects continuation occupancy (1/1)
      const shot2FirstFrameLabel = await page.evaluate((shot2Id: string) => {
        const handle = document.querySelector(`[data-node-id="${shot2Id}"] [data-handle-id="firstFrame"]`)
        return handle?.getAttribute('aria-label') ?? handle?.textContent ?? ''
      }, ids.shot2Id)
      expect(shot2FirstFrameLabel).toContain('(1/1)')

      // Save screenshot showing all three distinct edge kinds + capability-filtered handles
      const screenshotPath = resolve(
        process.cwd(),
        'hua/packages/client/ui-canvas/tests/__screenshots__/connection-slots-edges.png',
      )
      await page.screenshot({ path: screenshotPath })

      const connectCountAfterThree = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { connectCalls: unknown[] }
      }).__huaConnectionFixture.connectCalls.length)
      expect(connectCountAfterThree).toBe(3)

      // 4. Attempt to overflow shot1[firstFrame] (already 1/1) -> must show slot_limit_exceeded hint & NOT call connectEdge
      await dragHandleToHandle(
        page,
        `[data-node-id="${ids.uploadId}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot1Id}"] [data-handle-id="firstFrame"]`,
      )
      await page.waitForSelector('[data-canvas-connection-hint="true"][data-rejection-reason="slot_limit_exceeded"]', { timeout: 5_000 })

      const connectCountAfterOverflow = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { connectCalls: unknown[] }
      }).__huaConnectionFixture.connectCalls.length)
      expect(connectCountAfterOverflow).toBe(3)

      // 5. Hover continuation edge and click its disconnect button -> removes edge via disconnectEdge
      const contMidpoint = await page.evaluate(() => {
        const badge = document.querySelector('[data-edge-label-id][data-edge-kind="continuation"]')
        if (!badge) return null
        const rect = badge.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      })
      expect(contMidpoint).not.toBeNull()
      await page.mouse.move(contMidpoint!.x, contMidpoint!.y)
      await page.waitForSelector('[data-action="disconnect-edge"]', { timeout: 5_000 })
      await page.click('[data-action="disconnect-edge"]')

      await page.evaluate(() => new Promise<void>(resolveCheck => {
        const start = Date.now()
        const poll = () => {
          if (!document.querySelector('g[data-edge-id][data-edge-kind="continuation"]') || Date.now() - start > 3_000) {
            resolveCheck()
            return
          }
          setTimeout(poll, 40)
        }
        poll()
      }))

      const disconnectCount = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { disconnectCalls: string[] }
      }).__huaConnectionFixture.disconnectCalls.length)
      expect(disconnectCount).toBe(1)

      // 6. Multi-image unselected source -> shot2[firstFrame] must be blocked before Remote; selecting 1 image allows it
      const multi = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { addMultiImageNode(x: number, y: number): { id: string; taskId: string } }
      }).__huaConnectionFixture.addMultiImageNode(410, 380))
      await page.waitForSelector(`[data-node-id="${multi.id}"] [data-handle-id="output"]`, { timeout: 5_000 })

      await dragHandleToHandle(
        page,
        `[data-node-id="${multi.id}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot2Id}"] [data-handle-id="firstFrame"]`,
      )
      await page.waitForSelector('[data-canvas-connection-hint="true"][data-rejection-reason="slot_limit_exceeded"]', { timeout: 5_000 })
      const connectCountAfterMultiBlocked = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { connectCalls: unknown[] }
      }).__huaConnectionFixture.connectCalls.length)
      expect(connectCountAfterMultiBlocked).toBe(3)

      await page.evaluate(({ nodeId, taskId }: { nodeId: string; taskId: string }) => {
        (window as unknown as {
          __huaConnectionFixture: { selectNodeOutput(id: string, sel: { taskId: string; index: number }): void }
        }).__huaConnectionFixture.selectNodeOutput(nodeId, { taskId, index: 0 })
      }, { nodeId: multi.id, taskId: multi.taskId })

      await dragHandleToHandle(
        page,
        `[data-node-id="${multi.id}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot2Id}"] [data-handle-id="firstFrame"]`,
      )
      await page.evaluate((expected: number) => new Promise<void>(resolveCheck => {
        const start = Date.now()
        const poll = () => {
          const count = (window as unknown as {
            __huaConnectionFixture: { connectCalls: unknown[] }
          }).__huaConnectionFixture.connectCalls.length
          if (count >= expected || Date.now() - start > 3_000) {
            resolveCheck()
            return
          }
          setTimeout(poll, 40)
        }
        poll()
      }), 4)
      const connectCountAfterSelected = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { connectCalls: unknown[] }
      }).__huaConnectionFixture.connectCalls.length)
      expect(connectCountAfterSelected).toBe(4)

      // 6b. Deselecting and re-selecting upstream multi-image output refreshes shot2[firstFrame] count without edge edits
      const readShot2FirstFrameLabel = () => page.evaluate((shot2Id: string) => {
        const handle = document.querySelector(`[data-node-id="${shot2Id}"] [data-handle-id="firstFrame"]`)
        return handle?.getAttribute('aria-label') ?? handle?.textContent ?? ''
      }, ids.shot2Id)
      const waitForShot2FirstFrameText = (expectedSubstring: string) => page.evaluate(
        ({ shot2Id, needle }: { shot2Id: string; needle: string }) => new Promise<void>(resolveCheck => {
          const start = Date.now()
          const poll = () => {
            const handle = document.querySelector(`[data-node-id="${shot2Id}"] [data-handle-id="firstFrame"]`)
            const label = handle?.getAttribute('aria-label') ?? handle?.textContent ?? ''
            if (label.includes(needle) || Date.now() - start > 3_000) {
              resolveCheck()
              return
            }
            setTimeout(poll, 40)
          }
          poll()
        }),
        { shot2Id: ids.shot2Id, needle: expectedSubstring },
      )

      await waitForShot2FirstFrameText('(1/1)')
      expect(await readShot2FirstFrameLabel()).toContain('(1/1)')

      await page.evaluate((nodeId: string) => {
        (window as unknown as {
          __huaConnectionFixture: { selectNodeOutput(id: string, sel: null): void }
        }).__huaConnectionFixture.selectNodeOutput(nodeId, null)
      }, multi.id)
      await waitForShot2FirstFrameText('(2/1)')
      expect(await readShot2FirstFrameLabel()).toContain('(2/1)')

      await page.evaluate(({ nodeId, taskId }: { nodeId: string; taskId: string }) => {
        (window as unknown as {
          __huaConnectionFixture: { selectNodeOutput(id: string, sel: { taskId: string; index: number }): void }
        }).__huaConnectionFixture.selectNodeOutput(nodeId, { taskId, index: 1 })
      }, { nodeId: multi.id, taskId: multi.taskId })
      await waitForShot2FirstFrameText('(1/1)')
      expect(await readShot2FirstFrameLabel()).toContain('(1/1)')

      // 7. Connect upload -> shot1[referenceImages], then switch shot1 model to frames-only:
      // edge must stay visible and disconnectable, new connection to referenceImages must be blocked,
      // and clicking disconnect must clear mediaSlots.referenceImages and remove the unsupported handle.
      await dragHandleToHandle(
        page,
        `[data-node-id="${ids.uploadId}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot1Id}"] [data-handle-id="referenceImages"]`,
      )
      await page.waitForSelector('g[data-edge-id][data-edge-kind="media"][data-edge-slot="referenceImages"]', { timeout: 5_000 })

      await page.evaluate((shot1Id: string) => {
        (window as unknown as {
          __huaConnectionFixture: { switchNodeModel(id: string, key: string): void }
        }).__huaConnectionFixture.switchNodeModel(shot1Id, 'video/frames-only')
      }, ids.shot1Id)

      await page.waitForSelector('g[data-edge-id][data-edge-kind="media"][data-edge-slot="referenceImages"][data-incompatible="true"]', { timeout: 5_000 })
      const unsupportedHandlePresent = await page.evaluate((shot1Id: string) => {
        const handle = document.querySelector(`[data-node-id="${shot1Id}"] [data-handle-id="referenceImages"]`)
        return handle?.getAttribute('data-unsupported') === 'true'
      }, ids.shot1Id)
      expect(unsupportedHandlePresent).toBe(true)

      // Attempt to add another edge into the unsupported referenceImages handle -> must NOT call connectEdge
      const connectBeforeUnsupportedDrag = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { connectCalls: unknown[] }
      }).__huaConnectionFixture.connectCalls.length)
      await dragHandleToHandle(
        page,
        `[data-node-id="${ids.uploadId}"] [data-handle-id="output"]`,
        `[data-node-id="${ids.shot1Id}"] [data-handle-id="referenceImages"]`,
      )
      const connectAfterUnsupportedDrag = await page.evaluate(() => (window as unknown as {
        __huaConnectionFixture: { connectCalls: unknown[] }
      }).__huaConnectionFixture.connectCalls.length)
      expect(connectAfterUnsupportedDrag).toBe(connectBeforeUnsupportedDrag)

      // Disconnect the incompatible edge directly from its visible label button
      await page.waitForSelector('[data-edge-label-id][data-incompatible="true"] [data-action="disconnect-edge"]', { timeout: 5_000 })
      await page.click('[data-edge-label-id][data-incompatible="true"] [data-action="disconnect-edge"]')

      await page.evaluate((shot1Id: string) => new Promise<void>(resolveCheck => {
        const start = Date.now()
        const poll = () => {
          const edgeGone = !document.querySelector('g[data-edge-id][data-edge-kind="media"][data-edge-slot="referenceImages"]')
          const handleGone = !document.querySelector(`[data-node-id="${shot1Id}"] [data-handle-id="referenceImages"]`)
          if ((edgeGone && handleGone) || Date.now() - start > 3_000) {
            resolveCheck()
            return
          }
          setTimeout(poll, 40)
        }
        poll()
      }), ids.shot1Id)

      const afterIncompatibleDisconnect = await page.evaluate((shot1Id: string) => {
        const fixture = (window as unknown as {
          __huaConnectionFixture: {
            disconnectCalls: string[]
            getNodeMediaSlots(id: string): Record<string, unknown[]>
          }
        }).__huaConnectionFixture
        return {
          disconnectCount: fixture.disconnectCalls.length,
          refSlot: fixture.getNodeMediaSlots(shot1Id).referenceImages,
          edgeExists: Boolean(document.querySelector('g[data-edge-id][data-edge-kind="media"][data-edge-slot="referenceImages"]')),
          handleExists: Boolean(document.querySelector(`[data-node-id="${shot1Id}"] [data-handle-id="referenceImages"]`)),
        }
      }, ids.shot1Id)
      expect(afterIncompatibleDisconnect.disconnectCount).toBe(2)
      expect(afterIncompatibleDisconnect.refSlot).toBeUndefined()
      expect(afterIncompatibleDisconnect.edgeExists).toBe(false)
      expect(afterIncompatibleDisconnect.handleExists).toBe(false)
    })
  }, 45_000)
})
