/** 参照 mina revision-sync.integration.test.ts 的上游改稿与原位重做用例。 */
import { resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { newCanvasId, uuidv7, type CanvasId } from '@hua/ids'
import type { DocumentScope } from '@hua/documents'
import type { Position, RequestId, ScriptId } from '@hua/playbooks'
import { chromium } from 'playwright'
import { build } from 'vite'
import paths from 'vite-tsconfig-paths'
import { expect, it, vi } from 'vitest'
import { host } from '../../../packages/agent/tool-playbooks/tests/fixture.ts'
import { draft, plan, studio } from './host.mts'

async function review(env: ReturnType<typeof studio>, target: { canvasId: CanvasId; position: Position; scriptId: ScriptId; scope: DocumentScope }) {
  const { runner, chains, documents } = env
  const root = resolve(import.meta.dirname, '../../../packages/client/ui-playbooks')
  const bundle = await build({
    configFile: false, define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error', plugins: [paths({ projects: ['./tsconfig.base.json'] })],
    resolve: { alias: { react: resolve(root, 'node_modules/react'), 'react-dom': resolve(root, 'node_modules/react-dom') } },
    build: {
      write: false, rolldownOptions: { output: { codeSplitting: false } },
      lib: { entry: resolve(import.meta.dirname, 'workspace.mjs'), formats: ['es'], fileName: 'workbench' },
    },
  })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => console.error(error.message))
    const actions = {
      listCanvases: () => [{ id: target.canvasId, title: '雾港', sessionId: 'writing' }],
      listScripts: runner.list, readScript: runner.read, decide: runner.decide, reconcile: runner.reconcile,
      estimate: runner.estimate, run: runner.run, handoff: runner.handoff,
      readDraft: (id: Parameters<typeof documents.read>[0], version: number) => documents.read(id, { version }),
      draftStaleness: documents.staleness, draftHistory: documents.history,
      readChainOutcome: (_: string, id: Parameters<typeof chains.get>[0]) => chains.outcome(id),
      snapshot: (id: Parameters<typeof chains.get>[0]) => ({ run: chains.get(id), outcome: chains.outcome(id) }),
    }
    for (const [key, action] of Object.entries(actions)) await page.exposeFunction(key, action)
    await page.setContent('<style>body{margin:0}main{height:100vh}</style><main></main>')
    await page.evaluate(value => { Object.assign(window, { target: value }) }, target)
    for (const result of [bundle].flat()) {
      if (!('output' in result)) throw new Error('意外进入监听模式')
      for (const item of result.output) {
        if (item.type === 'asset' && item.fileName.endsWith('.css')) await page.addStyleTag({ content: String(item.source) })
        if (item.type === 'chunk') await page.addScriptTag({ type: 'module', content: item.code })
      }
    }
    const bar = page.getByRole('toolbar').and(page.locator('[data-action="confirm"]'))
    const adopt = bar.getByTestId('writing-primary')
    await adopt.waitFor().catch(async error => { console.error(await page.locator('body').innerText()); throw error })
    await bar.getByRole('button', { name: '导出作品' }).focus()
    await page.keyboard.press('Tab')
    expect(await adopt.evaluate(el => el === document.activeElement)).toBe(true)
    const box = await adopt.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    await page.keyboard.press('Enter')
    await adopt.waitFor({ state: 'detached' })
  } finally { await browser.close() }
}

it('首集键盘采纳，Agent 续写，改第二集后按承接关系重做并从备份交接', async () => {
  const { ctx, scope, canvasId, service, invoke } = await host()
  const env = studio(scope)
  const { runner, documents, database, execute } = env
  // 将工具夹具注册的服务接到与工作台相同的持久实现。
  Object.assign(service, runner)
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const { id: scriptId } = env.create()
  const read = (position: Position) => runner.read(scriptId, position)
  const edit = () => ({ scriptId, expectedRevision: runner.read(scriptId).revision })
  const args = (position: Position) => ({ ...edit(), position, requestId: uuidv7() })
  async function agent(position: Position) {
    const request = args(position)
    expect(await invoke('run', request)).toMatchObject({ isError: false })
    const runId = read(position).activeRun!.id
    await vi.waitFor(async () => {
      expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
    })
    expect(await invoke('decide', { ...edit(), runId, action: 'adopt' })).toMatchObject({ isError: false })
    return read(position).checkpoints.at(-1)!
  }
  function amend(position: Position, content: string) {
    const { documentId, version } = read(position).checkpoints.at(-1)!
    const saved = documents.save(documentId, content, { expectedVersion: version, author: 'person' })
    return runner.amend({ ...edit(), ...position }, { documentId, version: saved.version })
  }
  for (const position of [plan(1), draft(1)]) {
    const step = { ...edit(), ...position }
    const run = runner.run(step, runner.estimate(step).id, brandString<RequestId>(uuidv7()))
    await vi.waitFor(() => expect(runner.reconcile(run.id).state).toBe('awaiting_checkpoint'))
    if (position.stepId === draft(1).stepId) await review(env, { canvasId, scope, scriptId, position })
    else runner.decide(edit(), run.id, 'adopt')
    expect(read(position).checkpoints).toHaveLength(1)
  }
  amend(draft(1), '林岚在雾港接下密信。')
  const first = runner.handoff(scriptId, 1)
  expect(first.version).toBe(2)
  approval.mockResolvedValueOnce('rejected')
  const before = edit()
  expect(await invoke('episode_count', { ...before, count: 1 })).toMatchObject({ isError: true })
  expect(approval.mock.calls.at(-1)?.[0].reason).toContain('第 2 至 3 集')
  expect(runner.read(scriptId).episodeCount).toBe(3)
  expect(edit()).toEqual(before)
  expect(execute).toHaveBeenCalledTimes(2)
  const outline = await agent(plan(2))
  const second = await agent(draft(2))
  expect(second.inputs).toEqual(expect.arrayContaining([expect.objectContaining(first), expect.objectContaining({ checkpointId: outline.id })]))
  amend(draft(2), '渡船失联。')
  amend(draft(2), '林岚在栈桥破译暗号。')
  await agent(plan(3))
  const third = await agent(draft(3))
  expect(third.inputs).toContainEqual(expect.objectContaining({ documentId: second.documentId, version: 3 }))
  amend(plan(2), '船灯暗号来自卧底。')
  expect(runner.handoff(scriptId, 1)).toEqual(first)
  for (const episode of [2, 3]) {
    expect(read(draft(episode)).changes).toContainEqual(expect.objectContaining({ documentId: outline.documentId, version: 1, currentVersion: 2 }))
    expect(() => runner.handoff(scriptId, episode)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  }
  const redo = await agent(draft(2))
  expect(redo).toMatchObject({ documentId: second.documentId, version: 4 })
  expect(redo.inputs).toContainEqual(expect.objectContaining({ documentId: outline.documentId, version: 2 }))
  expect(read(draft(3)).changes).toContainEqual(expect.objectContaining({ documentId: second.documentId, version: 3, currentVersion: 4 }))
  const ref = { documentId: second.documentId, version: 4 }
  const end = await agent(draft(3))
  expect(end).toMatchObject({ documentId: third.documentId, version: 2 })
  expect(end.inputs).toContainEqual(expect.objectContaining(ref))
  expect(execute).toHaveBeenCalledTimes(8)

  const restored = studio(scope)
  const file = database.backup()
  restored.database.transaction(db => {
    db.run('ATTACH DATABASE ? AS saved', [file])
    for (const table of ['documents', 'document_versions', 'script_methods', 'scripts', 'script_checkpoints']) {
      db.exec(`INSERT INTO ${table} SELECT * FROM saved.${table}`)
    }
  })
  for (const episode of [1, 2, 3]) {
    for (const position of [plan(episode), draft(episode)]) {
      const view = restored.runner.read(scriptId, position)
      expect(view.activeRun).toBeNull()
      expect(view.changes).toEqual([])
      expect(view.checkpoints).toEqual(read(position).checkpoints.map(cp => {
        if (cp.kind !== 'adopt') return cp
        const { runId: _, ...saved } = cp
        return saved
      }))
    }
    expect(restored.runner.handoff(scriptId, episode)).toEqual(runner.handoff(scriptId, episode))
  }
  const script = restored.runner.handoff(scriptId, 2)
  expect(script).toEqual(ref)
  expect(restored.documents.read(script.documentId, { version: 3 }).content).toBe('林岚在栈桥破译暗号。')
  expect(restored.documents.read(script.documentId, { version: 4 }).content).toBe('雾港密信 · 第7稿')
  restored.chains.estimate({ scope, chain: 'storyboard', locale: 'zh-Hans', idempotencyKey: 'ep2',
    intent: { script, assets: {}, target: { kind: 'create', title: '第二集分镜' } } })
  expect(restored.execute).not.toHaveBeenCalled()
  expect(execute).toHaveBeenCalledTimes(8)
})

it('取消运行后重查不生成检查点，作品仍可从原位置继续', async () => {
  const { create, runner } = studio({ kind: 'canvas', id: newCanvasId() })
  const work = create()
  const step = { scriptId: work.id, expectedRevision: work.revision, ...work.focus }
  const run = runner.run(step, runner.estimate(step).id, brandString<RequestId>(uuidv7()))
  expect(runner.cancel(run.id).state).toBe('cancelled')
  await vi.waitFor(() => expect(runner.reconcile(run.id).state).toBe('cancelled'))
  expect(runner.read(work.id)).toMatchObject({
    revision: work.revision, focus: work.focus, activeRun: null, checkpoints: [], actions: ['estimate'],
  })
})
