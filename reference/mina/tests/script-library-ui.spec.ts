import { test, expect } from '@playwright/test'
import { themeTokens } from './ui-theme'

const harness = '/src/test-harnesses/script-library/index.html'
const now = '2026-09-07T00:00:00.000Z'

const playbook = {
  accountId: 'account', createdAt: now, description: '', id: 'playbook', isDefault: true,
  locale: 'zh-Hans', name: 'Mina Method', revision: 1, updatedAt: now,
}
const methodChoice = { ...playbook, available: true, isSystem: true, privatePrompts: false, readable: false, source: 'system' }

test('creating a script asks only for its fields, without hints or overflow', async ({ page }) => {
  const errors: string[] = []
  const created: unknown[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route('**/api/script-playbook-choices?*', route => route.fulfill({ json: { defaultItem: methodChoice, items: [methodChoice] } }))
  await page.route('**/api/scripts**', async (route) => {
    if (route.request().method() !== 'POST') {
      return route.fulfill({ json: { items: [] } })
    }
    created.push(route.request().postDataJSON())
    return route.fulfill({ json: { item: { accountId: 'account', batchSize: 5, createdAt: now, id: 'script_new', locale: 'zh-Hans', status: 'drafting', title: '夏日的最后一封信', updatedAt: now } } })
  })
  await page.setViewportSize({ height: 900, width: 1280 })
  await page.goto(harness)

  await page.getByRole('button', { name: '新建剧本' }).first().click()
  const dialog = page.getByRole('dialog')

  // The fields carry their own names; nothing explains itself around them.
  await expect(dialog.getByPlaceholder('例如：夏日的最后一封信')).toBeVisible()
  await expect(dialog.getByText('起个名字就能开始', { exact: false })).toHaveCount(0)
  await expect(dialog.getByText('可留空')).toHaveCount(0)
  await expect(dialog.getByText('默认方法已预选', { exact: false })).toHaveCount(0)
  await expect(dialog.locator('#script-locale')).toHaveAttribute('title', '创建后不可更改。')
  // Language and method are the same well as the other fields, at the same height.
  for (const field of ['#script-title', '#script-locale', '#script-playbook']) {
    await expect(dialog.locator(field)).toHaveCSS('height', '32px')
  }
  const wells = await Promise.all(['#script-input', '#script-locale', '#script-playbook'].map(field => dialog.locator(field).evaluate(node => getComputedStyle(node).backgroundColor)))
  expect(new Set(wells).size).toBe(1)
  // The dialog body never scrolls sideways, and at this size not at all.
  const body = dialog.locator('form').locator('..')
  expect(await body.evaluate(node => ({ x: node.scrollWidth <= node.clientWidth, y: node.scrollHeight <= node.clientHeight }))).toEqual({ x: true, y: true })
  await expect(dialog.locator('#script-playbook')).toContainText('Mina Method')
  await expect(dialog.getByRole('button', { name: '新建剧本' })).toBeDisabled()

  await dialog.getByLabel('剧本名称').fill('夏日的最后一封信')
  await dialog.getByLabel('初始创意或素材').fill('一个关于夏天结束的故事。')
  await expect(dialog.getByText('12 字')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('create-script-dialog.png') })

  // Cancelling keeps the material for the next time the dialog opens.
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: '新建剧本' }).first().click()
  await expect(dialog.getByLabel('初始创意或素材')).toHaveValue('一个关于夏天结束的故事。')
  await expect(dialog.getByText('12 字')).toBeVisible()
  await dialog.getByLabel('剧本名称').fill('夏日的最后一封信')

  await dialog.getByLabel('写作语言').click()
  await page.getByRole('option', { name: '英语' }).click()

  await dialog.getByRole('button', { name: '新建剧本' }).click()
  await expect.poll(() => created.length).toBe(1)
  expect(created[0]).toMatchObject({
    initialInput: '一个关于夏天结束的故事。',
    locale: 'en',
    title: '夏日的最后一封信',
  })
  // An untouched preselection is resolved on the server at creation time.
  expect(created[0]).not.toHaveProperty('playbookId')
  expect(errors).toEqual([])
})

for (const theme of ['light', 'dark'] as const) test(`a script can choose another method without changing the new-script default (${theme})`, async ({ page }, testInfo) => {
  const created: unknown[] = [], errors: string[] = [], searches: string[] = []
  const chosen = { ...methodChoice, id: 'private-method', name: '悬疑方法 B', description: '强钩子的私人方法', isDefault: false, isSystem: false,
    source: 'market', privatePrompts: true }
  const unavailable = { ...chosen, id: 'expired-method', name: '过期方法', available: false }
  const more = { ...methodChoice, id: 'another-method', name: '方法 C', isDefault: false }
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/script-playbook-choices?*', route => {
    const query = new URL(route.request().url()).searchParams
    const search = query.get('search') ?? ''
    searches.push(search)
    return route.fulfill({ json: { defaultItem: methodChoice,
      items: search ? [chosen] : query.has('cursor') ? [more] : [methodChoice, chosen, unavailable],
      ...(!search && !query.has('cursor') ? { nextCursor: unavailable.id } : {}),
    } })
  })
  await page.route('**/api/scripts', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: [] } })
    const input = route.request().postDataJSON(); created.push(input)
    return route.fulfill({ json: { item: { ...input, accountId: 'account', batchSize: 5, createdAt: now, id: 'script_new', status: 'drafting', updatedAt: now } } })
  })
  await page.setViewportSize({ height: 900, width: 1280 })
  await page.goto(harness)
  await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark')
  await page.getByRole('button', { name: '新建剧本' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('剧本名称').fill('选择自己的方法')
  const trigger = dialog.locator('#script-playbook')
  await expect(trigger).toContainText('Mina Method')
  await trigger.click()
  const defaultRow = page.getByRole('option', { name: /Mina Method/ })
  await expect(defaultRow).toHaveAttribute('data-checked', 'true')
  await expect(defaultRow).toContainText('新剧本默认')
  await expect(page.getByRole('option', { name: /过期方法/ })).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('button', { name: '加载更多' }).click()
  await expect(page.getByRole('option', { name: /方法 C/ })).toBeVisible()
  await page.getByPlaceholder('搜索方法包').fill('悬疑')
  await expect.poll(() => searches.at(-1)).toBe('悬疑')
  await expect(page.getByRole('option')).toHaveCount(1)
  await expect(page.getByRole('option', { name: /悬疑方法 B/ })).toContainText('提示词私有')
  await page.getByRole('option', { name: /悬疑方法 B/ }).click()
  await expect(trigger).toContainText('悬疑方法 B')
  await trigger.click()
  await expect(defaultRow).toHaveAttribute('data-checked', 'false')
  await expect(defaultRow).toContainText('新剧本默认')
  const selectedRow = page.getByRole('option', { name: /悬疑方法 B/ })
  await expect(selectedRow).toHaveAttribute('data-checked', 'true')
  await expect(selectedRow).not.toContainText('新剧本默认')
  await expect(selectedRow.locator('svg').last()).toHaveCSS('opacity', '1')
  await expect(defaultRow.locator('svg').last()).toHaveCSS('opacity', '0')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('script-method-picker-mobile.png') })
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  // Measure the resting field after closing its hover surface.
  await page.mouse.move(0, 0)
  await expect(trigger).toHaveCSS('height', '32px')
  await expect(trigger).toHaveCSS('border-radius', '6px')
  await expect(trigger).toHaveCSS('font-size', '14px')
  await expect(trigger).toHaveCSS('background-color', themeTokens[theme].muted)
  await dialog.getByRole('button', { name: '新建剧本' }).click()
  await expect.poll(() => created.length).toBe(1)
  expect(created[0]).toMatchObject({ playbookId: chosen.id, title: '选择自己的方法' })
  expect(errors).toEqual([])
})

test('the method library is a board: default state on the cover, actions in one menu, a matching new card', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: {} }))
  await page.route('**/api/script-playbooks', (route) => route.fulfill({ json: { items: [
    { ...playbook, description: '默认的四阶段写作方法', isSystem: true },
    { ...playbook, id: 'mine', isDefault: false, name: '悬疑短剧', description: '强钩子、快节奏的分集方法' },
  ] } }))
  await page.setViewportSize({ height: 900, width: 1280 })
  await page.goto(`${harness}?methods`)
  await expect(page.getByRole('heading', { name: '剧本方法库' })).toBeVisible()
  const cards = page.locator('article')
  await expect(cards).toHaveCount(2)
  await expect(cards.filter({ hasText: 'Mina Method' })).toContainText('默认')
  await expect(page.getByRole('button', { name: /新建方法包/ })).toHaveCount(2)
  await cards.filter({ hasText: '悬疑短剧' }).getByRole('button', { name: '悬疑短剧 的更多操作' }).click()
  await expect(page.getByRole('menuitem', { name: '设为默认' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '删除方法包' })).toBeVisible()
  await page.screenshot({ path: 'temp/playbook-library-menu.png' })
  await page.keyboard.press('Escape')
  await page.screenshot({ path: 'temp/playbook-library.png' })
})

test('a new method starts blank; building on an existing one, the system method included, is a copy', async ({ page }) => {
  const posts: unknown[] = []
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: {} }))
  await page.route('**/api/script-playbooks', (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON())
      return route.fulfill({ status: 201, json: { item: { ...playbook, id: 'copy', isDefault: false, name: 'Mina Method（副本）' } } })
    }
    return route.fulfill({ json: { items: [{ ...playbook, description: '默认的四阶段写作方法', isSystem: true }] } })
  })
  await page.setViewportSize({ height: 900, width: 1280 })
  await page.goto(`${harness}?methods`)
  await page.getByRole('button', { name: /新建方法包/ }).first().click()
  await expect(page.getByRole('dialog')).toContainText('新建的方法包从一个空白阶段开始')
  await page.keyboard.press('Escape')
  await page.locator('article').getByRole('button', { name: 'Mina Method 的更多操作' }).click()
  await page.getByRole('menuitem', { name: '创建副本' }).click()
  await expect.poll(() => posts.length).toBe(1)
  expect(posts[0]).toMatchObject({ mode: 'fork', name: 'Mina Method（副本）', sourceId: 'playbook', locale: 'zh-Hans' })
})
