import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-04T12:00:00.000Z'
const harness = '/src/test-harnesses/prompt-privacy/index.html'
const pack = (patch: Record<string, unknown>) => ({ accountId: 'account', description: '', isActive: false, moduleCount: 0, createdAt: now, updatedAt: now, ...patch })
const chain = (key: string, family: string) => {
  const id = `agent_chain_${key.replace('.', '_')}`
  return { key, family, defaultHistoryEnabled: true, resultKind: 'text', titleMessageKey: `${id}_title`, descriptionMessageKey: `${id}_description` }
}

async function setup(page: Page) {
  const saved: unknown[] = []
  let modules = [
    { id: 'm1', accountId: 'account', packageId: 'mine', chainKey: 'writing.storyboard', locale: 'zh-Hans', name: '镜头节奏', content: '每个镜头控制在 3 到 6 秒，动作衔接要连贯。', isEnabled: true, sortOrder: 0, createdAt: now, updatedAt: now },
    { id: 'm2', accountId: 'account', packageId: 'mine', chainKey: 'writing.storyboard', locale: 'zh-Hans', name: '台词口吻', content: '台词偏口语，避免书面语。', isEnabled: false, sortOrder: 1, createdAt: now, updatedAt: now },
  ]
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/agent/prompt-packages', route => route.fulfill({ json: { items: [
    pack({ id: 'system', name: 'Default prompt package', description: 'Current canvas agent prompt configuration.', isSystem: true, moduleCount: 226 }),
    pack({ id: 'mine', name: '短剧口吻', description: '更口语的分镜与台词', isActive: true, moduleCount: 2 }),
    pack({ id: 'draft', name: '实验包', moduleCount: 0 }),
  ] } }))
  await page.route('**/api/agent/chains', route => route.fulfill({ json: { items: [
    chain('conversation.general', 'conversation'),
    chain('writing.storyboard', 'writing'),
    chain('production.single_shot', 'production'),
  ] } }))
  await page.route('**/prompt-modules', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { items: typeof modules }
      saved.push(body)
      modules = body.items.map((item, index) => ({ ...modules[0]!, ...item, id: modules[index]?.id ?? `new_${index}`, sortOrder: index }))
    }
    return route.fulfill({ json: { package: pack({ id: 'mine', name: '短剧口吻', isActive: true }), items: route.request().url().includes('writing.storyboard') ? modules : [] } })
  })
  await page.route('**/prompt-preview', route => route.fulfill({ json: { chainKey: 'writing.storyboard', packageId: 'mine', prompt: '## 系统协议\n你是分镜助手。\n\n## 模块\n### 1. 镜头节奏\n每个镜头控制在 3 到 6 秒。' } }))
  await page.setViewportSize({ width: 1280, height: 860 })
  return { saved }
}

test('prompt packages read as a board: active state on the preview, activation in reach, a matching new card', async ({ page }) => {
  await setup(page)
  await page.goto(`${harness}?packages=1`)
  await expect(page.getByRole('heading', { name: '我的提示词包' })).toBeVisible()
  const cards = page.locator('article')
  await expect(cards).toHaveCount(3)
  await expect(cards.filter({ hasText: '短剧口吻' })).toContainText('当前生效')
  await expect(cards.filter({ hasText: '实验包' }).getByRole('button', { name: '激活', exact: true })).toBeVisible()
  await expect(cards.filter({ hasText: 'Default prompt package' })).toContainText('系统默认 · 只读 · 226 个模块')
  await expect(page.getByRole('button', { name: /^新建提示词包/ })).toHaveCount(2)
  await page.screenshot({ path: 'temp/prompt-packages-list.png', fullPage: true })
})

test('the editor groups chains, edits modules in place and saves without a save button', async ({ page }) => {
  const state = await setup(page)
  await page.goto(`${harness}?editor=edit`)
  await expect(page.getByRole('heading', { name: '短剧口吻' })).toBeVisible()
  const rail = page.getByRole('navigation', { name: '链路' })
  await expect(rail).toContainText('对话')
  await expect(rail).toContainText('写作')
  await rail.getByRole('button', { name: '分镜表创作' }).click()
  const modules = page.getByTestId('prompt-module')
  await expect(modules).toHaveCount(2)
  await expect(modules.nth(1)).toContainText('已停用')
  await page.screenshot({ path: 'temp/prompt-package-editor.png', fullPage: true })

  await modules.nth(0).getByRole('textbox', { name: '镜头节奏 的提示词内容' }).fill('每个镜头 4 秒左右。')
  await expect.poll(() => state.saved.length).toBeGreaterThan(0)
  await expect(page.getByText('已自动保存')).toBeVisible()

  await page.getByRole('tab', { name: '完整提示词预览' }).click()
  await expect(page.locator('pre')).toContainText('你是分镜助手')
  await page.screenshot({ path: 'temp/prompt-package-preview.png', fullPage: true })
})
