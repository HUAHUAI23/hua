import { expect, test } from '@playwright/test'
import type { APIRequestContext, APIResponse, Page } from '@playwright/test'
import type { Script, ScriptDocument, ScriptOverview } from '@mina/contracts/modules/screenwriting'

interface AuthResponse {
  session: { expiresAt: string; id: string; token: string; userId: string }
  user: { createdAt: string; email: string; id: string; role: string; updatedAt: string; username?: string }
}

const apiBaseUrl = process.env.MINA_E2E_API_BASE_URL ?? 'http://127.0.0.1:3001'

const expectOk = async (response: APIResponse, label: string) => {
  if (!response.ok()) expect(response.ok(), `${label}: ${response.status()} ${await response.text()}`).toBe(true)
}

const register = async (request: APIRequestContext): Promise<AuthResponse> => {
  const suffix = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
  const response = await request.post(`${apiBaseUrl}/api/auth/register`, { data: {
    email: `screenwriting-${suffix}@example.com`, password: 'correct horse battery staple', username: `writer_${suffix.replace(/-/g, '_')}`,
  } })
  await expectOk(response, 'register screenwriting user')
  return response.json() as Promise<AuthResponse>
}

const installSession = async (page: Page, auth: AuthResponse) => page.addInitScript(
  ([key, value]) => window.localStorage.setItem(key, JSON.stringify(value)),
  ['mina.auth.session', auth],
)

const authHeaders = (auth: AuthResponse) => ({ Authorization: `Bearer ${auth.session.token}` })

const createScript = async (request: APIRequestContext, auth: AuthResponse, title: string): Promise<Script> => {
  const response = await request.post(`${apiBaseUrl}/api/scripts`, {
    data: { initialInput: 'A sealed ledger changes hands.', locale: 'en', title },
    headers: authHeaders(auth),
  })
  await expectOk(response, 'create screenwriting fixture')
  return ((await response.json()) as { item: Script }).item
}

const startSynopsis = async (request: APIRequestContext, auth: AuthResponse, scriptId: string) => {
  const response = await request.post(`${apiBaseUrl}/api/scripts/${scriptId}/stages/1/start`, {
    headers: authHeaders(auth),
  })
  await expectOk(response, 'start synopsis fixture')
}

const listDocuments = async (
  request: APIRequestContext,
  auth: AuthResponse,
  scriptId: string,
): Promise<ScriptDocument[]> => {
  const response = await request.get(`${apiBaseUrl}/api/scripts/${scriptId}/documents`, {
    headers: authHeaders(auth),
  })
  await expectOk(response, 'list script documents')
  return ((await response.json()) as { items: ScriptDocument[] }).items
}

test('creates an independent script and starts the exact five-checkpoint synopsis flow', async ({ page, request }) => {
  const auth = await register(request)
  await installSession(page, auth)
  await page.goto('/script', { waitUntil: 'networkidle' })
  await expect(page.getByRole('heading', { name: 'Script workbench' })).toBeVisible()
  await page.getByRole('button', { name: 'New script' }).first().click()
  await page.getByLabel('Title').fill('Workbench acceptance script')
  await page.getByLabel('Initial idea or source material').fill('A courier learns that every delivery rewrites the city.')
  await page.getByRole('button', { name: 'New script' }).last().click()
  await expect(page).toHaveURL(/\/script\/script_/)
  // A stage that has not run states its checkpoints; the rail tracks position.
  await expect(page.getByRole('navigation', { name: 'Steps' })).toBeVisible()
  await expect(page.getByText('Idea audit and audience').first()).toBeVisible()
  await expect(page.getByText('Step 1 / 5')).toBeVisible()
  await page.getByRole('button', { name: 'Start step 1 →' }).click()
  await expect(page.getByRole('button', { name: /Run step 1/ })).toBeVisible()

  const scriptId = page.url().match(/\/script\/([^?]+)/)?.[1]
  if (scriptId) await expectOk(await request.delete(`${apiBaseUrl}/api/scripts/${scriptId}`, {
    headers: { Authorization: `Bearer ${auth.session.token}` },
  }), 'delete script')
})

test('story bible exposes every character and saves the currently edited value', async ({ page, request }) => {
  const auth = await register(request)
  const script = await createScript(request, auth, 'Bible browser interaction')
  await startSynopsis(request, auth, script.id)
  const bible = (await listDocuments(request, auth, script.id)).find((item) => item.docType === 'story_bible')
  expect(bible).toBeTruthy()
  const content = [
    '## Characters [sec_characters]',
    ...[
      ['ch_shenzhi', '沈芷', 'Lead'],
      ['ch_guxingzhou', '顾行洲', 'Lead'],
      ['ch_gushenxing', '顾慎行', 'Antagonist'],
      ['ch_liuqing', '柳青', 'Ally'],
      ['ch_yanglian', '杨廉', 'Witness'],
    ].flatMap(([id, name, role], index) => [
      `#char ${index + 1} [${id}]`,
      `name: ${name}`,
      `role: ${role}`,
      'catchphrases: 此账可核。',
      '---',
      `${name}的人物描述。`,
    ]),
    '## Threads [sec_threads]',
    '## Rules [sec_rules]',
  ].join('\n')
  const saveResponse = await request.put(`${apiBaseUrl}/api/script-documents/${bible!.id}`, {
    data: { content, expectedVersion: bible!.version },
    headers: authHeaders(auth),
  })
  await expectOk(saveResponse, 'seed story bible')
  await installSession(page, auth)
  await page.goto(`/script/${script.id}/bible`, { waitUntil: 'networkidle' })

  await expect(page.getByText('5 people')).toBeVisible()
  for (const name of ['沈芷', '顾行洲', '顾慎行', '柳青', '杨廉']) {
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
  }
  await page.getByText('柳青', { exact: true }).first().click()
  await expect(page.getByText('ch_liuqing', { exact: true })).toBeVisible()

  await page.getByLabel('Edit Catchphrase').click()
  await page.getByLabel('Edit Catchphrase').fill('临时值')
  await page.getByLabel('Edit Catchphrase').press('Escape')
  await expect(page.getByText('此账可核。', { exact: true })).toBeVisible()
  await expect(page.getByText('All changes saved')).toBeVisible()

  await page.getByLabel('Edit Catchphrase').click()
  await page.getByLabel('Edit Catchphrase').fill('证据说话。')
  // Clicking Save directly exercises blur + save ordering; the persisted value
  // must be the input's latest text, never the previous render's value.
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('All changes saved')).toBeVisible()
  const savedBible = (await listDocuments(request, auth, script.id)).find((item) => item.id === bible!.id)
  expect(savedBible?.content).toContain('catchphrases: 证据说话。')

  await expectOk(await request.delete(`${apiBaseUrl}/api/scripts/${script.id}`, {
    headers: authHeaders(auth),
  }), 'delete Bible interaction script')
})

test('switching episode replaces a previously opened beatsheet card', async ({ page, request }) => {
  const auth = await register(request)
  const script = await createScript(request, auth, 'Episode card switching')
  await startSynopsis(request, auth, script.id)
  const template = (await listDocuments(request, auth, script.id)).find((item) => item.docType === 'synopsis_package')!
  const overviewResponse = await request.get(`${apiBaseUrl}/api/scripts/${script.id}/overview`, {
    headers: authHeaders(auth),
  })
  await expectOk(overviewResponse, 'load overview fixture')
  const original = ((await overviewResponse.json()) as { item: ScriptOverview }).item
  const episodes = [1, 2].map((number) => ({
    accountId: script.accountId,
    createdAt: script.createdAt,
    id: `episode_browser_${number}`,
    number,
    scriptId: script.id,
    title: `Episode ${number}`,
    updatedAt: script.updatedAt,
  }))
  const beatsheets: ScriptDocument[] = episodes.map((item) => ({
    ...template,
    content: `## Episode ${item.number} [sec_meta]\nmarker: EPISODE_${item.number}\n## Subtext [sec_subtext]\nintent\n## Flow [sec_flow]\nflow ${item.number}`,
    docType: 'episode_beatsheet',
    episodeId: item.id,
    finalizedVersion: 2,
    id: `document_browser_${item.number}`,
    title: `Episode ${item.number}`,
    version: 2,
  }))
  const mockedOverview: ScriptOverview = {
    ...original,
    documents: beatsheets,
    episodes,
    script: { ...original.script, totalEpisodes: 2 },
    stages: original.stages.map((stage) => ({
      ...stage,
      ...(stage.stage === 3 ? { cursorFrom: 1, cursorTo: 2, status: 'stage_done' as const, step: 6 }
        : stage.stage < 3 ? { status: 'stage_done' as const, step: stage.totalSteps }
          : { status: 'idle' as const, step: 1 }),
    })),
  }

  await page.route(`**/api/scripts/${script.id}/overview`, (route) => route.fulfill({ json: { item: mockedOverview } }))
  await page.route(`**/api/scripts/${script.id}/documents`, (route) => route.fulfill({ json: { items: beatsheets } }))
  await page.route(`**/api/scripts/${script.id}/steps?*`, (route) => route.fulfill({ json: { items: [] } }))
  await page.route(`**/api/scripts/${script.id}/stages/3/messages?*`, (route) => route.fulfill({ json: { items: [] } }))
  await installSession(page, auth)
  await page.goto(`/script/${script.id}?stage=stage_3&batch=1&ep=1`, { waitUntil: 'networkidle' })
  await expect(page.locator('aside').getByText('Episode 1 beats', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Close document' }).click()
  await page.getByRole('button', { name: 'Episode 1 beats' }).click()
  await expect(page.locator('aside').getByText('EPISODE_1', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Writing range and progress' }).click()
  await page.getByRole('button', { name: '2', exact: true }).click()
  await expect(page).toHaveURL(/ep=2/)
  await expect(page.locator('aside').getByText('Episode 2 beats', { exact: true })).toBeVisible()
  await expect(page.locator('aside').getByText('EPISODE_2', { exact: false })).toBeVisible()

  await expectOk(await request.delete(`${apiBaseUrl}/api/scripts/${script.id}`, {
    headers: authHeaders(auth),
  }), 'delete episode switch script')
})
