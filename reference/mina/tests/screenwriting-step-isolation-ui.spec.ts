import { expect, test } from '@playwright/test'
import { fulfillCheckpointFixture } from './helpers/checkpoint-fixture'
import { scriptDocumentBodyId, scriptDocumentSummaries } from './helpers/script-document-summaries'

for (const mobile of [false, true]) test(`the workbench opens its own step text and keeps earlier results independent: mobile=${mobile}`, async ({ page }, testInfo) => {
  const now = '2026-09-23T00:00:00.000Z', scriptId = 'isolated-workbench'
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(value => { localStorage.setItem('mina.auth.session', JSON.stringify(value)); localStorage.setItem('mina.locale', 'en') }, auth)
  await page.routeWebSocket(url => url.pathname.includes(`/scripts/${scriptId}/events`), () => {})
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 960 })
  const run = { id: 'run-1', accountId: 'account', scriptId, stage: 1, step: 2, attempt: 0, status: 'awaiting_checkpoint', stateRevision: 3, updatedAt: now }
  const titles = ['Creative diagnosis', 'Character and conflict', 'Synopsis integration']
  const documents = titles.map((title, index) => ({ id: `document-${index + 1}`, accountId: 'account', scriptId, title,
    docType: index === 2 ? 'synopsis_package' : 'step_result', ownerStage: 1, ownerStepId: `stable-${index + 1}`,
    content: index === 0 ? 'The original diagnosis stays unchanged.' : index === 1 ? 'This step owns the character plan.' : '',
    version: 2, contentFormat: 'freeform', actorType: 'human', changeKind: 'manual', createdAt: now, updatedAt: now }))
  const saves: Array<{ path: string; content: string }> = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: {
      script: { id: scriptId, accountId: 'account', title: 'Independent steps', locale: 'en', initialInput: 'A story.', batchSize: 5, totalEpisodes: 1, status: 'drafting', createdAt: now, updatedAt: now },
      // Preparation documents remain global even when episodes already exist.
      episodes: [{ id: 'episode-1', scriptId, accountId: 'account', number: 1, title: 'Episode 1', createdAt: now, updatedAt: now }], documents: scriptDocumentSummaries(documents),
      stages: [{ ...run, title: 'Synopsis', totalSteps: 3, docTypes: ['synopsis_package'],
        steps: titles.map((title, index) => ({ id: `stable-${index + 1}`, no: index + 1, title, outputDocTypes: [index === 2 ? 'synopsis_package' : 'step_result'], outputDocumentIds: [`document-${index + 1}`] })) },
        ...[3, 4].map(stage => ({ ...run, stage, step: 1, status: 'idle', title: stage === 3 ? 'Episode outlines' : 'Episode scripts', docTypes: [stage === 3 ? 'episode_beatsheet' : 'episode_screenplay'], batchSize: stage === 3 ? 5 : 1, totalSteps: 1, steps: [{ no: 1, title: 'Stage result' }] })),
      ],
    } } })
    if (path.endsWith('/documents')) return route.fulfill({ json: { items: scriptDocumentSummaries(documents) } })
    const bodyId = scriptDocumentBodyId(route.request().method(), path)
    if (bodyId) return route.fulfill({ json: { item: documents.find(item => item.id === bodyId) } })
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: run, current: null, config: null, round: null, stale: false } })
    if (route.request().method() === 'PUT' && path.includes('/script-documents/')) {
      const payload = route.request().postDataJSON(), document = documents.find(item => path.endsWith(`/${item.id}`))!
      saves.push({ path, content: payload.content }); Object.assign(document, { content: payload.content, version: document.version + 1 })
      return route.fulfill({ json: { item: document } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto(`/script/${scriptId}?stage=stage_1`)
  const editor = page.locator('[data-slate-editor]')
  await expect(editor).toContainText('This step owns the character plan.')
  await expect(editor).toHaveAttribute('contenteditable', 'true')
  await editor.focus(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' A local revision.')
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0]!.path).toContain('/document-2')
  await page.getByRole('button', { name: 'Creative diagnosis', exact: true }).click()
  await expect(editor).toContainText('The original diagnosis stays unchanged.')
  await expect(editor).toHaveAttribute('contenteditable', 'false')
  await expect(editor).not.toContainText('local revision')
  await page.getByRole('button', { name: 'Character and conflict', exact: true }).click()
  await expect(editor).toContainText('A local revision.')
  await expect(editor).toHaveAttribute('contenteditable', 'true')
  await page.getByRole('button', { name: 'Close document', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: /Character and conflict.*v2|Character and conflict.*v3/ }).click()
  await expect(editor).toContainText('A local revision.')
  expect(documents[0]!.content).toBe('The original diagnosis stays unchanged.')
  expect(documents[2]!.content).toBe('')
  expect(errors).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('independent-step-workbench.png') })
})

for (const mobile of [false, true]) test(`completed episodes and every step stay readable during later generation: mobile=${mobile}`, async ({ page }) => {
  const now = '2026-09-27T00:00:00.000Z', scriptId = 'episode-history'
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(value => { localStorage.setItem('mina.auth.session', JSON.stringify(value)); localStorage.setItem('mina.locale', 'en') }, auth)
  await page.routeWebSocket(() => true, () => {})
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 960 })
  const episodes = [1, 2, 3].map(number => ({ id: `ep${number}`, scriptId, accountId: 'account', number, title: `Episode ${number}`, createdAt: now, updatedAt: now }))
  const titles = ['Plan', 'Characters', 'Scenes', 'Draft', 'Refine', 'Final delivery']
  const documents = episodes.flatMap(episode => titles.map((title, index) => ({ id: `${episode.id}-step${index + 1}`, accountId: 'account', scriptId,
    episodeId: episode.id, title: `${title} · Episode ${episode.number}`, ownerStage: 4, ownerStepId: `step4-${index + 1}`,
    docType: index === 5 ? 'episode_screenplay' : 'step_result',
    content: episode.number < 3 ? `Episode ${episode.number}, step ${index + 1}: complete saved manuscript.` : index === 0 ? 'Third episode planning draft.' : '',
    version: episode.number < 3 ? 2 : 1, ...(episode.number < 3 && index === 5 ? { finalizedVersion: 2 } : {}),
    contentFormat: 'freeform', actorType: 'ai', changeKind: 'ai', createdAt: now, updatedAt: now })))
  const run = { id: 'stage4', accountId: 'account', scriptId, stage: 4, step: 1, cursorFrom: 3, cursorTo: 3, attempt: 0, status: 'running', stateRevision: 20, updatedAt: now }
  const activeStep = { id: 'active-step', accountId: 'account', stageRunId: run.id, stage: 4, step: 1, cursorFrom: 3, cursorTo: 3,
    attempt: 0, status: 'running', moduleKeys: [], moduleFingerprints: {}, violations: [], startedAt: now, detailsVisible: false }
  const checkpoints = documents.filter(document => document.version === 2).map((document, index) => ({
    id: `checkpoint-${index}`, accountId: 'account', scriptId, stageRunId: run.id, stage: 4, sequence: index + 1, kind: 'commit', parentId: null,
    stepRunId: `confirmed-${index}`, restoredFromId: null, cursorFrom: Number(document.episodeId.slice(2)), cursorTo: Number(document.episodeId.slice(2)),
    ownedDocumentIds: [document.id], outputDocumentIds: [document.id], beforeDocuments: [],
    afterDocuments: [{ ...document, contentHash: 'a'.repeat(64), finalizedVersion: document.finalizedVersion ?? null }],
    label: { stageTitle: 'Episode scripts', stepTitle: titles[index % 6], step: index % 6 + 1, finalized: index % 6 === 5 },
    resumeState: { step: 1, cursorFrom: 3, cursorTo: 3, status: 'running' }, inputBaseline: { playbookVersionTag: 'method', validationConfigId: null }, createdAt: now,
  }))
  const final = documents.find(document => document.id === 'ep1-step6')!
  const artifact = { documentId: final.id, proposalId: 'old-proposal', docType: final.docType, sectionIds: ['sec_body'], episodeNumber: 1 }
  const mutations: string[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    // Visit analytics belongs to the shell, not to the script; it is not a manuscript write.
    if (path.startsWith('/api/user-activity/')) return route.fulfill({ status: 204 })
    if (route.request().method() !== 'GET') { mutations.push(path); return route.fulfill({ status: 503, json: { error: { code: 'UNEXPECTED_WRITE', message: 'Read-only fixture' } } }) }
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: {
      script: { id: scriptId, accountId: 'account', title: 'Readable history', locale: 'en', batchSize: 5, totalEpisodes: 3, status: 'drafting', createdAt: now, updatedAt: now },
      episodes, documents: scriptDocumentSummaries(documents), activeRun: run, stages: [{ stage: 2, status: 'stage_done', step: 1, totalSteps: 1, title: 'Outline', docTypes: ['outline_package'], steps: [{ no: 1, title: 'Story outline' }] },
        { ...run, title: 'Episode scripts', batchSize: 1, totalSteps: 6, docTypes: ['episode_screenplay'],
        steps: titles.map((title, index) => ({ no: index + 1, id: `step4-${index + 1}`, title, outputDocTypes: [index === 5 ? 'episode_screenplay' : 'step_result'],
          outputDocumentIds: documents.filter(document => document.ownerStepId === `step4-${index + 1}`).map(document => document.id) })) }],
    } } })
    if (path.endsWith('/documents')) return route.fulfill({ json: { items: scriptDocumentSummaries(documents) } })
    const bodyId = scriptDocumentBodyId(route.request().method(), path)
    if (bodyId) return route.fulfill({ json: { item: documents.find(item => item.id === bodyId) } })
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: run, current: null, config: null, round: null, stale: false } })
    if (path.endsWith('/steps')) return route.fulfill({ json: { items: [activeStep] } })
    if (path.endsWith('/messages')) return route.fulfill({ json: { items: [{ id: 'message', accountId: 'account', sessionId: 'session4', sequence: 1,
      role: 'agent', kind: 'proposal', stepRunId: 'old-step', createdAt: now, body: { type: 'proposal', stepRunId: 'old-step', proposalIds: ['old-proposal'], artifacts: [artifact] } }] } })
    if (path.includes('/checkpoints')) return fulfillCheckpointFixture(route, [...checkpoints].reverse(), checkpoints.at(-1)!.id)
    if (path.endsWith('/old-proposal')) return route.fulfill({ json: { item: { id: 'old-proposal', accountId: 'account', documentId: final.id, baseVersion: 1,
      proposedContent: final.content, status: 'applied', decisions: {}, appliedVersion: 2, createdAt: now, updatedAt: now } } })
    const version = path.match(/\/script-documents\/([^/]+)\/versions\/(\d+)$/)
    if (version) { const document = documents.find(item => item.id === version[1])!; return route.fulfill({ json: { item: { id: `${document.id}-v${version[2]}`,
      documentId: document.id, version: Number(version[2]), content: version[2] === '2' ? document.content : '', actorType: 'ai', changeKind: 'ai', authoredAt: now } } }) }
    return route.fulfill({ json: { items: [] } })
  })

  await page.goto(`/script/${scriptId}?stage=stage_4&ep=1`)
  const editor = page.locator('[data-slate-editor]')
  await expect(editor).toContainText('Episode 1, step 6')
  await expect(editor).toHaveAttribute('contenteditable', 'false')
  const steps = page.getByRole('navigation', { name: 'Steps', exact: true })
  for (const title of titles) await expect(steps.getByRole('button', { name: title, exact: true })).toBeEnabled()
  await steps.getByRole('button', { name: 'Refine', exact: true }).click()
  await expect(editor).toContainText('Episode 1, step 5')
  await page.getByRole('button', { name: 'Stage result', exact: true }).click()
  await expect(editor).toContainText('Episode 1, step 6')

  await page.getByRole('button', { name: 'Checkpoints and restore', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const finalTwo = dialog.getByRole('button').filter({ hasText: 'Step 6 · Final delivery' }).filter({ hasText: 'Episode 2' })
  await finalTwo.click()
  await expect(dialog.locator('[data-history-manuscript]')).toContainText('Episode 2, step 6')
  await expect(dialog.getByRole('button', { name: 'Continue from this result…', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Back to workbench', exact: true }).click()

  await page.goto(`/script/${scriptId}?stage=stage_4&ep=3`)
  await expect(editor).toContainText('Third episode planning draft')
  await page.locator('[data-assistant-turn="old-step"] button').last().click()
  await expect(page).toHaveURL(/ep=1/)
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Full text', exact: true }).click()
  await expect(dialog.locator('[data-history-manuscript]')).toContainText('Episode 1, step 6')
  await dialog.getByRole('button', { name: 'Browse all episodes and step results', exact: true }).click()
  await expect(dialog.getByRole('heading', { name: 'Writing history', exact: true })).toBeVisible()
  expect(mutations).toEqual([])
  expect(errors).toEqual([])
})
