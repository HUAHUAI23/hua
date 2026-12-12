import { expect, test, type Locator, type Page } from '@playwright/test'
import { fulfillCheckpointFixture } from './helpers/checkpoint-fixture'
import { scriptDocumentBodyId, scriptDocumentSummaries } from './helpers/script-document-summaries'
import { themed, themeTokens } from './ui-theme'

const now = '2026-10-29T00:00:00.000Z'
const scriptId = 'script-revision-ui'
const screenshots = process.env.MINA_UI_SCREENSHOT_DIR

type Json = Record<string, unknown>
const episode = (number: number) => ({ id: `ep-${number}`, accountId: 'account', scriptId, number, title: `第 ${number} 集`, createdAt: now, updatedAt: now })
const document = (id: string, docType: string, title: string, content: string, extra: Json = {}) => ({ id, accountId: 'account', scriptId, docType, title, content,
  version: 2, finalizedVersion: 2, actorType: 'ai', changeKind: 'ai', contentFormat: 'freeform', bodySectionId: 'sec_body', createdAt: now, updatedAt: now, ...extra })
const stage = (number: number, title: string, docType: string, extra: Json = {}) => ({ stage: number, title, docTypes: [docType], status: 'stage_done',
  step: 1, totalSteps: 1, steps: [{ no: 1, id: `s${number}`, title, outputDocTypes: [docType] }], ...extra })

async function setup(page: Page, options: { adoptedOutlineStating?: number } = {}) {
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(({ auth }) => { localStorage.setItem('mina.auth.session', JSON.stringify(auth)); localStorage.setItem('mina.locale', 'zh-Hans') }, { auth })
  const episodes = [1, 2, 3].map(episode)
  const documents = [
    document('synopsis', 'synopsis_package', '故事梗概', '一对旧友在雨夜重逢。'),
    options.adoptedOutlineStating
      ? document('outline', 'outline_package', '故事大纲', `全剧共 ${options.adoptedOutlineStating} 集。\n第一幕：重逢。`, { version: 4, finalizedVersion: 4 })
      : document('outline', 'outline_package', '故事大纲', '第一幕：重逢。\n第二幕：男二暴露卧底身份。\n第三幕：抉择。', { version: 4, finalizedVersion: 3 }),
    ...episodes.map(item => document(`beats-${item.number}`, 'episode_beatsheet', `分集细纲 · 第 ${item.number} 集`, `第 ${item.number} 集：雨夜里两人各怀心事。\n结尾留下悬念。`, { episodeId: item.id })),
  ]
  const overview = { script: { id: scriptId, accountId: 'account', title: '重逢', locale: 'zh-Hans', totalEpisodes: 3, batchSize: 5, status: 'drafting', createdAt: now, updatedAt: now },
    stages: [stage(1, '梗概', 'synopsis_package'), stage(2, '大纲', 'outline_package'),
      stage(3, '分集细纲', 'episode_beatsheet', { batchSize: 5, cursorFrom: 1, cursorTo: 3 }),
      stage(4, '分集正文', 'episode_screenplay', { status: 'idle', batchSize: 1 })],
    episodes, documents: scriptDocumentSummaries(documents) }
  const revisions = { items: [
    { id: 'synopsis', adoptedVersion: 2, version: 2, workingChanges: false, basis: {}, stale: [] },
    { id: 'outline', adoptedVersion: options.adoptedOutlineStating ? 4 : 3, version: 4, workingChanges: !options.adoptedOutlineStating, basis: { synopsis: 2 }, stale: [] },
    ...episodes.map(item => ({ id: `beats-${item.number}`, adoptedVersion: 2, version: 2, workingChanges: false, basis: { outline: 2 },
      stale: item.number < 3 ? [{ documentId: 'outline', title: '故事大纲', fromVersion: 2, toVersion: 3 }] : [] })),
  ] }
  const snapshot = (version: number) => ({ id: 'outline', docType: 'outline_package', episodeId: null, title: '故事大纲', version, contentHash: 'a'.repeat(64), finalizedVersion: version })
  const amend = { id: 'amend-1', accountId: 'account', scriptId, stageRunId: 'run-2', stage: 2, sequence: 3, kind: 'amend', parentId: null, stepRunId: null, restoredFromId: null,
    cursorFrom: 0, cursorTo: 0, ownedDocumentIds: ['outline'], beforeDocuments: [snapshot(3)], afterDocuments: [snapshot(4)],
    resumeState: { step: 1, cursorFrom: 0, cursorTo: 0, status: 'stage_done' }, label: { stageTitle: '大纲', stepTitle: '故事大纲', step: 1, finalized: false },
    inputBaseline: { playbookVersionTag: null, validationConfigId: null }, createdAt: now }
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  await page.routeWebSocket(url => url.pathname.includes('/events'), () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() !== 'GET') calls.push({ method: request.method(), path, body: request.postDataJSON() })
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path === `/api/scripts/${scriptId}/overview`) return route.fulfill({ json: { item: overview } })
    if (path === `/api/scripts/${scriptId}/documents`) return route.fulfill({ json: { items: scriptDocumentSummaries(documents) } })
    const bodyId = scriptDocumentBodyId(request.method(), path)
    if (bodyId) return route.fulfill({ json: { item: documents.find(item => item.id === bodyId) } })
    if (path === `/api/scripts/${scriptId}/revisions`) return route.fulfill({ json: revisions })
    const checks = path.match(/\/stages\/(\d+)\/checks$/)
    if (checks) return route.fulfill({ json: { detail: 'full', stageRun: { id: `run-${checks[1]}`, accountId: 'account', scriptId, stage: Number(checks[1]), step: 1,
      status: Number(checks[1]) === 4 ? 'idle' : 'stage_done', attempt: 0, stateRevision: 3, sessionId: 'session', updatedAt: now, allowedActions: [] }, current: null, config: null, round: null, stale: false } })
    const revise = path.match(/^\/api\/script-documents\/([^/]+)\/revise$/)
    if (revise) {
      const target = documents.find(item => item.id === revise[1])!
      const after = `${target.content}\n男二在结尾留下一句暗语。`
      return route.fulfill({ json: { changes: 1, proposal: { id: `draft-${target.id}`, accountId: 'account', documentId: target.id, baseVersion: target.version,
        proposedContent: after, status: 'pending', decisions: {}, purpose: (request.postDataJSON() as Json).purpose, createdAt: now, updatedAt: now,
        revisions: [{ id: `rev-${target.id}`, before: target.content, after, changeKind: 'ai', authoredAt: now }] } } })
    }
    if (path.endsWith('/adopt') || path.endsWith('/discard') || path.endsWith('/acknowledge')) {
      const id = path.split('/')[3]!
      return route.fulfill({ json: { item: documents.find(item => item.id === id) } })
    }
    if (/\/proposals\/[^/]+\/(apply|reject)$/.test(path)) {
      const id = path.split('/')[3]!, target = documents.find(item => item.id === id)!
      const proposal = { id: path.split('/')[5], accountId: 'account', documentId: id, baseVersion: 2, proposedContent: target.content, status: 'applied', decisions: {}, createdAt: now, updatedAt: now }
      return route.fulfill({ json: path.endsWith('apply') ? { outcome: 'applied', document: target, proposal } : { item: { ...proposal, status: 'rejected' } } })
    }
    if (path.endsWith('/episodes/removed')) return route.fulfill({ json: { items: [] } })
    if (path.endsWith('/episodes/changes')) return route.fulfill({ json: { items: [{ id: 'change-1', kind: 'split', summary: '第 2 集拆分为第 2、3 集', createdAt: now }] } })
    if (path.endsWith('/episodes/changes/change-1/undo')) return route.fulfill({ json: { episodes: episodes.map(({ id, number, title }) => ({ id, number, title })) } })
    if (path.includes('/checkpoints')) return fulfillCheckpointFixture(route, [amend], amend.id)
    const history = path.match(/^\/api\/script-documents\/([^/]+)\/history$/)
    if (history) return route.fulfill({ json: { items: [2, 1].map(version => ({ id: `${history[1]}-v${version}`, documentId: history[1], version, actorType: 'ai', changeKind: 'ai', authoredAt: now })) } })
    if (path.endsWith('/episodes/append')) return route.fulfill({ json: { script: overview.script } })
    if (path.endsWith('/restore')) return route.fulfill({ json: { item: documents.find(item => item.id === path.split('/')[3]) } })
    const version = path.match(/^\/api\/script-documents\/([^/]+)\/versions\/(\d+)$/)
    if (version) return route.fulfill({ json: { item: { id: `${version[1]}-v${version[2]}`, documentId: version[1], version: Number(version[2]),
      content: documents.find(item => item.id === version[1])?.content ?? '', actorType: 'human', changeKind: 'manual', authoredAt: now } } })
    if (path.includes('/cast')) return route.fulfill({ json: { items: [], sync: { enabled: false } } })
    return route.fulfill({ json: { items: [] } })
  })
  return { calls }
}

const shoot = async (page: Page, name: string) => { if (screenshots) await page.screenshot({ path: `${screenshots}/${name}.png` }) }

test.use({ viewport: { width: 1440, height: 900 } })

test('a completed outline is edited in place: adopting names the manuscripts it will mark for sync', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_2`)
  const bar = page.locator('[data-revision-row="working"]')
  await expect(bar).toContainText('有未采用的修改')
  await expect(bar).toContainText('采用之前，后续阶段仍读 v3')
  await expect(page.getByRole('textbox', { name: /大纲/ }).first()).toBeVisible()
  await bar.getByRole('button', { name: '采用修改' }).click()
  const confirm = page.getByRole('dialog').filter({ hasText: '采用这些修改？' })
  await expect(confirm).toContainText('以下 3 份稿件按旧版写成')
  await expect(confirm).toContainText('第 1 集')
  await shoot(page, 'revision-adopt')
  await confirm.getByRole('button', { name: '采用', exact: true }).click()
  await expect.poll(() => calls.find(call => call.path === '/api/script-documents/outline/adopt')?.body).toEqual({ expectedVersion: 4 })
})

test('stale outlines are synced in one pass: choose, guide, then review each draft before it lands', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  await expect(page.locator('[data-revision-row="stale"]')).toContainText('「故事大纲」已更新 · v2 → v3')
  await shoot(page, 'revision-stale')
  await page.getByRole('button', { name: '待同步 2' }).click()
  const dialog = page.getByRole('dialog', { name: '同步上游修改' })
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(3)
  await dialog.getByRole('button', { name: '保留原有对白' }).click()
  await shoot(page, 'sync-select')
  await dialog.getByRole('button', { name: '开始同步 2 份' }).click()
  await expect(dialog.getByRole('button', { name: '接受并采用' })).toBeEnabled()
  await expect.poll(() => calls.filter(call => call.path.endsWith('/revise')).map(call => (call.body as Json).instruction)).toEqual(['保留原有对白', '保留原有对白'])
  await shoot(page, 'sync-review')
  await dialog.getByRole('button', { name: '接受并采用' }).click()
  await expect.poll(() => calls.some(call => /proposals\/draft-beats-\d\/apply$/.test(call.path))).toBe(true)
})

test('after a stage completes the composer revises a chosen manuscript instead of rerunning the stage', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  await expect(page.getByRole('button', { name: '选择稿件' })).toContainText('第 1 集')
  await page.getByRole('button', { name: '选择稿件' }).click()
  await expect(page.getByText('阶段已完成。说想怎么改，AI 写修订稿给你确认，不会重新执行阶段。')).toBeVisible()
  await page.keyboard.press('Escape')
  const composer = page.getByRole('textbox', { name: '修改意见' })
  await composer.fill('男二的身份在第一集只露一点破绽')
  await shoot(page, 'revision-composer')
  await page.getByRole('button', { name: '发送修改意见' }).click()
  await expect.poll(() => calls.find(call => call.path.endsWith('/revise'))?.body).toEqual({ purpose: 'amend', instruction: '男二的身份在第一集只露一点破绽' })
  expect(calls.some(call => call.path.includes('/reopen'))).toBe(false)
})

test('the episode list says what moves before it changes', async ({ page }) => {
  await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  await page.getByRole('button', { name: '分集结构' }).click()
  const sheet = page.getByRole('dialog', { name: '分集结构' })
  await expect(sheet.getByRole('listitem')).toHaveCount(3)
  await expect(sheet).toContainText('3 集')
  await shoot(page, 'structure-sheet')
  await sheet.getByRole('listitem').nth(1).hover()
  await shoot(page, 'structure-sheet-hover')
  await sheet.getByRole('button', { name: '第 2 集的操作' }).click()
  await page.getByRole('menuitem', { name: '拆分为两集' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('AI 会给出第 2 集只保留前半部分的修订稿，新的第 3 集稍后补写。')
  await shoot(page, 'structure-confirm')
})

/** Computed values, not class names: what docs/ui-design.md "Verifying a change" asks for. */
const style = (locator: Locator, property: string) => locator.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property)
const box = async (locator: Locator) => { const value = (await locator.boundingBox())!; return { width: Math.round(value.width), height: Math.round(value.height) } }
const { foreground: ink, background: paper, border: hairline, warning } = themed

test('revision surfaces measure to the design system in both themes', async ({ page }) => {
  await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_2`)
  const row = page.locator('[data-revision-row="working"]')
  await expect(row).toBeVisible()
  // One hairline and no tone: the guide allows a boundary to be one or the other, never both. 40px row of 28px controls.
  expect(await style(row, 'background-color')).toBe('rgba(0, 0, 0, 0)')
  expect(await style(row, 'border-bottom-width')).toBe('1px')
  expect(await style(row, 'border-bottom-color')).toBe(hairline)
  expect(await style(row, 'box-shadow')).toBe('none')
  expect((await box(row)).height).toBeGreaterThanOrEqual(40)
  const title = row.locator('.font-medium').first()
  expect([await style(title, 'font-size'), await style(title, 'font-weight'), await style(title, 'color')]).toEqual(['12px', '500', ink])
  // Text actions only: secondary ones quiet, one ink decision per line.
  const buttons = await row.getByRole('button').all()
  for (const button of buttons) {
    expect((await box(button)).height).toBe(28)
    expect(await button.locator('svg').count()).toBe(0)
  }
  const inks = await Promise.all(buttons.map(button => style(button, 'background-color')))
  expect(inks.filter(color => color === ink)).toHaveLength(1)
  expect(await style(buttons[0]!, 'color')).toBe(themed.mutedForeground)
  // The decision is ink, never brand blue.
  const adopt = row.getByRole('button', { name: '采用修改' })
  expect([await style(adopt, 'background-color'), await style(adopt, 'color')]).toEqual([ink, paper])
  // The revision target is a quiet 24px pill in the composer's own action strip.
  const picker = page.getByRole('button', { name: '选择稿件' })
  expect((await box(picker)).height).toBe(24)
  expect(await style(picker, 'background-color')).toBe(themed.muted)
  expect(await box(picker.locator('svg').first())).toEqual({ width: 12, height: 12 })
  // Tokens carry the dark theme; nothing on these surfaces is a literal color.
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  expect(await style(row, 'border-bottom-color')).toBe(themeTokens.dark.border)
  // Buttons ease their colour; read it once the transition settles.
  await expect.poll(() => style(adopt, 'background-color')).toBe(themeTokens.dark.foreground)
  await shoot(page, 'revision-dark')
})

test('stale notice, sync dialog and structure rows keep the same scale', async ({ page }) => {
  await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  const stale = page.locator('[data-revision-row="stale"]')
  await expect(stale).toBeVisible()
  // The one warm mark on the line: a 6px dot in the warning token.
  const dot = stale.locator('span[aria-hidden="true"]').first()
  expect(await style(dot, 'background-color')).toBe(warning)
  expect(await box(dot)).toEqual({ width: 6, height: 6 })
  await page.getByRole('button', { name: '待同步 2' }).click()
  const dialog = page.getByRole('dialog', { name: '同步上游修改' })
  // A floating layer: hairline plus the single floating shadow.
  expect(await style(dialog, 'border-top-width')).toBe('1px')
  expect(await style(dialog, 'box-shadow')).not.toBe('none')
  const preset = dialog.getByRole('button', { name: '保留原有对白' })
  expect((await box(preset)).height).toBe(28)
  expect(await style(preset, 'font-size')).toBe('13px')
  expect((await box(dialog.getByRole('button', { name: '开始同步 2 份' }))).height).toBe(28)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '分集结构' }).click()
  const sheet = page.getByRole('dialog', { name: '分集结构' })
  const item = sheet.getByRole('listitem').first()
  expect((await box(item.getByRole('img', { name: /已定稿/ }).first()))).toEqual({ width: 6, height: 6 })
  expect((await box(item.getByRole('button', { name: '第 1 集的操作' }))).height).toBe(28)
  expect(await style(item.locator('.truncate').first(), 'font-size')).toBe('14px')
})

test('the workbench stays within a phone screen with revision controls present', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  await expect(page.getByRole('button', { name: '选择稿件' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const stale = page.locator('[data-revision-row="stale"]')
  const edge = (await stale.boundingBox())!
  for (const button of await stale.getByRole('button').all()) {
    const bounds = (await button.boundingBox())!
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(edge.x + edge.width + 0.5)
  }
  await shoot(page, 'revision-mobile')
})

test('writing history names revisions by manuscript and undoes an episode change', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_2`)
  await page.getByRole('button', { name: '检查点历史与回退' }).click()
  const history = page.getByRole('dialog', { name: '创作历史' })
  await expect(history.getByRole('button', { name: /修订 · 故事大纲/ })).toContainText('v3 → v4')
  const changes = history.getByRole('region', { name: '分集结构调整' })
  await expect(changes).toContainText('第 2 集拆分为第 2、3 集')
  await shoot(page, 'history-structure')
  await changes.getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => calls.some(call => call.path.endsWith('/episodes/changes/change-1/undo'))).toBe(true)
})

test('an outline stating another episode total offers to align either side, once, in plain words', async ({ page }) => {
  const { calls } = await setup(page, { adoptedOutlineStating: 5 })
  await page.goto(`/script/${scriptId}?stage=stage_2`)
  const row = page.locator('[data-revision-row="episodes"]')
  await expect(row).toContainText('写的是 5 集，目前分为 3 集')
  await shoot(page, 'episode-count-hint')
  await row.getByRole('button', { name: '追加 2 集' }).click()
  await expect.poll(() => calls.find(call => call.path.endsWith('/episodes/append'))?.body).toEqual({ count: 2 })
  await row.getByRole('button', { name: '按 3 集修订' }).click()
  await expect.poll(() => (calls.find(call => call.path.endsWith('/outline/revise'))?.body as Json | undefined)?.instruction).toContain('全剧现在分为 3 集')
  await row.getByRole('button', { name: '不再提示' }).click()
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(page.locator('[data-revision-row="episodes"]')).toHaveCount(0)
})

test('an older version of an adopted manuscript loads as working text, leaving adoption to the author', async ({ page }) => {
  const { calls } = await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  await page.getByRole('button', { name: '版本与更改' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /^v1/ }).click()
  const load = dialog.getByRole('button', { name: '从 v1 继续改' })
  await expect(dialog.getByRole('status')).toContainText('v1 会成为正在编辑的稿件，定稿不变；在稿件上点「采用修改」之前，后续阶段仍读 v2')
  await shoot(page, 'load-as-working')
  await load.click()
  await expect.poll(() => calls.find(call => call.path.endsWith('/restore'))?.body).toEqual({ expectedCurrentVersion: 2, sourceVersion: 1 })
  expect(calls.some(call => call.path.endsWith('/adopt') || call.path.endsWith('/finalize'))).toBe(false)
})

/** Interaction cost, measured: the common tasks take few deliberate steps and offer defaults before free input. */
test('common revision tasks stay short: counted clicks and keystrokes per task', async ({ page }) => {
  const { calls } = await setup(page)
  let clicks = 0
  const click = async (locator: Locator) => { clicks++; await locator.click() }
  // Adopt an edited outline: one click opens the impact, one confirms.
  await page.goto(`/script/${scriptId}?stage=stage_2`)
  await click(page.locator('[data-revision-row="working"]').getByRole('button', { name: '采用修改' }))
  await click(page.getByRole('dialog').filter({ hasText: '采用这些修改？' }).getByRole('button', { name: '采用', exact: true }))
  await expect.poll(() => calls.some(call => call.path.endsWith('/outline/adopt'))).toBe(true)
  expect(clicks).toBe(2)
  // Sync every stale outline with a preset: open, pick a preset, start — everything is preselected.
  clicks = 0
  await page.goto(`/script/${scriptId}?stage=stage_3&ep=1&batch=1`)
  await click(page.getByRole('button', { name: '待同步 2' }))
  const dialog = page.getByRole('dialog', { name: '同步上游修改' })
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(3)
  await click(dialog.getByRole('button', { name: '保留原有对白' }))
  await click(dialog.getByRole('button', { name: '开始同步 2 份' }))
  await expect.poll(() => calls.filter(call => call.path.endsWith('/revise')).length).toBe(2)
  expect(clicks).toBe(3)
  // Add ten episodes: the default is already ten, so open, choose add, confirm.
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toHaveCount(0)
  clicks = 0
  await click(page.getByRole('button', { name: '创作范围与进度' }))
  await click(page.getByRole('button', { name: '追加集数' }))
  await expect(page.getByRole('button', { name: '+10' })).toHaveAttribute('aria-pressed', 'true')
  await click(page.getByRole('button', { name: '追加 10 集' }))
  await expect.poll(() => calls.find(call => call.path.endsWith('/episodes/append'))?.body).toEqual({ count: 10 })
  expect(clicks).toBe(3)
})

test('the stage result button answers every click by lighting the document it opens', async ({ page }) => {
  await setup(page)
  await page.goto(`/script/${scriptId}?stage=stage_2`)
  const result = page.getByRole('button', { name: '阶段成果', exact: true })
  await expect(result).toBeVisible()
  const flash = page.getByTestId('document-locate-flash')
  for (const round of [1, 2]) {
    // The second click lands on a document already on screen: it still answers.
    await result.click()
    await expect(flash).toBeAttached()
    await expect(result).toHaveAttribute('aria-pressed', 'true')
    await expect(result).toHaveCSS('background-color', themed.accent)
    await expect(page.locator('[tabindex="-1"]').filter({ has: page.locator('aside') }).first()).toBeFocused()
    if (round === 1) await page.screenshot({ path: 'temp/dark-theme/stage-result-flash.png' })
    // The flash plays once and leaves nothing behind.
    await expect(flash).toHaveCount(0, { timeout: 3_000 })
  }
})
