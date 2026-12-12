import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-08T00:00:00.000Z', scriptId = 'failure-recovery'
const shots = 'temp/ai-call-resilience'

/** Episode 5 of a five-episode batch failed; 1–4 are saved. `errorCode`/`errorDetails` describe how. */
async function workbench(page: Page, failure: { errorCode: string; errorDetails?: Record<string, unknown> }, locale = 'zh-Hans', retried?: string[], switched?: string[]) {
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(({ auth, locale }) => { localStorage.setItem('mina.auth.session', JSON.stringify(auth)); localStorage.setItem('mina.locale', locale) }, { auth, locale })
  await page.routeWebSocket(url => url.pathname.includes(`/scripts/${scriptId}/events`), () => {})
  const script = { id: scriptId, accountId: 'account', title: '雾港', locale, batchSize: 5, totalEpisodes: 5, status: 'drafting', createdAt: now, updatedAt: now }
  const episodes = Array.from({ length: 5 }, (_, index) => ({ id: `ep-${index + 1}`, scriptId, accountId: 'account', number: index + 1, title: `第 ${index + 1} 集`, createdAt: now, updatedAt: now }))
  const runs: any[] = [1, 2, 3, 4].map(stage => ({ id: `stage-${stage}`, accountId: 'account', scriptId, stage, step: stage === 3 ? 6 : 1, attempt: 0, stateRevision: 4, updatedAt: now,
    status: stage < 3 ? 'stage_done' : stage === 3 ? 'awaiting_checkpoint' : 'idle',
    ...(stage === 3 ? { pauseReason: 'runtime_error', generationRoundId: 'round', cursorFrom: 1, cursorTo: 5, allowedActions: ['revise'] } : {}) }))
  const names = ['梗概', '大纲', '分集细纲', '分集剧本']
  const round = { id: 'round', accountId: 'account', stageRunId: 'stage-3', step: 6, cursorFrom: 1, cursorTo: 5, requestId: 'request', requestHash: 'hash', inputHash: 'hash',
    configId: 'config', userNotes: '保留雾港的压抑感，第五集收在灯塔。', settings: { maxAttempts: 1, roundDeadlineMs: 86_400_000 }, attemptsUsed: 1, tokensUsed: 0,
    deadline: '2099-01-01T00:00:00.000Z', status: 'paused', lastStepRunId: 'step', lastValidationRunId: null, lastGeneration: null, createdAt: now, updatedAt: now,
    candidate: null, targetCount: 5, callUsage: [], routing: null,
    targetTasks: [1, 2, 3, 4, 5].map(episodeNumber => ({ id: `target-${episodeNumber}`, documentId: `doc-${episodeNumber}`, docType: 'episode_beatsheet', sectionId: 'sec_body',
      inputHash: 'hash', stepRunId: 'step', episodeNumber, content: episodeNumber < 5 ? '已保存的细纲' : '', createdAt: now, updatedAt: now,
      status: episodeNumber < 5 ? 'complete' : 'failed', ...(episodeNumber === 5 ? failure : {}) })) }
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname, method = route.request().method(), stage = Number(path.match(/\/stages\/(\d+)/)?.[1])
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path === '/api/platform/ai-settings') return route.fulfill({ json: { item: { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env', growthEnabled: true } } })
    if (path === '/api/account/ai-credentials') return route.fulfill({ json: { platform: { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }, items: [],
      settings: [{ capability: 'image', source: 'system', revision: 0 }, { capability: 'video', source: 'system', revision: 0 }, { capability: 'llm', source: 'user', revision: 2 }] } })
    if (path.startsWith('/api/account/ai-credentials/settings/') && method === 'PATCH') {
      const capability = path.split('/').at(-1)!
      switched?.push(`${capability}:${route.request().postDataJSON().source}`)
      return route.fulfill({ json: { item: { capability, source: 'system', revision: 3 } } })
    }
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: { script, episodes, documents: [], stages: runs.map(item => ({ ...item, title: names[item.stage - 1], totalSteps: item.stage === 3 ? 6 : 1,
      docTypes: [['synopsis_package', 'outline_package', 'episode_beatsheet', 'episode_screenplay'][item.stage - 1]!], ...(item.stage >= 3 ? { batchSize: item.stage === 3 ? 5 : 1 } : {}),
      steps: Array.from({ length: item.stage === 3 ? 6 : 1 }, (_, index) => ({ no: index + 1, title: `第 ${index + 1} 步` })) })) } } })
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: runs[stage - 1], current: null, round: stage === 3 ? round : null, config: null, stale: false } })
    if (path.endsWith('/advance') && method === 'POST') { retried?.push('advance'); return route.fulfill({ json: { item: runs[2] } }) }
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(`/script/${scriptId}?stage=stage_3`)
}

test('a stalled episode offers to continue, keeping finished episodes', async ({ page }) => {
  await workbench(page, { errorCode: 'AI_PROVIDER_TIMEOUT', errorDetails: { phase: 'idle' } })
  const card = page.locator('[data-generation-failure="retry"]')
  await expect(card.getByRole('heading', { name: '第 5 集没有写完' })).toBeVisible()
  await expect(card.getByText('写到一半停住了')).toBeVisible()
  await expect(card.getByText('已完成 4/5 集并已保存')).toBeVisible()
  await expect(card.getByRole('button', { name: '重试第 5 集并继续' })).toBeEnabled()
  await page.screenshot({ path: `${shots}/workbench-retry.png` })
})

for (const [locale, errorCode] of [['zh-Hans', 'AI_PROVIDER_UNAVAILABLE'], ['en', 'AI_MODEL_INVALID']] as const) {
  test(`a missing model opens account model preferences (${locale}, ${errorCode})`, async ({ page }) => {
    const retried: string[] = []
    await workbench(page, { errorCode, errorDetails: { httpStatus: 503, providerCode: 'model_not_found' } }, locale, retried)
    const card = page.locator('[data-generation-failure="fix_connection"]')
    await expect(card.getByRole('heading', { name: locale === 'zh-Hans' ? '找不到所选模型' : 'Selected model not found' })).toBeVisible()
    await expect(card.getByText(locale === 'zh-Hans' ? /账户模型偏好/ : /account model preferences/)).toBeVisible()
    await expect(card.getByText(locale === 'zh-Hans' ? '已完成 4/5 集并已保存' : /4 of 5 episodes are finished and saved/)).toBeVisible()
    const link = card.getByRole('link', { name: locale === 'zh-Hans' ? '前往模型偏好' : 'Open model preferences' })
    await expect(link).toHaveAttribute('href', '/account/agent')
    await page.screenshot({ path: `${shots}/workbench-model-not-found-${locale}.png` })
    await link.click()
    await expect(page).toHaveURL(/\/account\/agent$/)
    expect(retried).toEqual([])
  })
}

test('a rejected output limit leads to the connection settings, not to a blind retry', async ({ page }) => {
  await workbench(page, { errorCode: 'AI_OUTPUT_LIMIT_REJECTED', errorDetails: { httpStatus: 400, providerCode: 'invalid_value' } })
  const card = page.locator('[data-generation-failure="output_limit"]')
  await expect(card.getByRole('heading', { name: '回答长度超出模型限制' })).toBeVisible()
  await expect(card.getByRole('link', { name: '打开 AI 设置' })).toHaveAttribute('href', '/account/ai-credentials')
  await expect(card.getByRole('button', { name: '仍然重试' })).toBeVisible()
  await expect(card.getByText('HTTP 400 · invalid_value')).toBeVisible()
  // The footer keeps retry available, as a secondary action.
  await expect(page.getByRole('toolbar').getByRole('button', { name: '仍然重试' })).toBeVisible()
  await page.screenshot({ path: `${shots}/workbench-output-limit.png` })
})

test('a used-up membership allowance offers to upgrade or to move the work onto the platform and retry', async ({ page }) => {
  const retried: string[] = [], switched: string[] = []
  await workbench(page, { errorCode: 'QUOTA_TOKEN_EXHAUSTED' }, 'zh-Hans', retried, switched)
  const card = page.locator('[data-generation-failure="billing"]')
  await expect(card.getByRole('link', { name: '升级会员' })).toHaveAttribute('href', '/account/membership')
  await page.screenshot({ path: `${shots}/workbench-membership.png` })
  await card.getByRole('button', { name: '改用平台额度' }).click()
  await expect.poll(() => switched).toEqual(['llm:system'])
  await expect.poll(() => retried).toEqual(['advance'])
})

test('a rate limit counts down before retrying', async ({ page }) => {
  await page.clock.install({ time: new Date(now) })
  await workbench(page, { errorCode: 'AI_PROVIDER_RATE_LIMITED', errorDetails: { httpStatus: 429, retryAfterMs: 20_000 } }, 'en')
  const card = page.locator('[data-generation-failure="retry_later"]')
  await expect(card.getByRole('button', { name: /Retry in \d+s/ })).toBeDisabled()
  await page.screenshot({ path: `${shots}/workbench-rate-limited-en.png` })
  await page.clock.runFor(21_000)
  await expect(card.getByRole('button', { name: 'Retry episode 5 and continue' })).toBeEnabled()
})

test('filtered content puts the original request back for editing', async ({ page }) => {
  await workbench(page, { errorCode: 'AI_OUTPUT_FILTERED' })
  const card = page.locator('[data-generation-failure="change_request"]')
  await card.getByRole('button', { name: '修改要求' }).click()
  const composer = page.getByRole('textbox', { name: '修改意见' })
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue('保留雾港的压抑感，第五集收在灯塔。')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/workbench-change-request-mobile.png` })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
