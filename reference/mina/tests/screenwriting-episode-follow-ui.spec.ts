import { expect, test, type Page } from '@playwright/test'
import { scriptDocumentBodyId, scriptDocumentSummaries } from './helpers/script-document-summaries'

const now = '2026-11-12T00:00:00.000Z'
const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }

async function signIn(page: Page) {
  await page.addInitScript(value => { localStorage.setItem('mina.auth.session', JSON.stringify(value)); localStorage.setItem('mina.locale', 'en') }, auth)
  await page.routeWebSocket(() => true, () => {})
}

test('the final step’s adopted text stays in the panel after confirming, without a reload', async ({ page }) => {
  const scriptId = 'final-step-refresh'
  await signIn(page)
  const titles = ['Diagnosis', 'Protagonist', 'Complete synopsis']
  let adopted = false
  const documents = titles.map((title, index) => ({ id: `document-${index + 1}`, accountId: 'account', scriptId, title,
    docType: index === 2 ? 'synopsis_package' : 'step_result', ownerStage: 1, ownerStepId: `step-${index + 1}`,
    content: index === 2 ? '' : `${title} result.`, version: index === 2 ? 1 : 2, contentFormat: 'freeform', actorType: 'ai', changeKind: 'ai', createdAt: now, updatedAt: now })) as Array<Record<string, unknown> & { id: string; content: string; version: number }>
  const final = documents[2]!
  const run = () => ({ id: 'stage-1', accountId: 'account', scriptId, stage: 1, step: 3, attempt: 0, stateRevision: adopted ? 8 : 7, updatedAt: now,
    status: adopted ? 'stage_done' : 'awaiting_checkpoint', ...(adopted ? {} : { pendingStepRunId: 'final-step', pauseReason: 'human_checkpoint', allowedActions: ['edit', 'revise', 'confirm'] }) })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path.startsWith('/api/user-activity/')) return route.fulfill({ status: 204 })
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: {
      script: { id: scriptId, accountId: 'account', title: 'Final step', locale: 'en', initialInput: 'A story.', status: 'drafting', createdAt: now, updatedAt: now },
      episodes: [], documents: scriptDocumentSummaries(documents), ...(adopted ? {} : { activeRun: run() }),
      stages: [{ ...run(), title: 'Synopsis', totalSteps: 3, docTypes: ['synopsis_package'],
        steps: titles.map((title, index) => ({ id: `step-${index + 1}`, no: index + 1, title, outputDocTypes: [index === 2 ? 'synopsis_package' : 'step_result'], outputDocumentIds: [`document-${index + 1}`] })) }],
    } } })
    if (path.endsWith('/documents')) return route.fulfill({ json: { items: scriptDocumentSummaries(documents) } })
    const bodyId = scriptDocumentBodyId(request.method(), path)
    if (bodyId) {
      // The adopted body arrives a round trip after the draft has already left the panel.
      if (bodyId === final.id && adopted) await new Promise(resolve => setTimeout(resolve, 600))
      return route.fulfill({ json: { item: documents.find(item => item.id === bodyId) } })
    }
    if (path.includes('/checks')) return route.fulfill({ json: { stageRun: run(), current: null, config: null, round: null, stale: false } })
    if (path.endsWith('/steps/final-step/outputs')) return route.fulfill({ json: { items: [{ id: 'output', stepRunId: 'final-step', documentId: final.id,
      sectionId: 'sec_body', mode: 'transform', proposalId: 'final-proposal', status: adopted ? 'applied' : 'pending', ...(adopted ? { appliedVersion: 2 } : {}) }] } })
    if (path.endsWith('/steps')) return route.fulfill({ json: { items: [{ id: 'final-step', accountId: 'account', stageRunId: 'stage-1', stage: 1, step: 3, cursorFrom: 0, cursorTo: 0,
      attempt: 0, status: 'succeeded', moduleKeys: [], moduleFingerprints: {}, violations: [], startedAt: now, finishedAt: now, detailsVisible: false }] } })
    if (path.endsWith('/proposals/final-proposal')) return route.fulfill({ json: { item: { id: 'final-proposal', accountId: 'account', documentId: final.id, baseVersion: 1,
      proposedContent: 'The complete synopsis the final step wrote.', status: adopted ? 'applied' : 'pending', decisions: {}, ...(adopted ? { appliedVersion: 2 } : {}), createdAt: now, updatedAt: now } } })
    if (request.method() === 'POST' && path.endsWith('/stages/1/advance')) {
      adopted = true
      Object.assign(final, { content: 'The complete synopsis the final step wrote.', version: 2, finalizedVersion: 2 })
      return route.fulfill({ json: { item: run() } })
    }
    return route.fulfill({ json: { items: [] } })
  })

  await page.goto(`/script/${scriptId}?stage=stage_1`)
  const editor = page.locator('[data-slate-editor]')
  await expect(editor).toContainText('The complete synopsis the final step wrote.')
  await page.getByRole('button', { name: /Confirm and finish/ }).click()
  await expect.poll(() => adopted).toBe(true)
  // The stage is done and the panel still shows the same document, now at its adopted version.
  await expect(page.getByRole('button', { name: /Confirm and finish/ })).toHaveCount(0)
  await page.waitForTimeout(1_200)
  await expect(editor).toContainText('The complete synopsis the final step wrote.')
  expect(errors).toEqual([])
})

for (const mobile of [false, true]) test(`a following stage stops at the episode its outline has not reached and offers both ways on: mobile=${mobile}`, async ({ page }, testInfo) => {
  const scriptId = 'episode-follow'
  await signIn(page)
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 960 })
  const episodes = [1, 2, 3, 4, 5, 6].map(number => ({ id: `ep${number}`, scriptId, accountId: 'account', number, title: `Episode ${number}`, createdAt: now, updatedAt: now }))
  const document = (docType: string, episode: number, stage: number, adopted: boolean) => ({ id: `${docType}-${episode}`, accountId: 'account', scriptId, episodeId: `ep${episode}`,
    title: `${docType === 'episode_beatsheet' ? 'Outline' : 'Script'} · Episode ${episode}`, docType, ownerStage: stage, ownerStepId: `step-${stage}`,
    content: adopted ? `${docType} ${episode} adopted text.` : '', version: adopted ? 2 : 1, ...(adopted ? { finalizedVersion: 2 } : {}),
    contentFormat: 'freeform', actorType: 'ai', changeKind: 'ai', createdAt: now, updatedAt: now })
  const documents = [...episodes.map(episode => document('episode_beatsheet', episode.number, 3, episode.number <= 3)),
    ...episodes.map(episode => document('episode_screenplay', episode.number, 4, episode.number <= 3))]
  const outlineRun = { id: 'stage-3', accountId: 'account', scriptId, stage: 3, step: 1, cursorFrom: 6, cursorTo: 6, attempt: 0, status: 'running', stateRevision: 4, updatedAt: now }
  const scriptRun = { id: 'stage-4', accountId: 'account', scriptId, stage: 4, step: 1, cursorFrom: 4, cursorTo: 4, attempt: 0, status: 'running', stateRevision: 9, updatedAt: now }
  const runs: unknown[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path.startsWith('/api/user-activity/')) return route.fulfill({ status: 204 })
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: {
      script: { id: scriptId, accountId: 'account', title: 'Side by side', locale: 'en', totalEpisodes: 6, status: 'drafting', createdAt: now, updatedAt: now },
      episodes, documents: scriptDocumentSummaries(documents), activeRun: scriptRun,
      stages: [{ ...outlineRun, title: 'Episode outlines', batchSize: 1, totalSteps: 1, docTypes: ['episode_beatsheet'],
        steps: [{ id: 'step-3', no: 1, title: 'Episode outlines', outputDocTypes: ['episode_beatsheet'], outputDocumentIds: documents.filter(item => item.docType === 'episode_beatsheet').map(item => item.id) }] },
      { ...scriptRun, title: 'Episode scripts', batchSize: 1, totalSteps: 1, docTypes: ['episode_screenplay'], follows: 3, upstreamPending: [4],
        steps: [{ id: 'step-4', no: 1, title: 'Episode scripts', outputDocTypes: ['episode_screenplay'], outputDocumentIds: documents.filter(item => item.docType === 'episode_screenplay').map(item => item.id) }] }],
    } } })
    if (path.endsWith('/documents')) return route.fulfill({ json: { items: scriptDocumentSummaries(documents) } })
    const bodyId = scriptDocumentBodyId(request.method(), path)
    if (bodyId) return route.fulfill({ json: { item: documents.find(item => item.id === bodyId) } })
    if (path.includes('/stages/4/checks')) return route.fulfill({ json: { stageRun: scriptRun, current: null, config: null, round: null, stale: false } })
    if (path.includes('/stages/3/checks')) return route.fulfill({ json: { stageRun: outlineRun, current: null, config: null, round: null, stale: false } })
    if (request.method() === 'POST' && path.endsWith('/stages/4/steps')) {
      runs.push(request.postDataJSON())
      return route.fulfill({ status: 503, json: { error: { code: 'TEST_STOP', message: 'Stopped by the fixture.' } } })
    }
    return route.fulfill({ json: { items: [] } })
  })

  await page.goto(`/script/${scriptId}?stage=stage_4&ep=4`)
  await expect(page.getByText('Episode 4 has no adopted “Episode outlines” yet.')).toBeVisible()
  // The usual run button gives way to the two choices.
  await expect(page.getByRole('button', { name: /^Run/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Writing range and progress', exact: true }).click()
  await expect(page.getByText('Ready through episode 3')).toBeVisible()
  await expect(page.getByRole('button', { name: '5', exact: true })).toHaveAttribute('title', /Waiting for “Episode outlines”/)
  await page.keyboard.press('Escape')
  await page.screenshot({ path: testInfo.outputPath('episode-follow-boundary.png') })

  await page.getByRole('button', { name: 'Write without it', exact: true }).click()
  await expect.poll(() => runs.length).toBe(1)
  expect(runs[0]).toMatchObject({ proceedWithoutUpstream: true })

  await page.getByRole('button', { name: 'Go to Episode outlines', exact: true }).click()
  await expect(page).toHaveURL(/stage=stage_3/)
  await expect(page).toHaveURL(/ep=4/)
  expect(errors).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
