import { expect, test, type Page } from '@playwright/test'
import { identityFinding as deliveryFinding } from '../apps/web/src/test-harnesses/editor/validation-fixture'
import { toolbarChecks } from '../apps/web/src/test-harnesses/editor/toolbar-fixture'

const initial = '## 第一节 [sec_first]\n\n甲乙丙丁\n\n## 第二节 [sec_second]\n\n第二节正文'
const proposed = initial.replace('甲乙丙丁', '当前稿件')
const now = '2026-09-06T00:00:00.000Z'

async function setup(page: Page, stale = true, valid = true, options: { identity?: boolean; preflight?: boolean; attempts?: number; error?: boolean } = {}) {
  let state: typeof toolbarChecks = { ...structuredClone(toolbarChecks), stale, stageRun: { ...toolbarChecks.stageRun, stateRevision: 9,
    pendingStepRunId: 'step-editor', pauseReason: 'human_checkpoint' as const,
    allowedActions: ['edit', 'revalidate', ...(!stale ? ['confirm'] : [])] } }
  if (options.identity) {
    state.current = { id: 'validation-editor', accountId: 'account', stageRunId: state.stageRun.id, stepRunId: 'step-editor', configId: 'config-editor', mode: 'active',
      inputSnapshot: { documents: [], facts: {}, step: 1, when: options.preflight ? 'before_consume' : 'after_write', targets: [] },
      inputHash: 'draft-fixture', results: [{ ...deliveryFinding, ...(options.error ? { status: 'error' as const, errorKind: 'dependency' as const } : {}) }],
      decision: { action: 'needs_edit', findingIds: [deliveryFinding.checkId], reason: 'required_validation' }, createdAt: now }
    state.stageRun.allowedActions = ['edit', 'revalidate', ...(!stale ? [] : [])]
    state.stageRun.pauseReason = 'required_validation'
    state.round!.attemptsUsed = options.attempts ?? 3
    if (options.preflight) { delete state.stageRun.pendingStepRunId; state.round!.attemptsUsed = 0 }
  }
  let proposal = { id: 'proposal-editor', accountId: 'account', documentId: 'doc-editor', baseVersion: 1, proposedContent: proposed,
    status: 'pending', decisions: {} as Record<string, string>, sourceStepRunId: 'step-editor', createdAt: now, updatedAt: now }
  const calls: { path: string; payload: any }[] = []
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname, method = route.request().method()
    if (method !== 'GET') calls.push({ path, payload: route.request().postDataJSON() })
    if (path.endsWith('/checks/revalidate')) {
      state = { ...state, stale: false, stageRun: { ...state.stageRun, stateRevision: 10,
        pauseReason: (valid ? 'human_checkpoint' : 'required_validation') as 'human_checkpoint', allowedActions: valid ? ['confirm', 'revalidate'] : ['revalidate', ...(options.identity ? [] : [])] } }
      return route.fulfill({ json: state })
    }
    if (path.endsWith('/checks')) return route.fulfill({ json: state })
    if (path.endsWith('/advance')) return route.fulfill({ json: { item: { ...state.stageRun, step: 2, status: 'running', stateRevision: 11 } } })
    if (path.endsWith('/draft')) {
      proposal = { ...proposal, proposedContent: route.request().postDataJSON().content, updatedAt: '2026-09-06T00:00:01.000Z' }
      state = { ...state, stale: true, stageRun: { ...state.stageRun, allowedActions: ['edit', 'revalidate'] } }
      return route.fulfill({ json: { item: proposal } })
    }
    if (path.endsWith('/decisions')) {
      proposal = { ...proposal, decisions: route.request().postDataJSON().decisions }
      state = { ...state, stale: true, stageRun: { ...state.stageRun, allowedActions: ['edit', 'revalidate'] } }
      return route.fulfill({ json: { item: proposal } })
    }
    if (path.endsWith('/proposals/proposal-editor')) return route.fulfill({ json: { item: proposal } })
    if (path.endsWith('/proposals/proposal-history')) return route.fulfill({ json: { item: { ...proposal, id: 'proposal-history', status: 'rejected', sourceStepRunId: 'step-old' } } })
    if (path.endsWith('/versions/1')) return route.fulfill({ json: { item: { id: 'version-editor', documentId: 'doc-editor', version: 1, content: initial,
      actorType: 'human', changeKind: 'created', authoredAt: now } } })

    return route.fulfill({ json: { items: [] } })
  })
  await page.goto(`/src/test-harnesses/editor/index.html?checkpoint${options.identity ? '&violations' : ''}`)
  await expect(page.locator('[data-slate-editor]')).toBeVisible()
  await expect(page.locator('[data-slate-editor]')).toContainText('当前稿件')
  return { calls }
}

for (const valid of [true, false]) test(`changed checkpoint checks once and only advances when ready: valid=${valid}`, async ({ page }) => {
  const { calls } = await setup(page, true, valid)
  const bar = page.getByRole('toolbar', { name: 'Stage toolbar' })
  await expect(bar).toContainText('The draft changed')
  await expect(bar).not.toContainText('Ready for your confirmation')
  await bar.getByRole('button', { name: /Check, then .*Archetype/ }).click()
  await expect.poll(() => calls.length).toBe(valid ? 2 : 1)
  expect(calls[0]).toMatchObject({ path: '/api/scripts/script-editor/stages/1/checks/revalidate', payload: { expectedStateRevision: 9 } })
  if (valid) {
    expect(calls[1]).toMatchObject({ path: '/api/scripts/script-editor/stages/1/advance', payload: { decision: 'confirm', expectedStateRevision: 10, expectedPendingStepRunId: 'step-editor' } })
    await expect(page.getByTestId('confirmed')).toHaveText('true')
  } else {
    await expect(bar).toContainText('Complete and save the document for this step.')
    await expect(bar.getByRole('button', { name: /Confirm.*Archetype/ })).toBeDisabled()
    await expect(page.getByTestId('confirmed')).toHaveText('false')
  }
  expect(calls.some((call) => call.path.endsWith('/decisions'))).toBe(false)
})

test('proposal autosave refreshes stale checks without reloading the page', async ({ page }) => {
  const { calls } = await setup(page, false)
  const bar = page.getByRole('toolbar', { name: 'Stage toolbar' })
  await expect(bar.getByRole('button', { name: /Confirm.*Archetype/ })).toBeEnabled()
  await page.locator('[data-slate-editor]').focus()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n手改 @@ 自由标记')
  await expect.poll(() => calls.some((call) => call.path.endsWith('/draft'))).toBe(true)
  await expect(bar).toContainText('The draft changed')
  await expect(bar.getByRole('button', { name: /Check, then .*Archetype/ })).toBeEnabled()
})

test('the change view keeps inserted and deleted lines readable in the dark theme', async ({ page }) => {
  await setup(page, false)
  await page.getByRole('button', { name: 'Current output', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('当前稿件')
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  // Both sides of a change read in the theme's ink; the tint and edge carry insert or delete.
  for (const text of ['当前稿件', '甲乙丙丁']) {
    await expect(dialog.getByText(text, { exact: true }).first()).toHaveCSS('color', 'rgb(246, 245, 244)')
  }
  await dialog.screenshot({ path: 'temp/dark-theme/diff-changes.png' })
})

test('diff is read-only and never mutates the saved manuscript or its adoption choices', async ({ page }) => {
  const { calls } = await setup(page, false)
  await page.getByRole('button', { name: 'Current output', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Viewing does not change current text')
  await expect(dialog.getByRole('button', { name: /Keep|Exclude|Accept|Reject/ })).toHaveCount(0)
  await expect(dialog).toContainText('当前稿件')
  await dialog.getByRole('button', { name: 'Full text', exact: true }).click()
  await expect(dialog.getByRole('heading', { level: 2, name: '第一节 [sec_first]' })).toBeVisible()
  await expect(dialog.locator('[contenteditable="true"]')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Edit \/ Preview|AI review/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Back to workbench', exact: true }).click()
  await expect(page.getByRole('toolbar', { name: 'Stage toolbar' }).getByRole('button', { name: /Confirm.*Archetype/ })).toBeEnabled()
  await page.getByRole('button', { name: 'Historical output', exact: true }).click()
  await expect(dialog.getByRole('button', { name: /Keep|Exclude|Accept|Reject/ })).toHaveCount(0)
  expect(calls).toEqual([])
})

test('missing delivery has no ignore button and cannot be confirmed', async ({ page }) => {
  const { calls } = await setup(page, false, false, { identity: true })
  await expect(page.getByRole('button', { name: 'Review incomplete step document' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Ignore checks|Ignore this finding/ })).toHaveCount(0)
  await expect(page.getByRole('toolbar', { name: 'Stage toolbar' }).getByRole('button', { name: /Confirm.*Archetype/ })).toBeDisabled()
  expect(calls).toHaveLength(0)
})

async function runtime(page: Page, alreadyRunning = false, checksFailure = false) {
  let phase: 'ready' | 'running' | 'finished' = alreadyRunning ? 'running' : 'ready'
  let release: (() => void) | undefined, failedChecks = 0, stepsReads = 0
  const writes: { path: string; payload: any }[] = []
  const run = () => ({ ...toolbarChecks.stageRun, stateRevision: phase === 'finished' ? 3 : 2,
    status: phase === 'finished' ? 'awaiting_checkpoint' : 'running',
    pendingStepRunId: phase === 'finished' ? 'step-editor' : undefined,
    allowedActions: phase === 'finished' ? ['edit', 'confirm', 'revalidate'] : [],
    pauseReason: phase === 'finished' ? 'human_checkpoint' : undefined })
  const step = () => ({ id: 'step-editor', accountId: 'account', stageRunId: 'run-editor', stage: 1, step: 1,
    cursorFrom: 0, cursorTo: 0, attempt: 0, status: phase === 'finished' ? 'succeeded' : 'running',
    moduleKeys: ['M01'], moduleFingerprints: {}, violations: [], startedAt: now, ...(phase === 'finished' ? { finishedAt: now } : {}) })
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'en'))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname, method = route.request().method()
    if (method !== 'GET') writes.push({ path, payload: route.request().postDataJSON() })
    if (method === 'POST' && path.endsWith('/stages/1/steps')) {
      phase = 'running'
      await new Promise<void>(resolve => { release = resolve })
      phase = 'finished'
      return route.fulfill({ json: { stageRun: run(), generation: { report: { title: '本步已完成', sections: [] }, patches: [] } } })
    }
    if (path.endsWith('/checks')) {
      if (phase === 'finished' && checksFailure && failedChecks++ === 0) return route.fulfill({ status: 503, json: { message: 'Temporary read failure' } })
      return route.fulfill({ json: { ...toolbarChecks, stale: false, stageRun: run() } })
    }
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: {
      script: { id: 'script-editor', accountId: 'account', title: '测试作品', locale: 'en', batchSize: 5, totalEpisodes: 10,
        status: 'drafting', createdAt: now, updatedAt: now },
      stages: [1, 2].map(stage => ({ stage, title: `Stage ${stage}`, status: stage === 1 ? run().status : 'idle', step: 1, totalSteps: 5,
        steps: [{ no: 1, title: 'Audience' }, { no: 2, title: 'Archetype' }] })),
      episodes: [], documents: [], activeRun: run(),
    } } })
    if (path.endsWith('/steps')) {
      if (alreadyRunning && stepsReads++ === 0) return route.fulfill({ status: 503, json: { message: 'Temporary step read failure' } })
      return route.fulfill({ json: { items: phase === 'ready' ? [] : [step()] } })
    }
    if (path.endsWith('/advance')) return route.fulfill({ json: { item: { ...run(), step: 2, stateRevision: 4, status: 'running' } } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/editor/index.html?runtime')
  await expect(page.locator('[data-slate-editor]')).toBeVisible()
  return { writes, ready: () => Boolean(release), finish: () => { phase = 'finished'; release?.() } }
}

for (const alreadyRunning of [false, true]) test(`completion enables the next step without reload or live events: resumed=${alreadyRunning}`, async ({ page }) => {
  const state = await runtime(page, alreadyRunning, true)
  const toolbar = page.getByRole('toolbar', { name: 'Stage toolbar' })
  if (!alreadyRunning) {
    await toolbar.getByRole('button', { name: /Run.*Audience/ }).click()
    await expect.poll(state.ready).toBe(true)
  }
  await expect(toolbar.getByRole('button', { name: alreadyRunning ? /Run: Audience/ : /Running.*Audience/ })).toBeDisabled()
  await expect(page.locator('[data-slate-editor]')).toHaveAttribute('contenteditable', 'false')
  state.finish()
  const next = toolbar.getByRole('button', { name: /Confirm.*Archetype/ })
  await expect(next).toBeEnabled({ timeout: 10_000 })
  await expect(page.locator('[data-slate-editor]')).toHaveAttribute('contenteditable', 'true')
  await next.click()
  await expect(page.getByTestId('confirmed')).toHaveText('true')
  expect(state.writes.filter(item => item.path.endsWith('/steps'))).toHaveLength(alreadyRunning ? 0 : 1)
  expect(state.writes.find(item => item.path.endsWith('/advance'))?.payload).toMatchObject({
    expectedStateRevision: 3, expectedPendingStepRunId: 'step-editor', decision: 'confirm',
  })
})
