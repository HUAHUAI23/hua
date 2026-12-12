import { expect, test } from '@playwright/test'

const now = '2026-10-08T00:00:00.000Z', scriptId = 'token-usage'

test('an author without access to method details still sees what each turn cost', async ({ page }) => {
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'author@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(value => { localStorage.setItem('mina.auth.session', JSON.stringify(value)); localStorage.setItem('mina.locale', 'zh-Hans') }, auth)
  await page.routeWebSocket(url => url.pathname.includes(`/scripts/${scriptId}/events`), () => {})
  const script = { id: scriptId, accountId: 'account', title: '雾港', locale: 'zh-Hans', batchSize: 5, totalEpisodes: 5, status: 'drafting', createdAt: now, updatedAt: now }
  const run = { id: 'stage-1', accountId: 'account', scriptId, stage: 1, step: 1, attempt: 0, stateRevision: 3, updatedAt: now, status: 'awaiting_checkpoint',
    pendingStepRunId: 'step-1', allowedActions: ['confirm', 'revise'] }
  const names = ['梗概', '大纲', '分集细纲', '分集剧本']
  const episodes = Array.from({ length: 5 }, (_, index) => ({ id: `ep-${index + 1}`, scriptId, accountId: 'account', number: index + 1, title: `第 ${index + 1} 集`, createdAt: now, updatedAt: now }))
  const runs = [run, ...[2, 3, 4].map(stage => ({ id: `stage-${stage}`, accountId: 'account', scriptId, stage, step: 1, attempt: 0, stateRevision: 1, updatedAt: now, status: 'idle',
    ...(stage >= 3 ? { cursorFrom: 1, cursorTo: 5 } : {}) }))]
  // What a non-admin receives: the method is projected away, the usage is not.
  const step = { id: 'step-1', accountId: 'account', stageRunId: 'stage-1', stage: 1, step: 1, cursorFrom: 0, cursorTo: 0, attempt: 0, status: 'succeeded',
    startedAt: now, finishedAt: now, moduleKeys: [], moduleFingerprints: {}, violations: [], detailsVisible: false,
    promptTokens: 52_400, completionTokens: 9_830, cachedTokens: 12_000 }
  const messages = [
    { id: 'note', accountId: 'account', sessionId: 'session', sequence: 1, kind: 'user_note', role: 'user', createdAt: now, body: { type: 'text', text: '写一个雾港的故事梗概。' } },
    { id: 'reply', accountId: 'account', sessionId: 'session', sequence: 2, kind: 'step_report', role: 'agent', stepRunId: 'step-1', createdAt: now,
      body: { type: 'step_report', title: '梗概', status: 'succeeded', moduleKeys: [], sections: [{ id: 'assistant_reply', title: '回复', content: '保留了雾港的压抑感，结尾收在灯塔。' }] } },
  ]
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    const stage = Number(path.match(/\/stages\/(\d+)/)?.[1])
    if (path.endsWith('/overview')) return route.fulfill({ json: { item: { script, episodes, documents: [], stages: runs.map(item => ({ ...item, title: names[item.stage - 1], totalSteps: 1,
      docTypes: [['synopsis_package', 'outline_package', 'episode_beatsheet', 'episode_screenplay'][item.stage - 1]!], ...(item.stage >= 3 ? { batchSize: item.stage === 3 ? 5 : 1 } : {}), steps: [{ no: 1, title: `写${names[item.stage - 1]}` }] })) } } })
    if (path.endsWith('/checks')) return route.fulfill({ json: { stageRun: runs[stage - 1], current: null, round: null, config: null, stale: false } })
    if (path.endsWith('/steps')) return route.fulfill({ json: { items: [step] } })
    if (path.endsWith('/messages')) return route.fulfill({ json: { items: messages } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/script/${scriptId}?stage=stage_1`)
  const usage = page.locator('[data-token-usage]')
  await expect(usage).toHaveText('62.2k tokens')
  await usage.hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toContainText('本轮消耗 62,230 tokens')
  await expect(tooltip).toContainText('输入 52.4k · 输出 9.8k · 其中缓存命中 12.0k')
  await page.screenshot({ path: 'temp/ai-call-resilience/workbench-token-usage.png' })
})
