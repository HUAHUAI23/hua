// @vitest-environment node
import { existsSync } from 'node:fs'
import { loadChromium } from '../../ui-kit/tests/chromium.client.ts'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it, onTestFinished } from 'vitest'
import { browserFixture } from './browser-fixture.client.ts'

interface BrowserMouse {
  move(x: number, y: number, options?: { steps?: number }): Promise<void>
  down(options?: { button: 'middle' }): Promise<void>
  up(options?: { button: 'middle' }): Promise<void>
}

interface GroupEditBridge {
  edits: { op: string; groupBounds?: { x: number; y: number; width: number; height: number }[] }[]
}

interface BrowserPage {
  mouse: BrowserMouse
  keyboard: { press(key: string): Promise<void> }
  waitForFunction(fn: (op: string) => boolean, op: string): Promise<unknown>
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  click(selector: string, options?: { button?: 'left' | 'right'; modifiers?: ('Shift' | 'Control' | 'Meta')[] }): Promise<void>
  screenshot(options?: { path?: string; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

const VIRTUAL_ENTRY_ID = '/@hua-group-nodes-fixture.ts'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-group-nodes-fixture.ts'

function fixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

const h = React.createElement

const dict = {
  preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图', newNode: '新建节点', synced: '已同步',
  nodeActions: '节点操作', fitContents: '适应内容', runMode: '运行方式', flowMode: '按连线运行', manualMode: '单独运行',
  flowHint: '只运行本组内的节点，按连线从起点执行到终点，先完成组内依赖的步骤。',
  manualHint: '点击哪个节点就运行哪个，其他节点不会自动跟着运行。请先准备好参考图。',
  loading: '正在打开画布…', empty: '添加文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  noModelSelected: '未选择模型', videoEmpty: '暂无视频输出',
  videoPromptEmpty: '暂无提示词', videoFailed: '视频生成失败',
  videoPosterUnavailable: '封面预览不可用',
  nodeContextMenu: '节点操作', selectionActions: '选中节点操作',
  selectedCount: '个已选节点', close: '关闭',
  submitting: '正在提交…', cancelling: '正在取消…', running: '生成中…',
  run: '运行', cancel: '取消',
  queued: '排队中', cancelled: '已取消', unknown: '等待确认',
  taskError: '生成失败，请检查模型连接后重试。',
  unknownRetryWarning: '上次运行结果未确认，可能已产生费用。再次运行存在重复收费风险，请先确认后再重试。',
  confirmUnknownRetry: '确认重试风险',
  flowGroupLabel: '流程组', nodeGroupLabel: '视觉分组',
  createFlowGroup: '成流程组', createNodeGroup: '成视觉组',
  ungroup: '解组', collapseGroup: '折叠分组', expandGroup: '展开分组',
  groupMembers: '个节点', groupRunnableMembers: '个可执行',
  runGroup: '运行整组', cancelGroupRun: '取消运行',
  groupRunning: '运行中', groupSucceeded: '已完成', groupFailed: '运行失败',
  groupNoRunnableMembers: '流程组内需至少包含一个生图或生视频节点才能运行。',
  groupRunError: '无法启动流程组运行。', groupCancelError: '无法取消流程组运行。',
}

const doc = new Y.Doc()

function addGroupNode(id, nodeType, title, x, y) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', nodeType)
  data.set('title', title)
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
}

function addVideoNode(id, title, prompt, x, y, parentId) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'video_generation')
  data.set('title', title)
  data.set('prompt', new Y.Text(prompt))
  data.set('model', 'video/volcengine/seedance-2-0-mini')
  data.set('params', { durationSeconds: 5, resolution: '720p' })
  data.set('mediaSlots', {})
  data.set('mediaView', { versions: [] })
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
  if (parentId) frame.set('parentId', parentId)
}

function addTextNode(id, title, text, x, y, parentId) {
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
  if (parentId) frame.set('parentId', parentId)
}

const canvasId = newCanvasId()
const flowGroupId = newNodeId()
const shot1 = newNodeId()
const shot2 = newNodeId()
const nodeGroupId = newNodeId()
const note1 = newNodeId()
const note2 = newNodeId()

addGroupNode(flowGroupId, 'node_group', '雨夜追逐 · 三镜头流程', 40, 20)
addVideoNode(shot1, '镜头 1 · 霓虹全景', '雨夜霓虹街道全景，镜头缓慢推进，潮湿地面倒影。', 64, 96, flowGroupId)
addVideoNode(shot2, '镜头 2 · 撑伞特写', '主角在雨中回头，镜头推近特写，发丝沾水反光。', 400, 96, flowGroupId)

addGroupNode(nodeGroupId, 'node_group', '美术与分镜参考', 780, 20)
addTextNode(note1, '光影基调', '青橙冷暖对比，赛博雨夜氛围，低饱和雾气。', 804, 96, nodeGroupId)
addTextNode(note2, '镜头节奏', '前 3 秒慢推建立空间，后 2 秒切近景人物反应。', 804, 252, nodeGroupId)

window.__groupTestIds = { flowGroupId, shot1, shot2, nodeGroupId, note1, note2 }

let seq = 0
const runQueue = []
let wakeRuns
let nextRunGroupError = null

window.__groupTestBridge = {
  edits: [],
  cancelRequests: [],
  pushRunUpdate: update => {
    runQueue.push(update)
    wakeRuns?.()
  },
  setNextRunGroupError: error => {
    nextRunGroupError = error
  },
}

const actions = {
  changed: () => {},
  snapshot: async () => ({ ok: true, value: { seq, update: Y.encodeStateAsUpdate(doc) } }),
  follow: (_cid, _seq, signal) => {
    const iterable = (async function* () {
      await new Promise(resolve => {
        signal.addEventListener('abort', resolve, { once: true })
      })
    })()
    return Object.assign(iterable, { send: () => {}, dispose: () => {} })
  },
  edit: async (_canvasId, edit) => {
    window.__groupTestBridge.edits.push(edit)
    return { ok: true, value: seq + 1 }
  },
  onReset: () => () => {},
}

const generation = {
  models: async () => [],
  updateNode: async () => seq,
  groupNodes: async () => seq,
  ungroupNode: async () => seq,
  runNode: async () => ({ id: 'single-1' }),
  runGroup: async () => {
    if (nextRunGroupError) {
      const failure = nextRunGroupError
      nextRunGroupError = null
      throw Object.assign(new Error(failure.message), failure.code ? { code: failure.code } : {})
    }
    return { id: 'flow-group-run-1', createdAt: 1000 }
  },
  cancelRun: async runId => {
    window.__groupTestBridge.cancelRequests.push(runId)
    runQueue.push(
      { nodeId: flowGroupId, runId, status: 'cancelled', createdAt: 1000, updatedAt: 1020 },
      { nodeId: shot2, runId, status: 'cancelled', createdAt: 1000, updatedAt: 1020 },
    )
    wakeRuns?.()
  },
  nodeRunStates: async () => [],
  followRuns: async function* (_cid, signal) {
    while (!signal.aborted) {
      const next = runQueue.shift()
      if (next) {
        yield next
        continue
      }
      await new Promise(resolve => {
        wakeRuns = resolve
        signal.addEventListener('abort', resolve, { once: true })
      })
    }
  },
}

const images = {
  models: async () => [],
  run: async () => { throw new Error('unused') },
  read: async () => { throw new Error('unused') },
}

const root = createRoot(document.getElementById('root'))
root.render(h(Surface, {
  canvasId,
  actions,
  images,
  generation,
  t: key => dict[key] ?? String(key),
}))
`
  return {
    name: 'hua-group-nodes-fixture',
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
    --dsw-alias-bg-base: #f8fafc;
    --dsw-alias-bg-overlay: #ffffff;
    --dsw-alias-border-l2: #cbd5e1;
    --dsw-alias-border-l3: #d8dee8;
    --dsw-alias-label-primary: #0f172a;
    --dsw-alias-label-secondary: #475569;
    --dsw-alias-label-caption: #64748b;
    --dsw-alias-label-primary-foreground: #ffffff;
    --dsw-alias-brand-primary: #2563eb;
    --dsw-alias-brand-text: #1d4ed8;
    --dsw-alias-button-primary-fill: #2563eb;
    --dsw-alias-interactive-bg-hover: #eef2f7;
    --dsw-alias-state-success-primary: #16a34a;
    --dsw-alias-state-error-primary: #dc2626;
  }
  html, body, #root { margin: 0; padding: 0; width: 100%; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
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

describe.skipIf(!chromium)('canvas flow_group and node_group browser flow', () => {
  async function launchCanvas() {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [browserFixture('group-nodes'), tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }), fixturePlugin(repoRoot)],
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
    })
    onTestFinished(() => server.close())
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const url = `http://127.0.0.1:${port}/`

    const browser = await chromium!.launch({ headless: true })
    return { browser, url }
  }

  it.each([
    { top: 170, side: 'below' },
    { top: 187, side: 'above' },
  ])('scrolls the run mode menu $side the trigger when neither side fits it', async ({ top, side }) => {
    const { browser, url } = await launchCanvas()
    try {
      const page = await browser.newPage({ viewport: { width: 860, height: 385 } })
      await page.goto(url, { waitUntil: 'networkidle' })
      await page.click('[data-group-kind="flow_group"] [data-group-header] strong')
      await page.waitForSelector('[data-node-toolbar] button[data-mode]', { timeout: 5000 })
      await page.evaluate((y: number) => {
        const trigger = document.querySelector<HTMLElement>('[data-node-toolbar] button[data-mode]')!
        const toolbar = trigger.closest<HTMLElement>('[data-node-toolbar]')!
        toolbar.style.transform = `translateY(${y - trigger.getBoundingClientRect().top}px)`
      }, top)
      await page.click('[data-node-toolbar] button[data-mode]')
      const result = await page.evaluate(() => {
        const trigger = document.querySelector<HTMLElement>('[data-node-toolbar] button[data-mode]')!
        const menu = document.querySelector<HTMLElement>('[role="menu"]:popover-open')!
        const button = trigger.getBoundingClientRect()
        const panel = menu.getBoundingClientRect()
        const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2)
        menu.scrollTop = menu.scrollHeight
        return {
          buttonTop: button.top, buttonBottom: button.bottom, menuTop: panel.top, menuBottom: panel.bottom,
          clickable: trigger.contains(hit), scrolled: menu.scrollTop,
        }
      })
      expect(result.buttonTop).toBeCloseTo(top)
      expect(result.menuTop).toBeGreaterThanOrEqual(12)
      expect(result.menuBottom).toBeLessThanOrEqual(385 - 12)
      const gap = side === 'below' ? result.menuTop - result.buttonBottom : result.buttonTop - result.menuBottom
      expect(gap).toBeGreaterThanOrEqual(12)
      expect(result.clickable).toBe(true)
      expect(result.scrolled).toBeGreaterThan(0)
    } finally {
      await browser.close()
    }
  }, 30000)

  it('renders flow_group and node_group containers, triggers group run/cancel and collapse, and captures mock screenshot', async () => {
    const { browser, url } = await launchCanvas()
    try {
      const page = await browser.newPage({ viewport: { width: 1240, height: 680 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })

      await page.goto(url, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-group-kind="flow_group"]', { timeout: 10000 })
      await page.waitForSelector('[data-group-kind="node_group"]', { timeout: 10000 })

      const ids = await page.evaluate(() => Reflect.get(window, '__groupTestIds') as {
        flowGroupId: string
        nodeGroupId: string
        shot1: string
        shot2: string
      })

      const group = `[data-group-id="${ids.flowGroupId}"]`
      const badge = `${group} [data-group-run-status="running"]`
      await page.click(`${group} [data-action="run-group"]`)
      await page.waitForSelector(`${badge}:has-text("0/2")`, { timeout: 5000 })
      await page.evaluate(({ flowGroupId, shot1, shot2 }) => {
        const bridge = Reflect.get(window, '__groupTestBridge') as {
          pushRunUpdate(update: Record<string, unknown>): void
        }
        const run = { runId: 'flow-group-run-1', createdAt: 1000, updatedAt: 1010 }
        bridge.pushRunUpdate({ ...run, nodeId: flowGroupId, status: 'running' })
        bridge.pushRunUpdate({ ...run, nodeId: shot1, status: 'succeeded' })
        bridge.pushRunUpdate({ ...run, nodeId: shot2, status: 'running' })
      }, ids)
      await page.waitForSelector(`${badge}:has-text("1/2")`, { timeout: 5000 })
      await page.waitForSelector(`${group} [data-action="cancel-group-run"]`, { timeout: 5000 })

      const screenshotPath = resolve('hua/packages/client/ui-canvas/tests/__screenshots__/group-nodes-canvas.png')
      await page.screenshot({ path: screenshotPath })
      expect(existsSync(screenshotPath)).toBe(true)

      // Cancellation clears the badge and allows a new run once the last member stops.
      await page.click(`${group} [data-action="cancel-group-run"]`)
      await page.waitForSelector(`${group}[data-group-status="cancelled"]`, { timeout: 5000 })
      await page.waitForSelector(`[data-node-toolbar="${ids.flowGroupId}"] button[aria-label="运行整组"]:enabled`, { timeout: 5000 })
      expect(await page.evaluate(selector => {
        const bridge = Reflect.get(window, '__groupTestBridge') as { cancelRequests: string[] }
        return {
          cancelRequests: bridge.cancelRequests,
          badges: document.querySelectorAll(`${selector} [data-group-run-status]`).length,
          cancelButtons: document.querySelectorAll(`${selector} [data-action="cancel-group-run"]`).length,
        }
      }, group)).toEqual({ cancelRequests: ['flow-group-run-1'], badges: 0, cancelButtons: 0 })

      // Collapse node_group and verify its collapsed attribute flips.
      await page.click(`[data-group-id="${ids.nodeGroupId}"] [data-action="toggle-collapse"]`)
      await page.waitForSelector(`[data-group-id="${ids.nodeGroupId}"][data-group-collapsed="true"]`, { timeout: 5000 })

      await page.click(`${group} [data-group-header] strong`)
      const waitForEdit = (op: string) => page.waitForFunction(name => {
        const bridge = Reflect.get(window, '__groupTestBridge') as GroupEditBridge
        return bridge.edits.some(edit => edit.op === name)
      }, op)
      await page.keyboard.press('Control+d')
      await waitForEdit('duplicate_nodes')
      await page.keyboard.press('Control+c')
      await page.evaluate(() => {
        document.querySelector('[data-canvas-surface]')!.dispatchEvent(new ClipboardEvent('paste', {
          clipboardData: new DataTransfer(), bubbles: true, cancelable: true,
        }))
      })
      await waitForEdit('paste_nodes')
      const edits = await page.evaluate(() => (Reflect.get(window, '__groupTestBridge') as GroupEditBridge).edits)
      for (const op of ['duplicate_nodes', 'paste_nodes']) {
        expect(edits.find(edit => edit.op === op)?.groupBounds).toContainEqual(expect.objectContaining({ x: 780, y: 20, width: 280 }))
      }

      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  }, 30000)

  it('keeps expanded and collapsed group warnings and run errors unobstructed while preserving child click and drag', async () => {
    const { browser, url } = await launchCanvas()
    try {
      const page = await browser.newPage({ viewport: { width: 1240, height: 680 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })

      await page.goto(url, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-group-kind="flow_group"]', { timeout: 10000 })

      const ids = await page.evaluate(() => Reflect.get(window, '__groupTestIds') as {
        flowGroupId: string
        shot1: string
        shot2: string
      })

      // Push an independent unknown run update to shot1 and verify the group warning is unobstructed.
      await page.evaluate((shot1Id: string) => {
        const bridge = Reflect.get(window, '__groupTestBridge') as {
          pushRunUpdate(update: Record<string, unknown>): void
        }
        bridge.pushRunUpdate({
          nodeId: shot1Id,
          runId: 'solo-unknown-1',
          status: 'unknown',
          createdAt: 2000,
          updatedAt: 2010,
        })
      }, ids.shot1)

      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"] [data-action="confirm-group-unknown"]`, { timeout: 5000 })
      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"] [data-group-unknown-warning="true"]`, { timeout: 5000 })
      // Wait two animation frames so ResizeObserver and React Flow layout projection settle.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const expandedWarningCheck = await page.evaluate((args: { flowGroupId: string; shot1: string; shot2: string }) => {
        const warning = document.querySelector(`[data-group-id="${args.flowGroupId}"] [data-group-unknown-warning="true"]`) as HTMLElement | null
        const shot1 = document.querySelector(`[data-node-id="${args.shot1}"]`) as HTMLElement | null
        const shot2 = document.querySelector(`[data-node-id="${args.shot2}"]`) as HTMLElement | null
        if (!warning || !shot1 || !shot2) return null
        const wRect = warning.getBoundingClientRect()
        const s1Rect = shot1.getBoundingClientRect()
        const s2Rect = shot2.getBoundingClientRect()
        const midY = wRect.top + wRect.height / 2
        const hits = [0.15, 0.5, 0.85].map(ratio => {
          const el = document.elementFromPoint(wRect.left + wRect.width * ratio, midY)
          return Boolean(el && warning.contains(el))
        })
        return {
          text: warning.textContent ?? '',
          warningBottom: wRect.bottom,
          shot1Top: s1Rect.top,
          shot2Top: s2Rect.top,
          clippedX: warning.scrollWidth > warning.clientWidth + 1,
          clippedY: warning.scrollHeight > warning.clientHeight + 1,
          hits,
        }
      }, ids)

      expect(expandedWarningCheck).not.toBeNull()
      expect(expandedWarningCheck?.text).toContain('重复收费风险')
      expect(expandedWarningCheck?.warningBottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(expandedWarningCheck?.shot1Top ?? 0)
      expect(expandedWarningCheck?.warningBottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(expandedWarningCheck?.shot2Top ?? 0)
      expect(expandedWarningCheck?.clippedX).toBe(false)
      expect(expandedWarningCheck?.clippedY).toBe(false)
      expect(expandedWarningCheck?.hits).toEqual([true, true, true])

      // Collapse the flow_group and verify the full warning remains readable without truncation.
      await page.click(`[data-group-id="${ids.flowGroupId}"] [data-action="toggle-collapse"]`)
      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"][data-group-collapsed="true"]`, { timeout: 5000 })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const collapsedWarningCheck = await page.evaluate((flowGroupId: string) => {
        const group = document.querySelector(`[data-group-id="${flowGroupId}"]`) as HTMLElement | null
        const warning = document.querySelector(`[data-group-id="${flowGroupId}"] [data-group-unknown-warning="true"]`) as HTMLElement | null
        if (!group || !warning) return null
        const gRect = group.getBoundingClientRect()
        const wRect = warning.getBoundingClientRect()
        const midY = wRect.top + wRect.height / 2
        const hits = [0.2, 0.5, 0.8].map(ratio => {
          const el = document.elementFromPoint(wRect.left + wRect.width * ratio, midY)
          return Boolean(el && warning.contains(el))
        })
        return {
          text: warning.textContent ?? '',
          withinGroup: wRect.right <= gRect.right + 1 && wRect.bottom <= gRect.bottom + 1,
          clippedX: warning.scrollWidth > warning.clientWidth + 1,
          clippedY: warning.scrollHeight > warning.clientHeight + 1,
          hits,
        }
      }, ids.flowGroupId)

      expect(collapsedWarningCheck).not.toBeNull()
      expect(collapsedWarningCheck?.text).toContain('再次运行存在重复收费风险，请先确认后再重试。')
      expect(collapsedWarningCheck?.withinGroup).toBe(true)
      expect(collapsedWarningCheck?.clippedX).toBe(false)
      expect(collapsedWarningCheck?.clippedY).toBe(false)
      expect(collapsedWarningCheck?.hits).toEqual([true, true, true])

      // Expand again, confirm unknown, reject runGroup with HUA_FLOW_CYCLE_DETECTED, and verify error banner is unobstructed.
      await page.click(`[data-group-id="${ids.flowGroupId}"] [data-action="toggle-collapse"]`)
      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"][data-group-collapsed="false"]`, { timeout: 5000 })
      await page.click(`[data-group-id="${ids.flowGroupId}"] [data-action="confirm-group-unknown"]`)

      await page.evaluate(() => {
        const bridge = Reflect.get(window, '__groupTestBridge') as {
          setNextRunGroupError(error: { code: string; message: string }): void
        }
        bridge.setNextRunGroupError({ code: 'HUA_FLOW_CYCLE_DETECTED', message: 'HUA_FLOW_CYCLE_DETECTED' })
      })
      await page.click(`[data-node-toolbar="${ids.flowGroupId}"] button[aria-label="运行整组"]`)
      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"] [data-group-error="true"]`, { timeout: 5000 })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const errorCheck = await page.evaluate((args: { flowGroupId: string; shot1: string; shot2: string }) => {
        const banner = document.querySelector(`[data-group-id="${args.flowGroupId}"] [data-group-error="true"]`) as HTMLElement | null
        const shot1 = document.querySelector(`[data-node-id="${args.shot1}"]`) as HTMLElement | null
        const shot2 = document.querySelector(`[data-node-id="${args.shot2}"]`) as HTMLElement | null
        if (!banner || !shot1 || !shot2) return null
        const bRect = banner.getBoundingClientRect()
        const s1Rect = shot1.getBoundingClientRect()
        const s2Rect = shot2.getBoundingClientRect()
        const midY = bRect.top + bRect.height / 2
        const hits = [0.15, 0.5, 0.85].map(ratio => {
          const el = document.elementFromPoint(bRect.left + bRect.width * ratio, midY)
          return Boolean(el && banner.contains(el))
        })
        return {
          text: banner.textContent ?? '',
          bannerBottom: bRect.bottom,
          shot1Top: s1Rect.top,
          shot2Top: s2Rect.top,
          clippedX: banner.scrollWidth > banner.clientWidth + 1,
          clippedY: banner.scrollHeight > banner.clientHeight + 1,
          hits,
        }
      }, ids)

      expect(errorCheck).not.toBeNull()
      expect(errorCheck?.text).toContain('生成失败')
      expect(errorCheck?.bannerBottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(errorCheck?.shot1Top ?? 0)
      expect(errorCheck?.bannerBottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(errorCheck?.shot2Top ?? 0)
      expect(errorCheck?.clippedX).toBe(false)
      expect(errorCheck?.clippedY).toBe(false)
      expect(errorCheck?.hits).toEqual([true, true, true])

      // Verify child node click and drag remain functional while the group error banner is shown.
      const beforeDrag = await page.evaluate((shot1Id: string) => {
        const el = document.querySelector(`[data-node-id="${shot1Id}"]`) as HTMLElement | null
        if (!el) return null
        const rect = el.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + 20, left: rect.left, top: rect.top }
      }, ids.shot1)
      expect(beforeDrag).not.toBeNull()
      if (!beforeDrag) return

      await page.mouse.move(beforeDrag.x, beforeDrag.y)
      await page.mouse.down()
      await page.mouse.move(beforeDrag.x + 44, beforeDrag.y + 28, { steps: 6 })
      await page.mouse.up()
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const afterDrag = await page.evaluate((shot1Id: string) => {
        const el = document.querySelector(`[data-node-id="${shot1Id}"]`) as HTMLElement | null
        const card = el?.querySelector('[data-selected]') as HTMLElement | null
        if (!el) return null
        const rect = el.getBoundingClientRect()
        return {
          selected: card?.getAttribute('data-selected') ?? null,
          left: rect.left,
          top: rect.top,
        }
      }, ids.shot1)

      expect(afterDrag?.selected).toBe('true')
      expect((afterDrag?.left ?? 0) - (beforeDrag?.left ?? 0)).toBeGreaterThan(25)
      expect((afterDrag?.top ?? 0) - (beforeDrag?.top ?? 0)).toBeGreaterThan(15)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  }, 30000)

  it('shrinks collapsed group frame and hit area for both group kinds and adapts height as warnings appear and clear', async () => {
    const { browser, url } = await launchCanvas()
    try {
      const page = await browser.newPage({ viewport: { width: 1240, height: 680 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })

      await page.goto(url, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-group-kind="flow_group"]', { timeout: 10000 })
      await page.waitForSelector('[data-group-kind="node_group"]', { timeout: 10000 })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const ids = await page.evaluate(() => Reflect.get(window, '__groupTestIds') as {
        flowGroupId: string
        nodeGroupId: string
        shot1: string
        note1: string
      })

      const measureGroup = (groupId: string) => page.evaluate((gid: string) => {
        const wrapper = document.querySelector(`.react-flow__node[data-id="${gid}"]`) as HTMLElement | null
        const section = document.querySelector(`[data-group-id="${gid}"]`) as HTMLElement | null
        const summary = document.querySelector(`[data-group-id="${gid}"] [data-group-collapsed-summary="true"]`) as HTMLElement | null
        if (!wrapper || !section) return null
        const wRect = wrapper.getBoundingClientRect()
        const sRect = section.getBoundingClientRect()
        const summaryRect = summary?.getBoundingClientRect() ?? null
        const probeX = wRect.left + 100
        const probeY = wRect.top + 300
        const hitEl = document.elementFromPoint(probeX, probeY)
        const hitsGroup = Boolean(hitEl && (wrapper.contains(hitEl) || section.contains(hitEl)))
        return {
          wrapperWidth: wRect.width,
          wrapperHeight: wRect.height,
          wrapperLeft: wRect.left,
          wrapperTop: wRect.top,
          wrapperTransform: wrapper.style.transform,
          sectionWidth: sRect.width,
          sectionHeight: sRect.height,
          summaryBottomOffset: summaryRect ? summaryRect.bottom - sRect.top : null,
          hitsFormerMemberArea: hitsGroup,
          probeX,
          probeY,
        }
      }, groupId)

      const expandedFlow = await measureGroup(ids.flowGroupId)
      const expandedNode = await measureGroup(ids.nodeGroupId)
      expect(expandedFlow?.wrapperHeight ?? 0).toBeGreaterThan(300)
      expect(expandedNode?.wrapperHeight ?? 0).toBeGreaterThan(300)

      // Compare the same selected flow group before and after its warning clears.
      await page.click(`[data-group-id="${ids.nodeGroupId}"] [data-action="toggle-collapse"]`)
      await page.click(`[data-group-id="${ids.flowGroupId}"] [data-action="toggle-collapse"]`)
      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"][data-group-collapsed="true"]`, { timeout: 5000 })
      await page.waitForSelector(`[data-group-id="${ids.nodeGroupId}"][data-group-collapsed="true"]`, { timeout: 5000 })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const collapsedFlow = await measureGroup(ids.flowGroupId)
      const collapsedNode = await measureGroup(ids.nodeGroupId)
      expect(collapsedFlow).not.toBeNull()
      expect(collapsedNode).not.toBeNull()
      if (!collapsedFlow || !collapsedNode) return

      // Both outer React Flow wrappers and inner cards shrink tightly to actual collapsed content.
      expect(collapsedFlow.wrapperHeight).toBeLessThan(140)
      expect(collapsedNode.wrapperHeight).toBeLessThan(140)
      expect(Math.abs(collapsedFlow.wrapperHeight - collapsedFlow.sectionHeight)).toBeLessThanOrEqual(2)
      expect(Math.abs(collapsedNode.wrapperHeight - collapsedNode.sectionHeight)).toBeLessThanOrEqual(2)
      expect(Math.abs(collapsedFlow.wrapperHeight - (collapsedFlow.summaryBottomOffset ?? 0))).toBeLessThanOrEqual(6)
      expect(Math.abs(collapsedNode.wrapperHeight - (collapsedNode.summaryBottomOffset ?? 0))).toBeLessThanOrEqual(6)
      expect(collapsedFlow.hitsFormerMemberArea).toBe(false)
      expect(collapsedNode.hitsFormerMemberArea).toBe(false)

      // Dragging in the former member area below the collapsed node_group pans the viewport without moving the group.
      const viewportBeforeDrag = await page.evaluate(() => {
        const vp = document.querySelector('.react-flow__viewport') as HTMLElement | null
        return vp?.style.transform ?? ''
      })
      await page.mouse.move(collapsedNode.probeX, collapsedNode.probeY)
      await page.mouse.down({ button: 'middle' })
      await page.mouse.move(collapsedNode.probeX + 44, collapsedNode.probeY + 32, { steps: 6 })
      await page.mouse.up({ button: 'middle' })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const afterFormerAreaDrag = await page.evaluate((gid: string) => {
        const wrapper = document.querySelector(`.react-flow__node[data-id="${gid}"]`) as HTMLElement | null
        const vp = document.querySelector('.react-flow__viewport') as HTMLElement | null
        return {
          wrapperTransform: wrapper?.style.transform ?? '',
          viewportTransform: vp?.style.transform ?? '',
        }
      }, ids.nodeGroupId)

      expect(afterFormerAreaDrag.wrapperTransform).toBe(collapsedNode.wrapperTransform)
      expect(afterFormerAreaDrag.viewportTransform).not.toBe(viewportBeforeDrag)

      // While flow_group stays collapsed, push an unknown run update and verify it expands to fit the warning.
      await page.evaluate((shot1Id: string) => {
        const bridge = Reflect.get(window, '__groupTestBridge') as {
          pushRunUpdate(update: Record<string, unknown>): void
        }
        bridge.pushRunUpdate({
          nodeId: shot1Id,
          runId: 'solo-unknown-collapsed-1',
          status: 'unknown',
          createdAt: 3000,
          updatedAt: 3010,
        })
      }, ids.shot1)
      await page.waitForSelector(`[data-group-id="${ids.flowGroupId}"] [data-group-unknown-warning="true"]`, { timeout: 5000 })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const collapsedWithWarning = await measureGroup(ids.flowGroupId)
      expect(collapsedWithWarning).not.toBeNull()
      if (!collapsedWithWarning) return
      expect(collapsedWithWarning.wrapperHeight).toBeGreaterThan(collapsedFlow.wrapperHeight + 20)
      expect(Math.abs(collapsedWithWarning.wrapperHeight - collapsedWithWarning.sectionHeight)).toBeLessThanOrEqual(2)
      expect(collapsedWithWarning.hitsFormerMemberArea).toBe(false)

      // Confirm the unknown warning while still collapsed and verify height shrinks back to the compact baseline.
      await page.click(`[data-group-id="${ids.flowGroupId}"] [data-action="confirm-group-unknown"]`)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))))

      const warningStillPresent = await page.evaluate((gid: string) => {
        return Boolean(document.querySelector(`[data-group-id="${gid}"] [data-group-unknown-warning="true"]`))
      }, ids.flowGroupId)
      expect(warningStillPresent).toBe(false)

      const collapsedAfterConfirm = await measureGroup(ids.flowGroupId)
      expect(collapsedAfterConfirm).not.toBeNull()
      if (!collapsedAfterConfirm) return
      expect(Math.abs(collapsedAfterConfirm.wrapperHeight - collapsedFlow.wrapperHeight)).toBeLessThanOrEqual(2)
      expect(Math.abs(collapsedAfterConfirm.wrapperHeight - collapsedAfterConfirm.sectionHeight)).toBeLessThanOrEqual(2)

      // The area just below the shrunk collapsed group (previously occupied by the warning) no longer hits the group.
      const hitsClearedWarningArea = await page.evaluate((gid: string) => {
        const wrapper = document.querySelector(`.react-flow__node[data-id="${gid}"]`) as HTMLElement | null
        const section = document.querySelector(`[data-group-id="${gid}"]`) as HTMLElement | null
        if (!wrapper || !section) return true
        const rect = wrapper.getBoundingClientRect()
        const el = document.elementFromPoint(rect.left + rect.width / 2, rect.bottom + 18)
        return Boolean(el && (wrapper.contains(el) || section.contains(el)))
      }, ids.flowGroupId)
      expect(hitsClearedWarningArea).toBe(false)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  }, 30000)
})
