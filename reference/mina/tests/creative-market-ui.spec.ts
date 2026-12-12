import { test, expect, type Page } from '@playwright/test'
import { pasteImage } from './helpers/paste-image'
import type { MarketDraft } from '@mina/contracts/modules/market'

const stamp = '2026-10-18T08:00:00.000Z'
const user = { id: 'user-lin', username: 'lin', displayName: '林一', email: 'lin@example.test', createdAt: stamp, updatedAt: stamp, role: 'admin' }
const seller = { accountId: 'seller-he', name: '何二' }
const tags = [{ id: 'tag-mystery', label: '悬疑', scope: 'both' }, { id: 'tag-romance', label: '言情', scope: 'both' }]
const card = (id: string, title: string, price: number, extra: Record<string, unknown> = {}) => ({
  id, kind: 'script', locale: 'zh-Hans', title, summary: `${title}的分阶段方法，覆盖大纲到分集。`, cover: null, tags: [tags[0]], price,
  visibility: 'public', seller, ratingAvg: 4.6, ratingCount: 12, salesCount: 230, featured: false, owned: false, lastVersionAt: stamp, ...extra,
})
const cards = [card('listing-a', '悬疑短剧方法', 50, { featured: true }), card('listing-b', '甜宠节奏方法', 0), card('listing-c', '反转钩子方法', 20)]
const version = { id: 'version-1', versionNo: 1, status: 'approved', changelog: '首个版本', submittedAt: stamp, reviewedAt: stamp }
const detail = (owned: boolean) => ({
  ...cards[0], owned, status: 'published', description: '## 适合什么\n\n悬疑题材的长剧。', examples: [{ input: '写一个开场', output: '雨夜，老宅的门被推开。' }],
  coverage: { stages: [{ stage: 1, title: '故事大纲' }, { stage: 2, title: '分集梗概' }] }, trialScope: { stages: [1] }, version, versions: [version],
  firstPublishedAt: stamp, ratingDistribution: [0, 0, 1, 3, 8], isSeller: false, canReview: owned, canViewContent: owned,
  trial: { available: true, turnsUsed: 1, turnLimit: 5 }, membershipRequired: false,
  ...(owned ? { purchase: { id: 'purchase-1', status: 'active', shellPackageId: 'playbook-shell' } } : {}),
})
const policy = { enabled: true, listingEligibility: 'members', priceMin: 0, priceMax: 500, priceSteps: [0, 1, 3, 5, 10, 20, 50], commissionBps: 2000, settlementDays: 7, trialTurnLimit: 5, trialRetentionDays: 7 }

async function setup(page: Page, locale = 'zh-Hans') {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript(({ auth, locale }) => {
    localStorage.setItem('mina.locale', locale)
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth, locale })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: {
    byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, creditsVisible: true, marketEnabled: true, revision: 0, source: 'env', growthEnabled: false,
  } } }))
  await page.route('**/api/user-activity/visit', route => route.fulfill({ json: { recorded: true } }))
  await page.route(url => url.pathname === '/api/market/access', route => route.fulfill({ json: { item: { ...policy, canSell: true } } }))
  await page.route(url => url.pathname === '/api/market/tags', route => route.fulfill({ json: { items: tags } }))
  await page.route(url => url.pathname === '/api/market/featured', route => route.fulfill({ json: { items: [cards[0]] } }))
  await page.route(url => url.pathname === '/api/billing/credits/catalog', route => route.fulfill({ json: { item: { enabled: true, packs: [], methods: [], balance: 120 } } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('the market grid filters by kind, tag and price, and the sidebar opens it', async ({ page }) => {
  await setup(page)
  const requests: URL[] = []
  await page.route(url => url.pathname === '/api/market/listings', route => {
    const url = new URL(route.request().url())
    requests.push(url)
    return route.fulfill({ json: { items: url.searchParams.get('price') === 'paid' ? [] : cards } })
  })
  await page.goto('/market')
  await expect(page.getByRole('heading', { name: '官方精选' })).toBeVisible()
  const grid = page.getByRole('region', { name: '提示词包' })
  await expect(grid.getByRole('link')).toHaveCount(3)
  await expect(grid.getByText('50 积分')).toBeVisible()
  await expect(grid.getByText('免费', { exact: true })).toBeVisible()

  await page.getByRole('tab', { name: '制片包' }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('kind')).toBe('studio')
  await page.getByRole('group', { name: '标签' }).getByRole('button', { name: '悬疑' }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('tagIds')).toBe('tag-mystery')
  await page.getByRole('combobox', { name: '价格' }).click()
  await page.getByRole('option', { name: '付费' }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('price')).toBe('paid')
  await expect(page.getByText('没有符合条件的提示词包')).toBeVisible()
  await page.screenshot({ path: 'temp/creative-market/market-desktop.png', fullPage: true })
})

test('buying a listing confirms price and balance, then the main action turns into using it', async ({ page }) => {
  await setup(page)
  let owned = false
  let paid: unknown
  await page.route(url => url.pathname === '/api/market/listings/listing-a', route => route.fulfill({ json: { item: detail(owned) } }))
  await page.route(url => url.pathname === '/api/market/listings/listing-a/reviews', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/market/listings/listing-a/purchase', route => {
    paid = route.request().postDataJSON()
    owned = true
    return route.fulfill({ json: { item: { id: 'purchase-1', orderNo: 'M001', listing: { id: 'listing-a', kind: 'script', locale: 'zh-Hans', title: cards[0]!.title, visibility: 'public', status: 'published', cover: null },
      price: 50, status: 'active', settlementStatus: 'pending', refundAmount: 0, shellPackageId: 'playbook-shell', shellRemoved: false, createdAt: stamp } } })
  })
  await page.goto('/market/listing-a')
  await expect(page.getByRole('heading', { name: '悬疑短剧方法', level: 1 })).toBeVisible()
  await expect(page.getByText('剩余 4 / 5')).toBeVisible()
  await page.getByRole('tab', { name: '覆盖范围' }).click()
  await expect(page.getByText('分集梗概')).toBeVisible()

  await page.getByRole('button', { name: '购买', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '购买提示词包' })
  await expect(dialog.getByText('120', { exact: true })).toBeVisible()
  await expect(dialog.getByText('70', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '支付 50 积分' }).click()
  await expect.poll(() => paid).toEqual({ expectedPrice: 50 })
  await expect(page.getByText('购买成功，已加入你的提示词包。')).toBeVisible()
  await expect(page.getByRole('link', { name: '去使用' })).toHaveAttribute('href', '/script/methods')
  await page.screenshot({ path: 'temp/creative-market/listing-owned.png', fullPage: true })
})

test('admins tune the market rules with presets and save them with the revision', async ({ page }) => {
  await setup(page)
  let saved: { config?: typeof policy; expectedRevision?: number } | undefined
  await page.route(url => url.pathname === '/api/admin/market/policy', route => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: { item: { config: saved!.config, defaults: policy, source: 'database', revision: 4, updatedAt: stamp } } })
    }
    return route.fulfill({ json: { item: { config: policy, defaults: policy, source: 'database', revision: 3, updatedAt: stamp } } })
  })
  await page.goto('/admin/market/settings')
  await expect(page.getByRole('heading', { name: '市场设置', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '管理后台' }).getByRole('link', { name: '上架审核' })).toBeVisible()
  await page.getByRole('switch', { name: '开放创意市场' }).click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => saved?.expectedRevision).toBe(3)
  expect(saved?.config?.enabled).toBe(false)
  await expect(page.getByText('已保存')).toBeVisible()
})

test('an empty market invites the first seller, and the sell entry stays in the toolbar', async ({ page }) => {
  await setup(page)
  await page.route(url => url.pathname === '/api/market/listings', route => route.fulfill({ json: { items: [] } }))
  await page.goto('/market')
  await expect(page.getByRole('heading', { name: '创意市场里还没有剧本包' })).toBeVisible()
  await expect(page.getByRole('button', { name: '上架剧本包' })).toBeVisible()
  await expect(page.getByText('每笔收入在成交 7 天后计入你的积分。')).toBeVisible()
  await expect(page.getByRole('link', { name: '上架我的包' })).toHaveAttribute('href', '/account/market/listings')
  await page.getByRole('button', { name: '看看制片包' }).click()
  await expect(page.getByRole('heading', { name: '创意市场里还没有制片包' })).toBeVisible()
})

test('without the right to sell, the creator center offers membership once', async ({ page }) => {
  await setup(page)
  await page.unroute(url => url.pathname === '/api/market/access')
  await page.route(url => url.pathname === '/api/market/access', route => route.fulfill({ json: { item: { ...policy, canSell: false } } }))
  await page.route(url => url.pathname === '/api/market/seller/listings', route => route.fulfill({ json: { items: [], overview: { pendingIncome: 0, settledIncome: 0, orders: 0, listings: 0 } } }))
  await page.goto('/account/market/listings')
  await expect(page.getByRole('heading', { name: '还没有上架的提示词包' })).toBeVisible()
  await expect(page.getByRole('link', { name: '开通会员后上架' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '上架新包' })).toHaveCount(0)
})

test('a studio listing with nothing to sell leads to a new prompt package on its own tab', async ({ page }) => {
  await setup(page)
  const listing = { id: 's1', kind: 'studio', locale: null, title: '', status: 'draft', visibility: 'hidden', price: 0, cover: null, versionNo: 0, hasDraft: true,
    salesCount: 0, ratingAvg: 0, ratingCount: 0, updatedAt: stamp, draft: {}, versions: [], firstPublishedAt: null }
  await page.route(url => url.pathname === '/api/market/seller/listings/s1', route => route.fulfill({ json: { item: listing } }))
  await page.route(url => url.pathname === '/api/market/sources', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/agent/prompt-packages', route => route.fulfill({ json: { items: [] } }))
  await page.goto('/account/market/listings/s1')
  await expect(page.getByRole('heading', { name: '还没有可上架的制片提示词包' })).toBeVisible()
  await expect(page.getByRole('button', { name: '下一步' })).toBeDisabled()
  await page.getByRole('link', { name: '去新建制片提示词包' }).click()
  await expect(page.getByRole('dialog', { name: '新建提示词包' })).toBeVisible()
  await expect(page).toHaveURL(/\/account\/agent\?tab=packages$/)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tab', { name: '制片提示词包', selected: true })).toBeVisible()
})

test('the market and a listing stay inside a phone-width viewport', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(url => url.pathname === '/api/market/listings', route => route.fulfill({ json: { items: cards } }))
  await page.route(url => url.pathname === '/api/market/listings/listing-a', route => route.fulfill({ json: { item: detail(false) } }))
  for (const path of ['/market', '/market/listing-a']) {
    await page.goto(path)
    await expect(page.getByText('悬疑短剧方法').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  }
  await page.screenshot({ path: 'temp/creative-market/listing-mobile.png', fullPage: true })
})

const coverSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="silver"/></svg>'
const sellerCard = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, kind: 'studio', locale: 'zh-Hans', title: id, status, visibility: 'hidden', price: 0,
  cover: { card: `/api/market/listings/${id}/cover/card?v=cover-1`, hero: `/api/market/listings/${id}/cover/hero?v=cover-2` },
  versionNo: status === 'draft' ? 0 : 1, hasDraft: status === 'draft', canDelete: status === 'draft', archivedAt: null as string | null,
  salesCount: 0, ratingAvg: 0, ratingCount: 0, updatedAt: stamp, ...extra,
})

async function setupListingEditor(page: Page, options: { locale?: string; status?: 'draft' | 'published' | 'removed'; rejected?: boolean; beforeSubmit?: () => Promise<void> } = {}) {
  await setup(page, options.locale)
  const status = options.status ?? 'draft'
  const original: MarketDraft = { sourcePackageId: 'source-1', title: '保留的商品', summary: '保留的说明', price: 0, visibility: 'hidden', cover: { cardMediaId: 'card', heroMediaId: 'hero' } }
  let draft = { ...original }
  let archivedAt: string | null = null
  const writes: string[] = []
  const item = () => ({
    ...sellerCard('editor-check', status, { versionNo: options.rejected || status !== 'draft' ? 1 : 0, canDelete: status === 'draft' && !options.rejected, hasDraft: true, archivedAt }),
    title: draft.title, draft, versions: [], firstPublishedAt: status === 'published' ? stamp : null,
    ...(options.rejected ? { lastRejected: { ...version, status: 'rejected', rejectReason: '请修改' } } : {}),
  })
  await page.route(url => url.pathname === '/api/market/sources', route => route.fulfill({ json: { items: [{
    id: 'source-1', kind: 'studio', name: '原始提示词包', description: '', locale: 'zh-Hans', moduleCount: 1, updatedAt: stamp, coverage: { chains: ['conversation.general'] },
  }] } }))
  await page.route(url => /^\/api\/media-objects\/[^/]+\/content$/.test(url.pathname) || /\/cover\/(card|hero)$/.test(url.pathname), route => route.fulfill({ contentType: 'image/svg+xml', body: coverSvg }))
  await page.route(url => url.pathname === '/api/market/seller/listings/editor-check', route => route.fulfill({ json: { item: item() } }))
  await page.route(url => url.pathname === '/api/market/seller/listings/editor-check/draft', route => {
    if (route.request().method() === 'PUT') {
      writes.push('save')
      draft = route.request().postDataJSON().draft
      return route.fulfill({ json: { item: item() } })
    }
    writes.push('discard')
    if (status === 'draft') archivedAt = stamp
    else draft = { ...original }
    return route.fulfill({ json: { deleted: false } })
  })
  for (const action of ['archive', 'unarchive']) {
    await page.route(url => url.pathname === `/api/market/seller/listings/editor-check/${action}`, route => {
      writes.push(action)
      archivedAt = action === 'archive' ? stamp : null
      return route.fulfill({ json: { item: item() } })
    })
  }
  await page.route(url => url.pathname === '/api/market/seller/listings/editor-check/submit', async route => {
    expect(route.request().postDataJSON()).toEqual({ originalDeclared: true })
    writes.push('submit')
    await options.beforeSubmit?.()
    return route.fulfill({ json: { item: item() } })
  })
  await page.route(url => url.pathname === '/api/market/seller/listings', route => {
    const archived = new URL(route.request().url()).searchParams.get('archived') === 'true'
    return route.fulfill({ json: { items: archived === Boolean(archivedAt) ? [item()] : [], overview: { pendingIncome: 0, settledIncome: 0, orders: 0, listings: 1 } } })
  })
  await page.goto('/account/market/listings/editor-check')
  return { writes, get draft() { return draft } }
}

for (const rejected of [false, true]) {
  test(`abandoning a ${rejected ? 'rejected' : 'new'} draft keeps the newest edits in the archive and allows restoration`, async ({ page }) => {
    const state = await setupListingEditor(page, { rejected })
    await page.getByRole('navigation', { name: '步骤' }).getByRole('button', { name: /展示信息$/ }).click()
    await page.getByRole('textbox', { name: /^标题/ }).fill('放弃前的最新标题')
    await page.getByRole('button', { name: '放弃草稿', exact: true }).click()
    await expect(page.getByRole('heading', { name: '商品已归档', exact: true })).toBeVisible()
    expect(state.draft.title).toBe('放弃前的最新标题')
    expect(state.writes.at(-1)).toBe('discard')
    await page.getByRole('link', { name: '创作者中心', exact: true }).and(page.locator('[data-slot="button"]')).click()
    await expect(page.getByRole('row').filter({ hasText: '放弃前的最新标题' })).toHaveCount(0)
    await page.getByRole('tab', { name: '已归档', exact: true }).click()
    const row = page.getByRole('row').filter({ hasText: '放弃前的最新标题' })
    await expect(row).toBeVisible()
    await row.click()
    await page.getByRole('button', { name: '取消归档', exact: true }).click()
    await expect(page.getByRole('button', { name: '放弃草稿', exact: true })).toBeVisible()
    await page.getByRole('navigation', { name: '步骤' }).getByRole('button', { name: /展示信息$/ }).click()
    await expect(page.getByRole('textbox', { name: /^标题/ })).toHaveValue('放弃前的最新标题')
  })
}

test('discarding changes on a published package keeps it outside the archive', async ({ page }) => {
  const state = await setupListingEditor(page, { status: 'published' })
  await page.getByRole('navigation', { name: '步骤' }).getByRole('button', { name: /展示信息$/ }).click()
  await page.getByRole('textbox', { name: /^标题/ }).fill('不需要的改动')
  await page.getByRole('button', { name: '放弃草稿', exact: true }).click()
  await expect(page.getByRole('textbox', { name: /^标题/ })).toHaveValue('保留的商品')
  await expect(page.getByRole('button', { name: '下架', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '商品已归档', exact: true })).toHaveCount(0)
  expect(state.writes).toContain('discard')
})

test('removed package details offer archiving and retain the removal after restoration', async ({ page }) => {
  await setupListingEditor(page, { status: 'removed' })
  await expect(page.getByRole('heading', { name: '已删除', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await page.getByRole('button', { name: '归档', exact: true }).click()
  await expect(page.getByRole('heading', { name: '商品已归档', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '取消归档', exact: true }).click()
  await expect(page.getByRole('heading', { name: '已删除', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '提交审核', exact: true })).toHaveCount(0)
})

for (const locale of ['zh-Hans', 'en']) {
  test(`the originality reminder explains blocked review and focuses the declaration in ${locale}`, async ({ page }) => {
    let finishSubmit!: () => void
    const submitting = new Promise<void>(resolve => { finishSubmit = resolve })
    const state = await setupListingEditor(page, { locale, beforeSubmit: () => submitting })
    const zh = locale === 'zh-Hans'
    if (zh) await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('navigation', { name: zh ? '步骤' : 'Steps', exact: true }).getByRole('button').last().click()
    const submit = page.getByRole('button', { name: zh ? '提交审核' : 'Submit for review', exact: true })
    const declaration = page.getByRole('checkbox', { name: zh ? '我声明此提示词包为本人原创，未抄袭他人作品。' : "I declare this package is my own original work and does not copy anyone else's." })
    await expect(declaration).not.toBeChecked()
    await expect(submit).toBeEnabled()
    await submit.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('heading', { name: zh ? '请先完成原创声明' : 'Confirm your original work first' })).toBeVisible()
    expect(state.writes).not.toContain('submit')
    expect(state.writes).not.toContain('save')
    const styles = await dialog.evaluate(element => ({ radius: getComputedStyle(element).borderRadius, border: getComputedStyle(element).borderTopWidth, actionHeight: getComputedStyle(element.querySelector('[data-slot="alert-dialog-action"]')!).height }))
    expect(styles).toEqual({ radius: '6px', border: '1px', actionHeight: '32px' })
    expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
    await page.screenshot({ path: `temp/creative-market/originality-reminder-${locale}.png`, fullPage: true })
    await dialog.getByRole('button', { name: zh ? '去确认声明' : 'Go to declaration', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(declaration).toBeFocused()
    await expect(declaration).not.toBeChecked()
    const declarationLabel = declaration.locator('..')
    await expect(declarationLabel).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    expect(await declaration.evaluate(element => getComputedStyle(element).boxShadow)).not.toBe('none')
    await page.screenshot({ path: `temp/creative-market/originality-highlight-${locale}.png`, fullPage: true })
    if (zh) {
      await expect(declarationLabel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)', { timeout: 6000 })
      await submit.click()
      await dialog.getByRole('button', { name: '去确认声明', exact: true }).click()
      await expect(declarationLabel).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    }
    await declaration.check()
    await expect(declarationLabel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await submit.click()
    await expect.poll(() => state.writes.filter(action => action === 'submit').length).toBe(1)
    await expect(submit).toBeDisabled()
    finishSubmit()
    await expect(page).toHaveURL(/\/account\/market\/listings$/)
    expect(state.writes.filter(action => action === 'submit')).toHaveLength(1)
  })
}

test('creator listings delete drafts and archive or restore delisted and removed packages using existing menus and dialogs', async ({ page }) => {
  await setup(page)
  const draft = sellerCard('草稿商品', 'draft')
  const delisted = sellerCard('已下架商品', 'delisted')
  const published = sellerCard('在售商品', 'published')
  const removed = sellerCard('已删除商品', 'removed')
  let items = [draft, delisted, published, removed]
  const actions: string[] = []
  await page.route(url => /^\/api\/market\/listings\/.+\/cover\//.test(url.pathname), route => route.fulfill({ contentType: 'image/svg+xml', body: coverSvg }))
  await page.route(url => url.pathname === '/api/market/seller/listings', route => {
    const archived = new URL(route.request().url()).searchParams.get('archived') === 'true'
    return route.fulfill({ json: { items: items.filter(item => Boolean(item.archivedAt) === archived), overview: { pendingIncome: 0, settledIncome: 0, orders: 0, listings: items.length } } })
  })
  await page.route(url => /^\/api\/market\/seller\/listings\/.+/.test(url.pathname), route => {
    const parts = new URL(route.request().url()).pathname.split('/').map(decodeURIComponent)
    const id = parts[5]!
    const item = items.find(item => item.id === id)!
    if (route.request().method() === 'DELETE') {
      actions.push('delete')
      items = items.filter(item => item.id !== id)
      return route.fulfill({ json: { deleted: true } })
    }
    const kind = parts[6]
    actions.push(kind!)
    item.archivedAt = kind === 'archive' ? stamp : null
    return route.fulfill({ json: { item: { ...item, draft: {}, versions: [], firstPublishedAt: stamp } } })
  })
  await page.goto('/account/market/listings')
  const row = (name: string) => page.getByRole('row').filter({ hasText: name })
  await expect(row('草稿商品').locator('img')).toBeVisible()
  await row('在售商品').getByRole('button', { name: '更多' }).click()
  await expect(page.getByRole('menuitem', { name: '归档', exact: true })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: '删除草稿' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await row('草稿商品').getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '删除草稿' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByText('删除草稿？')).toBeVisible()
  const styles = await dialog.evaluate(element => {
    const modal = getComputedStyle(element)
    const button = getComputedStyle(element.querySelector('[data-slot="alert-dialog-action"]')!)
    const probe = document.createElement('div')
    probe.style.backgroundColor = 'var(--popover)'
    document.body.append(probe)
    const expectedBackground = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { radius: modal.borderRadius, border: modal.borderTopWidth, background: modal.backgroundColor, expectedBackground, buttonHeight: button.height }
  })
  expect(styles).toMatchObject({ radius: '6px', border: '1px', buttonHeight: '32px' })
  expect(styles.background).toBe(styles.expectedBackground)
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(actions).toEqual([])
  await row('草稿商品').getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '删除草稿' }).click()
  await dialog.getByRole('button', { name: '删除草稿', exact: true }).click()
  await expect(row('草稿商品')).toHaveCount(0)
  await row('已下架商品').getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '归档', exact: true }).click()
  await expect(dialog.getByText(/订单和买家已有的授权将保留/)).toBeVisible()
  await dialog.getByRole('button', { name: '归档', exact: true }).click()
  await expect(row('已下架商品')).toHaveCount(0)
  await page.getByRole('tab', { name: '已归档', exact: true }).click()
  await expect(row('已下架商品')).toBeVisible()
  await row('已下架商品').getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '取消归档' }).click()
  await expect(page.getByText('还没有归档商品', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: '我的商品', exact: true }).click()
  await expect(row('已下架商品')).toBeVisible()
  await expect(row('已下架商品').getByText('已下架', { exact: true })).toBeVisible()
  await row('已删除商品').getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '归档', exact: true }).click()
  await dialog.getByRole('button', { name: '归档', exact: true }).click()
  await expect(row('已删除商品')).toHaveCount(0)
  await page.getByRole('tab', { name: '已归档', exact: true }).click()
  await expect(row('已删除商品').getByText('已删除', { exact: true })).toBeVisible()
  await row('已删除商品').getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '取消归档' }).click()
  await expect(row('已删除商品')).toHaveCount(0)
  await page.getByRole('tab', { name: '我的商品', exact: true }).click()
  await expect(row('已删除商品').getByText('已删除', { exact: true })).toBeVisible()
  expect(actions).toEqual(['delete', 'archive', 'unarchive', 'archive', 'unarchive'])
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false)
  await page.screenshot({ path: 'temp/creative-market/seller-organized-mobile.png', fullPage: true })
})

test('a failed market cover retries with a fresh URL and keeps the image visible', async ({ page }) => {
  await setup(page)
  const paths: string[] = []
  const cover = { card: '/api/market/listings/listing-a/cover/card?v=card-1', hero: '/api/market/listings/listing-a/cover/hero?v=hero-1' }
  await page.route(url => url.pathname === '/api/market/featured', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/market/listings', route => route.fulfill({ json: { items: [card('listing-a', '封面重试', 0, { cover })] } }))
  await page.route(url => url.pathname === '/api/market/listings/listing-a/cover/card', route => {
    const url = new URL(route.request().url())
    paths.push(url.search)
    return route.fulfill(url.searchParams.has('_r') ? { contentType: 'image/svg+xml', body: coverSvg } : { status: 403, body: 'Expired signature' })
  })
  await page.goto('/market')
  const image = page.getByRole('link').filter({ hasText: '封面重试' }).locator('img')
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(120)
  expect(paths).toEqual(['?v=card-1', '?v=card-1&_r=1'])
})

test('pending package covers appear in both the admin review queue and listings', async ({ page }) => {
  await setup(page)
  const cover = { card: '/api/market/versions/pending-v1/cover/card?v=pending-card', hero: '/api/market/versions/pending-v1/cover/hero?v=pending-hero' }
  await page.route(url => url.pathname === '/api/market/versions/pending-v1/cover/card', route => route.fulfill({ contentType: 'image/svg+xml', body: coverSvg }))
  await page.route(url => url.pathname === '/api/admin/market/queue', route => route.fulfill({ json: { items: [{ versionId: 'pending-v1', listingId: 'pending-listing', kind: 'studio', locale: 'zh-Hans', title: '待审商品', seller, cover, versionNo: 1, submittedAt: stamp }] } }))
  await page.route(url => url.pathname === '/api/admin/market/listings', route => route.fulfill({ json: { items: [{ ...sellerCard('pending-listing', 'pending'), title: '待审商品', seller, cover, featuredRank: null, firstPublishedAt: null }] } }))
  for (const path of ['/admin/market/review', '/admin/market/listings']) {
    await page.goto(path)
    const image = page.getByRole('row').filter({ hasText: '待审商品' }).locator('img')
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(120)
  }
})

test('applying a cover waits for the listing draft to persist before reporting success', async ({ page }) => {
  await setup(page)
  let savedDraft: Record<string, unknown> = { sourcePackageId: 'source-1', title: '保存封面', summary: '测试封面关联', visibility: 'hidden', price: 0 }
  let uploads = 0
  let saves = 0
  let completeSave!: () => void
  const saveGate = new Promise<void>(resolve => { completeSave = resolve })
  const item = () => ({ ...sellerCard('cover-save', 'draft', { cover: null }), draft: savedDraft, versions: [], firstPublishedAt: null })
  await page.route(url => url.pathname === '/api/market/seller/listings/cover-save', route => route.fulfill({ json: { item: item() } }))
  await page.route(url => url.pathname === '/api/market/sources', route => route.fulfill({ json: { items: [{
    id: 'source-1', kind: 'studio', name: '保存封面', description: '', locale: 'zh-Hans', moduleCount: 1, updatedAt: stamp, coverage: { chains: ['conversation.general'] },
  }] } }))
  await page.route(url => url.pathname === '/api/media-objects', route => {
    const id = `cover-media-${++uploads}`
    return route.fulfill({ json: { item: {
      id, accountId: 'seller', kind: 'image', status: 'ready', bucket: 'test', storageKey: `users/seller/${id}.webp`, url: `mina://media/${id}`,
      mimeType: 'image/webp', byteSize: 100, origin: 'user_upload', purpose: 'market_cover', retention: 'library', createdAt: stamp, updatedAt: stamp,
    } } })
  })
  await page.route(url => url.pathname === '/api/market/seller/listings/cover-save/draft', async route => {
    saves++
    savedDraft = route.request().postDataJSON().draft
    await saveGate
    await route.fulfill({ json: { item: item() } })
  })
  await page.goto('/account/market/listings/cover-save')
  await page.getByRole('navigation', { name: '步骤' }).getByRole('button', { name: /封面$/ }).click()
  const apply = page.getByRole('button', { name: '使用这个封面' })
  await apply.click()
  await expect.poll(() => saves).toBe(1)
  expect(uploads).toBe(2)
  expect(savedDraft.cover).toMatchObject({ cardMediaId: expect.any(String), heroMediaId: expect.any(String) })
  await expect(page.getByText('封面已保存', { exact: true })).toHaveCount(0)
  await expect(apply).toBeDisabled()
  completeSave()
  await expect(page.getByText('封面已保存', { exact: true })).toBeVisible()
  await expect(apply).toBeEnabled()
})

test('market tags can be deleted with confirmation and keep the existing compact action style', async ({ page }) => {
  await setup(page)
  let items = [
    { id: 'tag-enabled', slug: 'mystery', nameZhHans: '悬疑', nameEn: 'Mystery', scope: 'both', sortOrder: 0, enabled: true },
    { id: 'tag-disabled', slug: 'romance', nameZhHans: '言情', nameEn: 'Romance', scope: 'both', sortOrder: 10, enabled: false },
  ]
  const deletions: string[] = []
  let fail = true
  await page.route(url => url.pathname === '/api/admin/market/tags', route => route.fulfill({ json: { items } }))
  await page.route(url => url.pathname.startsWith('/api/admin/market/tags/'), route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!
    if (route.request().method() !== 'DELETE') return route.fulfill({ status: 405 })
    deletions.push(id)
    if (fail) return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: '删除失败，请重试' } } })
    items = items.filter(tag => tag.id !== id)
    return route.fulfill({ json: { deleted: true } })
  })
  await page.goto('/admin/market/tags')
  const edit = page.getByRole('button', { name: '编辑标签「悬疑」' })
  const remove = page.getByRole('button', { name: '删除标签「悬疑」' })
  const metrics = async (button: typeof edit) => button.evaluate(element => {
    const style = getComputedStyle(element)
    const icon = getComputedStyle(element.querySelector('svg')!)
    return { height: style.height, width: style.width, radius: style.borderRadius, color: style.color, iconWidth: icon.width }
  })
  expect(await metrics(remove)).toEqual(await metrics(edit))
  expect(await metrics(remove)).toMatchObject({ height: '28px', width: '28px', radius: '6px', iconWidth: '16px' })
  await remove.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByText('删除标签？', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/商品、订单和历史审核记录将保留/)).toBeVisible()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(deletions).toEqual([])
  await expect(remove).toBeVisible()
  await remove.click()
  await dialog.getByRole('button', { name: '删除标签', exact: true }).click()
  await expect.poll(() => deletions.length).toBe(1)
  await expect(dialog).toBeVisible()
  // The open modal hides background controls from accessibility queries.
  await expect(page.locator('tbody tr').filter({ hasText: '悬疑' })).toHaveCount(1)
  fail = false
  await dialog.getByRole('button', { name: '删除标签', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(remove).toHaveCount(0)
  await expect(page.getByText('共 1 个标签，0 个启用')).toBeVisible()
  await page.getByRole('button', { name: '删除标签「言情」' }).click()
  await dialog.getByRole('button', { name: '删除标签', exact: true }).click()
  await expect(page.getByText('还没有标签', { exact: true })).toBeVisible()
  expect(deletions).toEqual(['tag-enabled', 'tag-enabled', 'tag-disabled'])
})

test('admin product removal hides the row by default and the removed-status filter brings it back', async ({ page }) => {
  await setup(page)
  let removed = false
  const statuses: Array<string | null> = []
  const item = () => ({ ...sellerCard('remove-filter', removed ? 'removed' : 'published'), title: '待删除测试商品', seller, cover: null, featuredRank: null, firstPublishedAt: stamp })
  await page.route(url => url.pathname === '/api/admin/market/listings', route => {
    const status = new URL(route.request().url()).searchParams.get('status')
    statuses.push(status)
    return route.fulfill({ json: { items: status === 'removed' ? removed ? [item()] : [] : removed ? [] : [item()] } })
  })
  await page.route(url => url.pathname === '/api/admin/market/listings/remove-filter/action', route => {
    expect(route.request().postDataJSON().action).toBe('remove')
    removed = true
    return route.fulfill({ json: { item: item() } })
  })
  await page.goto('/admin/market/listings')
  const row = page.getByRole('row').filter({ hasText: '待删除测试商品' })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('textbox').fill('测试默认筛选')
  await dialog.getByRole('button', { name: '删除', exact: true }).click()
  await expect(row).toHaveCount(0)
  await page.getByRole('combobox', { name: '状态', exact: true }).click()
  await page.getByRole('option', { name: '已删除', exact: true }).click()
  await expect(row).toBeVisible()
  await expect(row.getByText('已删除', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '清除筛选', exact: true }).click()
  await expect(row).toHaveCount(0)
  expect(statuses).toContain('removed')
  expect(statuses[0]).toBeNull()
  // Reset may reuse the fresh default-list cache without another request.
  await expect(page.getByRole('combobox', { name: '状态', exact: true })).toContainText('全部')
})

for (const kind of ['script', 'studio'] as const) {
  test(`${kind} covers accept pasted screenshots and retain the preview, crop and explicit-save flow`, async ({ page }) => {
    await setup(page)
    let savedDraft: Record<string, unknown> = { sourcePackageId: 'source-1', title: '粘贴封面', summary: '剪贴板图片', visibility: 'hidden', price: 0 }
    let uploads = 0
    let finishUpload!: () => void
    const uploadGate = new Promise<void>(resolve => { finishUpload = resolve })
    const item = () => ({ ...sellerCard('paste-cover', 'draft', { kind, cover: null }), draft: savedDraft, versions: [], firstPublishedAt: null })
    await page.route(url => url.pathname === '/api/market/seller/listings/paste-cover', route => route.fulfill({ json: { item: item() } }))
    await page.route(url => url.pathname === '/api/market/sources', route => route.fulfill({ json: { items: [{
      id: 'source-1', kind, name: '粘贴封面', description: '', locale: 'zh-Hans', moduleCount: 1, updatedAt: stamp,
      coverage: kind === 'script' ? { stages: [{ stage: 1, title: '大纲' }] } : { chains: ['conversation.general'] },
    }] } }))
    await page.route(url => url.pathname === '/api/media-objects', async route => {
      const id = `pasted-cover-${++uploads}`
      expect(route.request().postData()).toContain('market_cover')
      await uploadGate
      await route.fulfill({ json: { item: {
        id, accountId: 'seller', kind: 'image', status: 'ready', bucket: 'test', storageKey: `users/seller/${id}.webp`, url: `mina://media/${id}`,
        mimeType: 'image/webp', byteSize: 100, origin: 'user_upload', purpose: 'market_cover', retention: 'library', createdAt: stamp, updatedAt: stamp,
      } } })
    })
    await page.route(url => url.pathname === '/api/market/seller/listings/paste-cover/draft', route => {
      savedDraft = route.request().postDataJSON().draft
      return route.fulfill({ json: { item: item() } })
    })
    await page.goto('/account/market/listings/paste-cover')
    const steps = page.getByRole('navigation', { name: '步骤' })
    await steps.getByRole('button', { name: /封面$/ }).click()
    expect(await pasteImage(page, { type: 'application/pdf', name: 'document.pdf' })).toBe(false)
    const theme = page.getByRole('textbox')
    await theme.focus()
    expect(await pasteImage(page, { text: '普通文字' })).toBe(false)
    await expect(page.getByRole('img', { name: '封面预览' })).toBeVisible()
    // The step button keeps focus after opening this surface; a paste still belongs to it.
    await steps.getByRole('button', { name: /封面$/ }).focus()
    expect(await pasteImage(page)).toBe(true)
    const crop = page.getByRole('button', { name: '选择裁剪中心' })
    await expect(crop).toBeVisible()
    await expect.poll(() => crop.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(96)
    await expect(page.getByText('clipboard.png', { exact: true })).toBeVisible()
    const textStyle = (element: Element) => {
      const style = getComputedStyle(element)
      return { fontSize: style.fontSize, lineHeight: style.lineHeight, color: style.color }
    }
    const pasteHintStyle = await page.getByText('复制图片后，在封面区域按 Ctrl/⌘+V 粘贴。', { exact: true }).evaluate(textStyle)
    expect(pasteHintStyle).toMatchObject({ fontSize: '12px', lineHeight: '20px' })
    expect(pasteHintStyle).toEqual(await page.getByText('点击图片选择 3:2 裁剪保留的中心。', { exact: true }).evaluate(textStyle))
    expect(uploads).toBe(0)
    await crop.click({ position: { x: 30, y: 30 } })
    await page.getByRole('button', { name: '使用这个封面' }).click()
    await expect.poll(() => uploads).toBe(2)
    expect(await pasteImage(page, { name: 'busy.png' })).toBe(false)
    await expect(page.getByText('clipboard.png', { exact: true })).toBeVisible()
    finishUpload()
    await expect(page.getByText('封面已保存', { exact: true })).toBeVisible()
    expect(savedDraft.cover).toEqual({ cardMediaId: expect.any(String), heroMediaId: expect.any(String) })
    await steps.getByRole('button', { name: /选择包$/ }).click()
    expect(await pasteImage(page, { name: 'outside.png' })).toBe(false)
    expect(uploads).toBe(2)
  })
}
