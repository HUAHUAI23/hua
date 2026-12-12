import { expect, test } from '@playwright/test'
import type { APIRequestContext, APIResponse, Page } from '@playwright/test'

interface AuthResponse {
  session: { token: string }
}

const apiBaseUrl = process.env.MINA_E2E_API_BASE_URL ?? 'http://127.0.0.1:3001'

const expectOk = async (response: APIResponse, label: string) => {
  if (response.ok()) {
    return
  }
  expect(response.ok(), `${label}: ${response.status()} ${await response.text()}`).toBe(true)
}

const register = async (request: APIRequestContext): Promise<AuthResponse> => {
  const suffix = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
  const response = await request.post(`${apiBaseUrl}/api/auth/register`, {
    data: {
      email: `series-studio-${suffix}@example.com`,
      password: 'correct horse battery staple',
      username: `series_${suffix.replace(/-/g, '_')}`,
    },
  })
  await expectOk(response, 'register series studio user')
  return response.json() as Promise<AuthResponse>
}

const createLongSeries = async (request: APIRequestContext, token: string): Promise<string> => {
  const headers = { Authorization: `Bearer ${token}` }
  const projectResponse = await request.post(`${apiBaseUrl}/api/projects`, {
    data: { name: 'Long series UI regression', workflowIds: [] },
    headers,
  })
  await expectOk(projectResponse, 'create series project')
  const projectId = ((await projectResponse.json()) as { item: { id: string } }).item.id
  // The episodes stage is gated on a bound project style, so a project
  // that already has episodes has been through style binding.
  const styleResponse = await request.put(
    `${apiBaseUrl}/api/agent/style-profile?scopeType=project&scopeId=${projectId}`,
    {
      data: {
        image: { prompt: 'hand-painted gouache, muted palette' },
        referenceNotes: [],
        summary: 'Muted hand-painted nostalgia.',
        video: { prompt: 'gouache texture, soft film grain' },
      },
      headers,
    },
  )
  await expectOk(styleResponse, 'bind project style')
  for (let number = 1; number <= 18; number += 1) {
    const response = await request.post(`${apiBaseUrl}/api/projects/${projectId}/episodes`, {
      data: {
        durationTargetSeconds: 180,
        synopsis: `Episode ${number} follows the central conflict and advances the next production beat.`,
        title: `Episode ${number} production title`,
      },
      headers,
    })
    await expectOk(response, `create episode ${number}`)
  }
  return projectId
}

const installSession = async (page: Page, auth: AuthResponse) => {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, JSON.stringify(value)),
    ['mina.auth.session', auth],
  )
}

const assertNoHorizontalOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => ({
    body: document.body.scrollWidth - window.innerWidth,
    document: document.documentElement.scrollWidth - window.innerWidth,
  }))
  expect(overflow.body).toBeLessThanOrEqual(1)
  expect(overflow.document).toBeLessThanOrEqual(1)
}

test('series studio keeps import and long episode workflows usable', async ({ page, request }) => {
  const auth = await register(request)
  const projectId = await createLongSeries(request, auth.session.token)
  try {
    await installSession(page, auth)

    await page.setViewportSize({ height: 900, width: 1440 })
    await page.goto(`/studio/${projectId}`, { waitUntil: 'networkidle' })
    await expect(page.getByRole('button', { name: 'Import a script' }).first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Master script' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Import a script' }).first().click()
    // The episode length is minutes plus seconds, so a 90-second episode is
    // expressible; the count stays blank so AI decides how many episodes.
    await expect(page.getByRole('group', { name: 'Episode length' })).toBeVisible()
    await expect(page.getByLabel('Minutes', { exact: true })).toHaveValue('3')
    await expect(page.getByLabel('Seconds', { exact: true })).toHaveValue('0')
    await expect(page.getByLabel('Episode count reference (optional)')).toHaveValue('')
    await page.getByRole('button', { name: 'Cancel' }).click()

    await page.getByRole('button', { name: '3. Episodes' }).click()
    await expect(page.getByRole('heading', { name: 'Episode worklist' })).toBeVisible()
    await expect(page.getByText('18 episodes')).toBeVisible()
    const list = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Episode worklist' }) }).locator('div.overflow-y-auto')
    await expect(list).toHaveCount(1)
    expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
    await assertNoHorizontalOverflow(page)

    await page.setViewportSize({ height: 844, width: 390 })
    await expect(page.getByRole('heading', { name: 'Episode worklist' })).toBeVisible()
    await expect(page.getByRole('link', { exact: true, name: 'Open episode 1' })).toBeVisible()
    await assertNoHorizontalOverflow(page)
  } finally {
    const cleanup = await request.delete(`${apiBaseUrl}/api/projects/${projectId}`, {
      headers: { Authorization: `Bearer ${auth.session.token}` },
    })
    await expectOk(cleanup, 'delete series project')
  }
})
