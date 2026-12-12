import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-04T08:00:00.000Z'
const earlier = '2026-10-01T08:00:00.000Z'
const user = { id: 'u', username: 'mina', displayName: 'Mina', email: 'a@example.test', createdAt: now, updatedAt: now, role: 'user' }
const canvas = (id: string, name: string, updatedAt = now) => ({ id, accountId: 'account', name, version: 1, createdAt: earlier, updatedAt })
const group = (id: string, name: string, workflows: ReturnType<typeof canvas>[], isSeries = false) => ({ id, accountId: 'account', name, isSeries, workflows, createdAt: earlier, updatedAt: now })
const script = (id: string, title: string, logline: string) => ({ id, accountId: 'account', title, logline, status: 'drafting', locale: 'zh-Hans', batchSize: 5, createdAt: earlier, updatedAt: now })

async function setup(page: Page) {
  const auth = { session: { id: 's', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', (route) => route.fulfill({ json: { user } }))
  await page.route((url) => url.pathname === '/api/projects/overview', (route) => route.fulfill({ json: {
    projects: [
      group('g1', '夏季短片', [canvas('c3', '夏夜追光'), canvas('c4', '海边分镜', earlier)]),
      group('g2', '品牌片', [canvas('c5', '新品发布')]),
      group('s1', '夏花·夏日余音', [], true),
      group('s2', '天命', [], true),
    ],
    ungroupedWorkflows: [canvas('c1', '夏花'), canvas('c2', '天命', earlier)],
  } }))
  await page.route((url) => url.pathname === '/api/scripts', (route) => route.fulfill({ json: { items: [
    script('sc1', '夏日的最后一封信', '少女在旧书店收到一封二十年前的信。'),
    script('sc2', '雨季', '两个陌生人在车站避雨，发现彼此的过去。'),
    script('sc3', '天命', '一个关于夏天与离别的故事。'),
  ] } }))
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('free canvases: one result list across groups, matches marked, and a miss creates what it named', async ({ page }) => {
  await setup(page)
  await page.goto('/projects')
  const search = page.getByRole('textbox', { name: '搜索画布和画布组' })
  await expect(search).toBeVisible()
  await page.screenshot({ path: 'temp/search-projects-rest.png' })

  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await search.fill('夏')
  const results = page.getByRole('region', { name: '搜索结果' })
  await expect(results).toBeVisible()
  // The group by its name, the ungrouped canvas, and the canvas inside a group — named with its group.
  await expect(results.locator('article')).toHaveCount(3)
  await expect(results.getByRole('heading', { name: /画布组/ })).toBeVisible()
  await expect(results.locator('article').filter({ hasText: '夏夜追光' })).toContainText('夏季短片')
  await expect(results.locator('mark').first()).toHaveText('夏')
  await expect(page.getByRole('button', { name: '新建画布「夏」' })).toBeVisible()
  await expect(page).toHaveURL(/q=%E5%A4%8F/)
  await page.screenshot({ path: 'temp/search-projects-results.png' })

  await search.fill('不存在的画布')
  await expect(page.getByText('没有找到「不存在的画布」')).toBeVisible()
  await page.screenshot({ path: 'temp/search-projects-empty.png' })
  await page.getByRole('button', { name: '新建画布「不存在的画布」' }).click()
  await expect(page.getByRole('dialog', { name: '新建画布' }).getByRole('textbox').first()).toHaveValue('不存在的画布')
  await page.keyboard.press('Escape')

  await search.focus()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(page.getByRole('region', { name: '搜索结果' })).toHaveCount(0)
})

test('the script library searches titles and loglines', async ({ page }) => {
  await setup(page)
  await page.goto('/script')
  const search = page.getByRole('textbox', { name: '搜索剧本标题和梗概' })
  await page.screenshot({ path: 'temp/search-scripts-rest.png' })
  await search.fill('夏')
  // "天命" matches by its logline, not its title.
  await expect(page.locator('article')).toHaveCount(2)
  await expect(page.locator('article').filter({ hasText: '天命' })).toBeVisible()
  await page.screenshot({ path: 'temp/search-scripts-results.png' })
  await search.fill('旧书店 信')
  await expect(page.locator('article')).toHaveCount(1)
})

test('the studio searches its series by name', async ({ page }) => {
  await setup(page)
  await page.goto('/studio?q=%E5%A4%8F')
  // The production counterpart of the script library's method library.
  await expect(page.getByRole('link', { name: '制片提示词包' })).toHaveAttribute('href', '/account/agent?tab=packages')
  const search = page.getByRole('textbox', { name: '搜索剧集' })
  await expect(search).toHaveValue('夏')
  await expect(page.locator('article')).toHaveCount(1)
  await expect(page.locator('article')).toContainText('夏花·夏日余音')
  await page.screenshot({ path: 'temp/search-studio-results.png' })
  await search.fill('不存在')
  await expect(page.getByRole('button', { name: '新建剧集「不存在」' })).toBeVisible()
  await page.screenshot({ path: 'temp/search-studio-empty.png' })
})
