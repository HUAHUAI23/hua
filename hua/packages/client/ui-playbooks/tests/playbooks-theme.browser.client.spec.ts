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
  waitForSelector(selector: string, options?: { timeout?: number; state?: 'attached' }): Promise<unknown>
  locator(selector: string): { screenshot(options: { path: string }): Promise<Buffer> }
  hover(selector: string): Promise<void>
  fill(selector: string, text: string): Promise<void>
  screenshot(options: { path: string; animations?: 'disabled'; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
  click(selector: string): Promise<void>
  setViewportSize(size: { width: number; height: number }): Promise<void>
  close?(): Promise<void>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

const VIRTUAL_ENTRY_ID = '/@hua-ui-playbooks-theme-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-ui-playbooks-theme-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const workspacePath = resolve(repoRoot, 'hua/packages/client/ui-playbooks/src/client/PlaybooksWorkspace.tsx')
  const queriesPath = resolve(repoRoot, 'hua/packages/client/ui-playbooks/src/client/queries.ts')
  const localesPath = resolve(repoRoot, 'hua/packages/client/ui-playbooks/src/client/locales.ts')
  const themeCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/design-platform.css')
  const baseCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/base.css')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { newCanvasId, uuidv7 } from '@hua/ids'
import ${JSON.stringify(themeCssPath)}
import ${JSON.stringify(baseCssPath)}
import ${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-brand/src/client/theme.css'))}
import { PlaybooksWorkspace } from ${JSON.stringify(workspacePath)}
import { createPlaybooksQueryClient } from ${JSON.stringify(queriesPath)}
import { zh } from ${JSON.stringify(localesPath)}
import { zh as docs } from ${JSON.stringify(resolve(repoRoot, 'hua/packages/client/ui-documents/src/client/locales.ts'))}
import { builtinSnapshot, WRITING_SCOPE } from ${JSON.stringify(resolve(repoRoot, 'hua/packages/content/playbooks/src/types.ts'))}

import { installIconSprite } from ${JSON.stringify(resolve(repoRoot, 'packages/client/ui-theme/src/client/icon-sprite.ts'))}
installIconSprite({ effect: run => { run() }, on() {} }, undefined)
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
const scriptId1 = uuidv7()
const scriptId2 = uuidv7()
const methodId = uuidv7()
const unused = () => { throw new Error('unused') }

const scope = WRITING_SCOPE
const method = builtinSnapshot(scope, 'zh-Hans')
const stage = method.stages[0]
const writingModel = { provider: 'local', model: 'Qwen3.5-Plus' }
stage.steps[1].model = writingModel
const focus = { stageId: stage.id, stepId: stage.steps[1].id, episode: null }
const documentId = uuidv7()
const supplements = [{ title: '雾港航线与潮汐记录', documentId: uuidv7(), version: 1, selected: true }]
const previousDrafts = [{ position: { ...focus, stepId: stage.steps[0].id }, documentId: uuidv7(), version: 1 }]
const source = { documentId: uuidv7(), version: 1 }
const inputs = [{ ...source, position: null }, { ...supplements[0], position: null }, { ...previousDrafts[0], checkpointId: uuidv7() }]
const checkpoint = { id: uuidv7(), kind: 'adopt', seq: 1, position: focus, documentId, version: 1, runId: uuidv7(), inputs }
const episodeJobs = [1, 2].map(episode => ({
  position: { ...method.delivery, episode }, documentId: uuidv7(),
  records: [{ id: uuidv7(), kind: 'adopt', version: 1 }],
}))
const result = '大雨封港的那一晚，末班渡轮载来了一位故人。\\n\\n灯塔守夜人林澈在码头认出了失踪多年的妹妹。她递过一封写给十年前的信，信封上的邮戳却是明天。'
const long = params.has('long')
const previous = previousDrafts[0]
const versions = long ? [2, 1] : [1]
const draft = version => '# 雾港来信 ' + version + '\\n\\n## 雨夜\\n\\n' +
  Array.from({ length: 400 }, (_, i) => '第' + i + '段 · ' + (version === 1 ? '潮水涨了' : '雨停了')).join('\\n')
let creativeNotes = ''
let revision = 3
const actions = {
  retainSession: sessionId => ({
    sessionId, ready: Promise.resolve(), release() {},
    binding: { session: { projections: { faceOf: () => ({ subscribe: () => () => {}, getSnapshot: () => canvasId }) } } },
  }),
  listCanvases: async () => [{ id: canvasId, title: '雨夜归客 · 第一集', sessionId: 'writing',
    draft: { scriptId: scriptId1, documentId: episodeJobs[0].documentId, version: 1 } }],
  listScripts: async () => ({
    items: [
      {
        id: scriptId1,
        scope,
        title: '雨夜归客', archived: false, episodeCount: 6, excerpt: '大雨封港的那一晚，末班渡轮载来了一位故人。',
        methodId,
        revision: 3,
        progress: { completed: 4, total: 6, stages: [] },
        updatedAt: Date.UTC(2026, 11, 20, 14, 30, 0),
      },
      {
        id: scriptId2,
        scope,
        title: '旧港档案', archived: false, episodeCount: null, excerpt: '一份旧档案，牵出三十年前的航海往事。',
        methodId,
        revision: 1,
        progress: { completed: 2, total: 6, stages: [] },
        updatedAt: Date.UTC(2026, 11, 21, 9, 15, 0),
      },
    ],
    nextCursor: null,
  }),
  listModels: async () => [{ ...writingModel, providerName: '本机', name: 'Writer' }],
  listMethods: async () => ({
    items: [
      {
        id: methodId,
        name: '悬疑谜钩子',
        description: '每集前 15 秒建立悬念，结尾留下反转',
        updatedAt: Date.now() - 60 * 86400000,
        version: 1,
        language: 'zh-Hans',
        stageCount: 3,
      },
    ],
    nextCursor: null,
  }),
  ensureWritingSession: async id => ({ sessionId: 'writing-' + id }),
  updateScript: async (edit, change) => {
    if (edit.expectedRevision !== revision || change.kind !== 'setCreativeNotes') throw new Error('Unexpected edit')
    creativeNotes = change.text.trim()
    revision++
    return actions.readScript()
  },
  readHistory: async id => ({ scope, revision: id === scriptId2 ? 1 : revision,
    groups: id === scriptId2 ? [] : [{ documentId, position: focus, records: [checkpoint] }, ...episodeJobs],
  }),
  onNavigate: listener => {
    const jump = event => listener({ scriptId: scriptId1, position: previous.position,
      ...(event.detail && { document: { documentId: previous.documentId, version: 1 } }) })
    window.addEventListener('open-previous', jump)
    return () => window.removeEventListener('open-previous', jump)
  },
  readScript: async (id, position = focus) => id === scriptId2 ? {
    ...(await actions.listScripts()).items[1], method, focus, source, checkpoints: [], revision: 1,
    episodes: [], episodeKeys: [], stages: [], activeRun: null, waiting: [], changes: [], actions: [],
    previousDrafts: [], finalDrafts: [], following: null, suggestedEpisodeCount: 5,
  } : ({
    ...(await actions.listScripts()).items[0], method, focus: position, source, creativeNotes, revision,
    checkpoints: [position.stepId === previous.position.stepId ? { ...checkpoint, ...previous } : checkpoint],
    stages: method.stages.map((item, i) => ({
      stageId: item.id, total: item.steps.length, completed: i ? 0 : 2, locked: i > 0, redo: false, batch: null,
      resume: focus, steps: item.steps.map((step, j) => ({
        position: { stageId: item.id, stepId: step.id, episode: null }, state: i || j > 2 ? 'waiting' : j === 2 ? 'ready' : 'done',
      })),
    })),
    episodes: ['夜渡', '旧信', '灯塔', '归途', '风暴', '清晨'].map((title, i) => ({ title, episode: i + 1 })),
    supplements, previousDrafts,
    characterSync: episodeJobs.map(({ documentId, records }) => ({
      checkpointId: records[0].id, documentId, version: 1, state: 'failed', reason: 'model_unavailable',
    })),
    characters: ['林澈', '林舟', '老船长'].map((name, i) => ({
      name, id: String(i), selected: !i, goal: '找回失踪的妹妹', personality: '谨慎，重承诺', relationships: '林舟的哥哥', address: '守夜人',
      edited: ['goal'], sources: { personality: { version: 1, documentId, quote: '他总是最后一个离开码头。' } },
      differences: i ? [] : [{ field: 'goal', version: 2, proposed: '查清旧信的来历', quote: '林澈决定追查这封旧信。', documentId }],
    })),
    finalDrafts: [], episodeKeys: [1, 2, 3, 4, 5, 6], activeRun: null, waiting: [], changes: [], actions: ['estimate'],
    referenceKey: 'preview',
    references: [
      { ...source, position: null, title: '雾港来信' },
      { ...supplements[0], position: null },
      { ...previousDrafts[0], title: stage.steps[0].title, pendingVersion: 2 },
    ],
    following: { position: { ...focus, stepId: stage.steps[2].id }, missing: null },
  }),
  createScript: unused,
  readMethod: unused,
  publishMethod: unused,
  listSourceDocuments: async () => [],
  readChainOutcome: async () => null,
  readDraft: async (id, version = id === documentId ? versions[0] : 1) => ({
    documentId: id, version, content: long && id === documentId ? draft(version) : result,
    basisRefs: inputs.map(({ documentId, version }) => ({ documentId, version })), document: { kind: 'text', title: '雨夜归客' },
  }),
  draftHistory: async id => (id === documentId ? versions : [1]).map(version => ({
    id: id + version, version, author: 'agent', createdAt: Date.UTC(2026, 11, 21, 9, 15),
  })),
  restoreDraft: unused,
  estimate: unused,
  openModelPrice: () => undefined,
  run: unused,
  cancel: unused,
  reconcile: unused,
  decide: unused,
  exportWork: async () => ({ content: '雨夜归客', warnings: [] }),
  startProduction: unused,
  handoff: unused,
  watchChain: unused,
  amend: unused,
  previewReopen: unused,
  reopen: unused,
}

function App() {
  return React.createElement(
    'div',
    { style: { width: '100vw', height: '100vh' } },
    React.createElement(PlaybooksWorkspace, {
      actions,
      queryClient: createPlaybooksQueryClient(),
      documentCopy: key => docs[key],
      t,
    }),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(App))
`

  return {
    name: 'hua-ui-playbooks-theme-browser-fixture',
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

async function startFixture() {
  const repoRoot = process.cwd()
  const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-playbooks')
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
  return { server, pkgRoot, url: `http://127.0.0.1:${address.port}/` }
}

const chromium = loadChromium<BrowserInstance>()

describe.skipIf(!chromium)('PlaybooksWorkspace real theme browser acceptance', () => {
  it('切换页签或跨稿件返回后，正文、长差异、与当前稿对比和排版全文分别恢复原来的阅读位置', async () => {
    const { server, url } = await startFixture()
    try {
      const browser = await chromium!.launch({ headless: true })
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(url + '?long', { waitUntil: 'networkidle' })
        await page.click('[data-testid^="playbook-script-card-"] >> nth=0')
        await page.waitForSelector('[data-slate-editor] h1')
        await page.click('[role="tab"]:text-is("修订")')
        for (const [version, mode, offset] of [[2, '差异', 310], [2, '全文', 320], [1, '与当前稿对比', 330], [1, '全文', 340]] as const) {
          const row = `nav[aria-label="修改记录"] button:has-text("v${version} ·")`
          await page.click(row)
          await page.click(`button:text-is("${mode}")`)
          const viewport = mode === '全文' ? '[data-slate-editor]' : '[data-testid="version-diff-content"]'
          await page.waitForSelector(viewport)
          if (mode === '全文') {
            expect(await page.evaluate(() => {
              const text = document.querySelector('[data-slate-editor]')!
              return text.querySelector('h2')?.textContent === '雨夜' && !text.textContent?.includes('#')
                && text.parentElement!.clientHeight > document.querySelector('[role="tabpanel"]')!.clientHeight * 0.65
            })).toBe(true)
          }
          const scroll = (top?: number) => page.evaluate(({ viewport, top }) => {
            const content = document.querySelector(viewport)!
            const area = content.hasAttribute('data-slate-editor') ? content.parentElement! : content
            if (top !== undefined) area.scrollTop = top
            return area.scrollTop
          }, { viewport, top })
          expect(await scroll()).toBe(0)
          expect(await scroll(offset)).toBe(offset)
          for (const linked of [true, false]) {
            await page.evaluate(detail => { window.dispatchEvent(new CustomEvent('open-previous', { detail })) }, linked)
            await page.waitForSelector('[data-slate-editor]:has-text("大雨封港")')
            expect(await page.evaluate(() => {
              const header = document.querySelector('[data-testid="manuscript-panel"] header')!
              const back = header.querySelector('button')!
              const title = header.querySelector('strong')!
              return !!back.querySelector('svg') && back.getBoundingClientRect().right < title.getBoundingClientRect().left
                && title.scrollWidth <= title.clientWidth && header.scrollWidth <= header.clientWidth
            })).toBe(true)
            await page.click('button:text-is("返回")')
            await page.waitForSelector(row + '[aria-current="true"]')
            await page.waitForSelector(`button[aria-pressed="true"]:text-is("${mode}")`)
            await page.waitForSelector(viewport)
            expect(await scroll()).toBe(offset)
          }
        }

        await page.click('[role="tab"]:text-is("正文")')
        await page.waitForSelector('[data-slate-editor] h1')
        const nearEnd = await page.evaluate(() => {
          const area = document.querySelector('[data-slate-editor]')!.parentElement!
          area.scrollTop = area.scrollHeight - area.clientHeight - 10
          return area.scrollTop
        })
        expect(nearEnd).toBeGreaterThan(0)
        for (const tab of ['依据', '修订']) {
          await page.click(`[role="tab"]:text-is("${tab}")`)
          await page.click('[role="tab"]:text-is("正文")')
          await page.waitForSelector('[data-slate-editor] h1')
          expect(await page.evaluate(() => document.querySelector('[data-slate-editor]')!.parentElement!.scrollTop)).toBe(nearEnd)
        }
      } finally {
        await browser.close()
      }
    } finally {
      await server.close()
    }
  }, 60_000)

  it.each(['light', 'dark'])('renders writing, materials, history and method libraries under the %s theme', async theme => {
    const { server, pkgRoot, url } = await startFixture()
    try {
      const screenshotDir = process.env.PLAYBOOK_SCREENSHOT_DIR ?? resolve(pkgRoot, 'tests/__screenshots__')
      if (process.env.CAPTURE_SCREENSHOTS === '1') {
        mkdirSync(screenshotDir, { recursive: true })
      }
      const browser = await chromium!.launch({ headless: true })
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        const pageErrors: string[] = []
        page.on?.('pageerror', error => { pageErrors.push(String(error)) })
        await page.goto(`${url}?theme=${theme}`, { waitUntil: 'networkidle' })
        expect(pageErrors).toEqual([])
        await page.waitForSelector('main', { timeout: 10_000 })
        await page.waitForSelector('text=雨夜归客', { timeout: 10_000 })

        await page.click('[data-testid^="playbook-script-card-"] >> nth=1')
        await page.waitForSelector('footer[data-action="gate"]')
        expect(await page.evaluate(() => document.querySelector('footer input')?.getAttribute('value'))).toBe('5')
        expect(await page.evaluate(() => document.querySelector('[aria-label="分集结构"],[data-testid="writing-episode"]'))).toBeNull()
        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({ animations: 'disabled', path: resolve(screenshotDir, `episode-gate-${theme}.png`) })
        }
        await page.click('footer button:text-is("创作历史")')
        await page.waitForSelector('[data-testid="writing-checkpoints"] :text-is("采用稿件后，就能在这里查看。")')
        await page.click('[role="dialog"] button[aria-label="关闭"]')
        await page.click('[data-testid="script-detail-back"]')
        await page.click('[data-testid^="playbook-script-card-"] >> nth=0')
        await page.waitForSelector('[data-testid="document-plate-editor"]', { timeout: 6000 })
        for (const width of [1440, 1100]) {
          await page.setViewportSize({ width, height: 900 })
          const captureWriting = async (state: string) => {
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            if (process.env.CAPTURE_SCREENSHOTS === '1') {
              await page.screenshot({ animations: 'disabled', path: resolve(screenshotDir, `writing-${state}-${width}-${theme}.png`) })
            }
          }
          await page.click('button[aria-label="增大字号"]')
          await page.waitForSelector('button[aria-label="重置字号"]:text-is("14")')
          await page.waitForSelector('[data-testid="stage-intro"] ol li')
          expect(await page.evaluate(() => document.querySelectorAll('[data-document-toolbar] button svg').length)).toBe(7)
          // The main conversation slot mounts in Electron. The writing card owns only the step model.
          await page.waitForSelector('[data-testid="playbooks-conversation-pane"] :text-is("步骤模型 · Qwen3.5-Plus")')
          expect(await page.evaluate(() => document.querySelectorAll('[data-testid="playbooks-conversation-pane"] textarea').length)).toBe(0)
          await captureWriting('text')
          await page.click('footer button:text-is("重跑")')
          await page.waitForSelector('[data-testid="rerun-step"] button:text-is("采用修改并重跑")')
          const listed = await page.evaluate(() => [...document.querySelectorAll('[data-testid="rerun-step"] ul li')].map(row => ({
            text: row.textContent, right: row.children[1]?.getBoundingClientRect().right, color: getComputedStyle(row).color,
          })))
          expect(listed.at(-1)?.text).toBe('林澈')
          expect(listed).toHaveLength(4)
          expect(listed[2]?.text).toContain('v1，另有未采用的 v2')
          expect(listed[2]?.color).not.toBe(listed[0]?.color)
          expect(new Set(listed.slice(0, 3).map(row => row.right)).size).toBe(1)
          await captureWriting('rerun')
          await page.click('[role="dialog"] button[aria-label="关闭"]')
          await page.click('footer button:text-is("交给画布")')
          await page.waitForSelector('[data-testid="handoff-dialog"] button:text-is("打开画布")')
          expect(await page.evaluate(() => document.querySelector('[data-testid="handoff-dialog"] button[type="submit"]')?.hasAttribute('disabled'))).toBe(true)
          await captureWriting('linked-canvases')
          await page.click('[data-testid="handoff-dialog"] button[aria-label="关闭"]')
          await page.click('footer button:text-is("创作历史")')
          await page.waitForSelector('[data-testid="writing-checkpoints"] button:text-is("下载")')
          const row = await page.evaluate(() => {
            const nav = document.querySelector('[data-testid="writing-checkpoints"] nav')!
            const selected = nav.querySelector('button[aria-current="true"]')!
            const style = getComputedStyle(selected)
            return {
              separateHeading: !!nav.querySelector('h4'),
              label: selected.querySelector('span')?.textContent,
              detail: selected.querySelector('small')?.textContent,
              shadow: style.boxShadow, fill: style.backgroundColor, fits: selected.scrollWidth <= selected.clientWidth,
            }
          })
          expect(row.separateHeading).toBe(false)
          expect(row.label).toMatch(/^2[.] /)
          expect(row.detail).toMatch(/v1.*[0-9]:[0-9]{2}/)
          expect(row.shadow).toBe('none')
          expect(row.fill).not.toBe('rgba(0, 0, 0, 0)')
          expect(row.fits).toBe(true)
          await captureWriting('checkpoints')
          await page.click('[role="dialog"] button[aria-label="关闭"]')
          const notes = '保持克制的语气，用动作表达情绪。每集不超过 800 字，避免旁白。'
          await page.click('button[aria-label="故事资料"]')
          await page.click('[data-testid="writing-materials"] button:has-text("创作备注")')
          await page.fill('[data-testid="writing-materials"] textarea', notes)
          await page.waitForSelector('[data-testid="writing-materials"] [role="status"]:text-is("已自动保存")')
          await captureWriting('notes')
          await page.click('[role="dialog"] button[aria-label="关闭"]')
          await page.click('button[aria-label="故事资料"]')
          await page.click('[data-testid="writing-materials"] button:has-text("创作备注")')
          await page.click('[role="dialog"] button:text-is("预览")')
          await page.waitForSelector('[role="dialog"] details[open] summary:has-text("本次内容")')
          expect(await page.evaluate(() => document.querySelector('[role="dialog"] details[open] pre')?.textContent)).toContain(notes)
          await captureWriting('notes-preview')
          await page.click('[role="dialog"] button[aria-label="关闭"]')
          await page.click('button[aria-label="重置字号"]')
          await page.click('[role="tab"]:text-is("修订")')
          await page.waitForSelector('[role="tabpanel"] [data-slate-editor]:has-text("大雨封港")')
          expect(await page.evaluate(() => {
            const selected = document.querySelector('nav[aria-label="修改记录"] button[aria-current="true"]')!
            const style = getComputedStyle(selected)
            return !document.body.textContent?.includes('运行编号') && style.boxShadow === 'none'
              && style.backgroundColor !== 'rgba(0, 0, 0, 0)'
          })).toBe(true)
          await captureWriting('history')
          await page.click('[role="tab"]:text-is("正文")')
          // 即使作品已有集数，回看梗概也不展示分集入口。
          expect(await page.evaluate(() => document.querySelector('[aria-label="分集结构"]'))).toBeNull()
          for (const [title, content] of [['人物 3', '林澈'], ['故事资料', '原文']] as const) {
            await page.click(`button[aria-label="${title}"]`)
            await page.waitForSelector(`[role="dialog"] :text("${content}")`, { timeout: 5000 })
            if (title === '人物 3') {
              expect(await page.evaluate(() => {
                const panel = document.querySelector('[data-testid="writing-characters"]')!
                const left = panel.querySelector('aside')!
                const heading = left.querySelector('h4')!
                const add = left.querySelector('[aria-label="新增人物"]')!
                const checkbox = left.querySelector('input[type="checkbox"]')!
                const comparison = panel.querySelector('dd section')!
                const [current, suggestion] = comparison.querySelectorAll('strong')
                const [keep, accept] = comparison.querySelectorAll('button')
                const rect = (item: Element) => item.getBoundingClientRect()
                return {
                  title: panel.querySelector('h2')?.textContent,
                  aligned: Math.abs(rect(heading).left - rect(checkbox).left) < 1,
                  icon: !!add.querySelector('svg') && rect(add).left > rect(heading).right,
                  shaded: getComputedStyle(comparison).backgroundColor !== getComputedStyle(panel.closest('[role="dialog"]')!).backgroundColor
                    && getComputedStyle(comparison).backgroundColor !== 'rgba(0, 0, 0, 0)',
                  labels: [current!.textContent, suggestion!.textContent],
                  sideBySide: rect(current!).right < rect(suggestion!).left && rect(current!).top === rect(suggestion!).top,
                  source: comparison.querySelector('small')?.textContent,
                  actions: rect(keep!).top === rect(accept!).top && rect(keep!).right <= rect(accept!).left,
                  fits: rect(left).right <= rect(panel.querySelector('dl')!).left && panel.scrollWidth <= panel.clientWidth
                    && comparison.scrollWidth <= comparison.clientWidth,
                }
              })).toEqual({
                title: '人物', aligned: true, icon: true, shaded: true, labels: ['当前', '建议'], sideBySide: true,
                source: '原文 · v2 · 林澈决定追查这封旧信。', actions: true, fits: true,
              })
              await page.waitForSelector('[data-testid="writing-characters"] button[aria-label^="重试"][aria-label*="第 2 集"]')
              expect(await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="writing-characters"] [role="status"]'),
                row => row.textContent))).toEqual([expect.stringContaining('第 1 集 · 夜渡'), expect.stringContaining('第 2 集 · 旧信')])
              await captureWriting('characters')
              if (width === 1100) {
                await page.evaluate(() => {
                  const comparison = document.querySelector('[data-testid="writing-characters"] dd section')!
                  comparison.querySelector('p')!.textContent = 'Averylongcharacterdescription'.repeat(12)
                })
                for (const narrow of [681, 680]) {
                  await page.setViewportSize({ width: narrow, height: 700 })
                  expect(await page.evaluate(() => {
                    const panel = document.querySelector('[data-testid="writing-characters"]')!
                    const comparison = panel.querySelector('dd section')!
                    const [keep, accept] = comparison.querySelectorAll('button')
                    return panel.scrollWidth <= panel.clientWidth && comparison.scrollWidth <= comparison.clientWidth
                      && keep!.getBoundingClientRect().top === accept!.getBoundingClientRect().top
                  })).toBe(true)
                }
                await page.setViewportSize({ width, height: 900 })
              }
            }
            if (title === '故事资料') {
              await page.waitForSelector('[data-testid="writing-materials"] [data-slate-editor]')
              expect(await page.evaluate(() => {
                const panel = document.querySelector('[data-testid="writing-materials"]')!
                const library = panel.querySelector('aside')!
                const sidebar = library.parentElement!
                return {
                  headings: [...library.querySelectorAll('h3, h4')].map(item => item.textContent),
                  add: library.querySelector('h4 + button')?.getAttribute('aria-label'),
                  icons: [...library.querySelectorAll('button')].every(button => button.querySelector('svg')),
                  checked: library.querySelector('input:checked')?.getAttribute('aria-label'),
                  height: sidebar.clientHeight === panel.clientHeight,
                  border: getComputedStyle(sidebar).borderLeftStyle,
                  overflow: sidebar.scrollWidth > sidebar.clientWidth,
                }
              })).toEqual({
                headings: ['本步参考', '我的资料', '已采用稿件', '写作方法'], add: '新增资料', icons: true,
                checked: '雾港航线与潮汐记录', height: true, border: 'solid', overflow: false,
              })
              await captureWriting('materials')
              if (width === 1100) {
                await page.setViewportSize({ width: 640, height: 700 })
                expect(await page.evaluate(() => {
                  const panel = document.querySelector('[data-testid="writing-materials"]')!
                  const sidebar = panel.querySelector('aside')!
                  return sidebar.getBoundingClientRect().top >= panel.querySelector('[data-slate-editor]')!.getBoundingClientRect().bottom
                    && panel.scrollWidth <= panel.clientWidth
                })).toBe(true)
                await page.click('[data-testid="writing-materials"] button[aria-label="新增资料"]')
                await page.waitForSelector('[data-testid="writing-materials"] input[type="file"]', { state: 'attached' })
                await page.setViewportSize({ width, height: 900 })
              }
            }
            await page.click('[role="dialog"] button[aria-label="关闭"]')
          }
        }
        await page.click('[data-testid="script-detail-back"]')
        await page.setViewportSize({ width: 1440, height: 900 })
        const firstCard = '[data-testid^="playbook-script-card-"] >> nth=0'
        const more = '[data-testid="playbooks-script-grid"] button[aria-haspopup="menu"] >> nth=0'
        await page.hover(firstCard)
        await page.waitForSelector(more)
        const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
        expect(pageErrors, `${theme} page errors`).toEqual([])

        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({
            path: resolve(screenshotDir, `playbooks-theme-${theme}.png`),
            fullPage: false,
          })
        }
        await page.click('[data-testid^="playbook-script-card-"] >> nth=0')
        await page.waitForSelector('footer button:text-is("导出作品")', { timeout: 5000 })
        for (const width of [1440, 1100]) {
          await page.setViewportSize({ width, height: 900 })
          if (process.env.CAPTURE_SCREENSHOTS === '1') {
            await page.locator('footer[role="toolbar"]').screenshot({ path: resolve(screenshotDir, `hua-${width}-${theme}.png`) })
          }
          await page.click('footer button:text-is("导出作品")')
          await page.waitForSelector('[data-testid="export-work"]')
          if (process.env.CAPTURE_SCREENSHOTS === '1') {
            await page.screenshot({ animations: 'disabled', path: resolve(screenshotDir, `export-${width}-${theme}.png`) })
          }
          await page.click('[data-testid="export-work"] button:text-is("取消")')
        }
        await page.click('[data-testid="script-detail-back"]')
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.hover(firstCard)
        await page.click(more)
        await page.click('[role="menuitem"]:has-text("删除")')
        await page.waitForSelector('[data-testid="confirm-delete"]')
        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({ animations: 'disabled', path: resolve(screenshotDir, `delete-${theme}.png`) })
        }
        await page.evaluate(() => {
          document.querySelector<HTMLButtonElement>('[data-testid="confirm-delete"] button[data-modal-autofocus]')?.click()
        })
        await page.click('[data-testid="playbooks-tab-methods"]')
        await page.waitForSelector('text=悬疑谜钩子', { timeout: 10_000 })
        for (const width of [1440, 1100]) {
          await page.setViewportSize({ width, height: 900 })
          expect(await page.evaluate(() => {
            const library = document.querySelector('[data-testid="method-library-view"]')
            return library && library.scrollWidth <= library.clientWidth && library.querySelectorAll('article').length === 3
          })).toBe(true)
          expect(await page.evaluate(() => [...document.querySelectorAll('article [aria-haspopup="menu"]')].every(button => {
            const card = button.closest('article')?.getBoundingClientRect()
            const rect = button.getBoundingClientRect()
            return card && rect.left >= card.left && rect.right <= card.right && rect.bottom <= card.bottom
          }))).toBe(true)
          if (process.env.CAPTURE_SCREENSHOTS === '1') {
            await page.screenshot({ path: resolve(screenshotDir, `methods-${width}-${theme}.png`) })
          }
        }
        await page.click('button[aria-label="悬疑谜钩子的更多操作"]')
        await page.waitForSelector('[role="menuitem"]', { timeout: 5000 })
        expect(await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].every(item => {
          const rect = item.getBoundingClientRect()
          return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
        }))).toBe(true)
        await page.click('[data-testid="method-library-view"] h2')
        const libraryText = await page.evaluate(() => document.querySelector('[data-testid="method-library-view"]')?.textContent)
        expect(libraryText).toContain('内置')
        expect(libraryText).not.toContain('只读')
        await page.click('button[aria-label="查看短剧创作"]')
        await page.waitForSelector('[data-testid="method-snapshot-detail"]')
        expect(await page.evaluate(() => document.querySelector('nav button[aria-current="step"]')?.textContent)).toContain('创意诊断与受众共鸣')
        expect(await page.evaluate(() => document.querySelector('[data-testid="method-snapshot-detail"]')?.textContent)).toContain('最后产出：分集正文')
        await page.click('[data-testid="method-snapshot-detail"] nav button:has-text("分集细纲") >> nth=0')
        await page.waitForSelector('text=每次写 5 集，参考前 3 集')
        await page.click('[data-testid="method-snapshot-detail"] nav button:has-text("创意诊断与受众共鸣")')
        await page.click('[data-testid="method-snapshot-detail"] button:text-is("完整预览")')
        const previewText = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="method-snapshot-detail"] pre')].map(el => el.textContent).join('\n'))
        const firstPreview = await previewText()
        expect(firstPreview).toBeTruthy()
        await page.click('[data-testid="method-snapshot-detail"] nav button:has-text("故事原型与叙事驱动")')
        expect(await previewText()).toBeTruthy()
        expect(await previewText()).not.toBe(firstPreview)
        await page.click('[data-testid="method-snapshot-detail"] button:has-text("编辑")')
        const row = '[data-stage]:not([hidden]) [data-step]:not([hidden])'
        await page.waitForSelector(row)
        expect(await page.evaluate(() => document.querySelector('nav button[aria-current="step"]')?.textContent)).toContain('故事原型与叙事驱动')
        expect(await page.evaluate(() => document.querySelectorAll('[data-step] details[open], [role="dialog"] select').length)).toBe(0)
        for (const width of [1440, 1100]) {
          await page.setViewportSize({ width, height: 900 })
          const capture = async (state: string) => {
            if (process.env.CAPTURE_SCREENSHOTS === '1') {
              await page.screenshot({ animations: 'disabled', path: resolve(screenshotDir, `editor-${state}-${width}-${theme}.png`) })
            }
            expect(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"], details[open], [role="dialog"] fieldset')]
              .filter(el => el.scrollWidth > el.clientWidth + 1)
              .map(el => [el.className, el.clientWidth, el.scrollWidth]))).toEqual([])
          }
          await page.evaluate(() => { document.querySelector('[data-stage]:not([hidden])')?.parentElement?.scrollTo(0, 0) })
          await capture('collapsed')
          const toggle = row + ' summary:has-text("给助手的说明")'
          await page.click(toggle)
          await page.waitForSelector(row + ' textarea')
          await capture('expanded')
          await page.evaluate(() => { document.querySelector('[data-stage]:not([hidden]) [data-step]:not([hidden]) [role="group"]')?.scrollIntoView({ block: 'center' }) })
          await page.waitForSelector(row + ' button:has-text("跟随作品")')
          await capture('model')
          for (const [label, state] of [['选择', 'references'], ['添加模块', 'modules']] as const) {
            await page.click(`${row} button:text-is("${label}")`)
            await page.waitForSelector(row + ' input[type="search"]')
            await page.evaluate(() => { document.querySelector('[data-stage]:not([hidden]) [data-step]:not([hidden]) input[type="search"]')?.scrollIntoView({ block: 'center' }) })
            await capture(state)
            await page.click('[data-stage]:not([hidden]) [data-step]:not([hidden]) button:text-is("收起")')
          }
          await page.click(toggle)
        }
        await page.click('[role="dialog"] nav button:has-text("模块库")')
        await page.waitForSelector('[role="dialog"] input[aria-label="搜索模块"]')
        for (const width of [1440, 1100]) {
          await page.setViewportSize({ width, height: 900 })
          expect(await page.evaluate(() => {
            const panel = document.querySelector('[role="dialog"] fieldset:not([hidden])')
            return panel && panel.scrollWidth <= panel.clientWidth && panel.querySelectorAll('button[data-module]').length === 41
          })).toBe(true)
          if (process.env.MODULE_SCREENSHOTS) {
            await page.screenshot({ path: resolve(process.env.MODULE_SCREENSHOTS, `modules-${width}-${theme}.png`) })
          }
          await page.click('[role="dialog"] button[data-module] >> nth=0')
          await page.waitForSelector('[role="dialog"] [aria-label="模块名称"]')
          if (process.env.MODULE_SCREENSHOTS) {
            await page.screenshot({ path: resolve(process.env.MODULE_SCREENSHOTS, `detail-${width}-${theme}.png`) })
          }
          await page.click('button:text-is("返回模块库")')
          await page.click('[role="dialog"] nav button[draggable] >> nth=0')
          await page.click(row + ' button:text-is("预览")')
          await page.waitForSelector(row + ' summary:has-text("受众心理画像分类器")')
          await page.evaluate(() => { document.querySelector('[data-stage]:not([hidden]) [data-step]:not([hidden])')?.scrollIntoView({ block: 'start' }) })
          expect(await page.evaluate(() => {
            const name = document.querySelector('[data-stage]:not([hidden]) [data-step]:not([hidden]) button[title="受众心理画像分类器"]')
            return name && name.clientWidth > 0 && name.scrollWidth <= name.clientWidth
          })).toBe(true)
          if (process.env.MODULE_SCREENSHOTS) {
            await page.screenshot({ path: resolve(process.env.MODULE_SCREENSHOTS, `preview-${width}-${theme}.png`) })
          }
          const rules = row + ' details:has(> summary:has-text("系统规则"))'
          await page.click(rules + ' > summary')
          await page.waitForSelector(rules + '[open] pre')
          await page.click(rules + ' > summary')
          await page.click(row + ' button:text-is("预览")')
          await page.click('[role="dialog"] nav button:has-text("模块库")')
        }
        await page.click('nav button:has-text("分集正文") >> nth=0')
        await page.click(row + ' button[aria-label^="集数范围"]')
        await page.click('[role="menuitem"]:has-text("后续集交付稿 (2)")')
        await page.waitForSelector(row + ' button[aria-label^="集数范围"][data-value="2"]')
        await page.click('[data-stage]:visible button:text-is("添加步骤")')
        await page.click('[role="dialog"] button:text-is("改写")')
        await page.click('[role="dialog"] button:has-text("请选择之前的稿件")')
        await page.click('[role="menuitem"]:has-text("1.1 · 梗概")')
        await page.click('[role="dialog"][aria-label="这一步要做什么？"] button:text-is("添加步骤")')
        expect(await page.evaluate(() => document.querySelectorAll('[data-stage]:not([hidden]) [data-step]').length)).toBe(7)
        expect(pageErrors).toEqual([])
        expect(await page.evaluate(() => {
          document.body.toggleAttribute('data-ds-dark-theme')
          return getComputedStyle(document.body).backgroundColor
        })).not.toBe(background)
        await page.close?.()
      } finally {
        await browser.close()
      }
    } finally {
      await server.close()
    }
  }, 60_000)
})
