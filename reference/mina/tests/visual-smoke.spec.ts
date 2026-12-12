import { expect, test } from '@playwright/test'
import type { APIRequestContext, APIResponse, Page } from '@playwright/test'

declare const process: {
  env: Record<string, string | undefined>
}

interface AuthResponse {
  session: {
    expiresAt: string
    id: string
    token: string
    userId: string
  }
  user: {
    createdAt: string
    email: string
    id: string
    role: string
    updatedAt: string
    username?: string
  }
}

interface WorkflowCreateResponse {
  item: {
    id: string
    version: number
  }
}

interface ProjectCreateResponse {
  item: {
    id: string
  }
}

const apiBaseUrl = process.env.MINA_E2E_API_BASE_URL ?? 'http://127.0.0.1:3001'
const authStorageKey = 'mina.auth.session'

const expectApiOk = async (response: APIResponse, label: string) => {
  if (response.ok()) {
    return
  }

  const body = await response.text()
  expect(
    response.ok(),
    `${label} failed: ${response.status()} ${response.statusText()}\n${body.slice(0, 1_000)}`,
  ).toBe(true)
}

const register = async (request: APIRequestContext): Promise<AuthResponse> => {
  const suffix = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
  const response = await request.post(`${apiBaseUrl}/api/auth/register`, {
    data: {
      email: `visual-smoke-${suffix}@example.com`,
      password: 'correct horse battery staple',
      username: `visual_${suffix.replace(/-/g, '_')}`,
    },
  })
  await expectApiOk(response, 'register visual smoke user')
  return response.json() as Promise<AuthResponse>
}

const createWorkflow = async (
  request: APIRequestContext,
  token: string,
): Promise<WorkflowCreateResponse> => {
  const response = await request.post(`${apiBaseUrl}/api/workflows`, {
    data: {
      edges: [],
      name: 'Visual smoke canvas',
      nodes: [
        {
          data: {
            config: {
              task: {
                kind: 'image_generation',
                model: 'dev-image',
                params: { count: 1, size: '1024x1024' },
                prompt: 'Visual smoke frame',
                provider: 'dev',
              },
            },
            nodeType: 'image_generation',
            title: 'Visual smoke frame',
          },
          id: 'node_visual_smoke',
          position: { x: 0, y: 0 },
          type: 'image_generation',
          width: 240,
        },
      ],
    },
    headers: { Authorization: `Bearer ${token}` },
  })
  await expectApiOk(response, 'create visual smoke workflow')
  return response.json() as Promise<WorkflowCreateResponse>
}

const createProject = async (
  request: APIRequestContext,
  token: string,
  workflowId: string,
): Promise<ProjectCreateResponse> => {
  const response = await request.post(`${apiBaseUrl}/api/projects`, {
    data: {
      name: 'Visual smoke project',
      workflowIds: [workflowId],
    },
    headers: { Authorization: `Bearer ${token}` },
  })
  await expectApiOk(response, 'create visual smoke project')
  return response.json() as Promise<ProjectCreateResponse>
}

const installAuthSession = async (page: Page, auth: AuthResponse) => {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, JSON.stringify(value)),
    [authStorageKey, auth],
  )
}

const forbiddenErrorTexts = [
  'Unexpected server error',
  'Internal server error',
  'Application error',
  'Failed to fetch',
]

const assertNoSevereOverlap = async (page: Page, label: string) => {
  const overlaps = await page.evaluate(() => {
    const viewport = { h: window.innerHeight, w: window.innerWidth }
    const selectors = [
      'button',
      'a',
      'input',
      'textarea',
      '[role="button"]',
      '[role="tab"]',
      'article',
      'table',
      '.mina-wc-canvas-dock',
      '.mina-wc-dock-shell',
      '.mina-wc-agent-message-card',
    ]
    const candidates = Array.from(document.querySelectorAll<HTMLElement>(selectors.join(',')))
    const elements = candidates
      .map((el, sourceIndex) => ({ el, sourceIndex }))
      .filter(({ el }) => {
        const style = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return style.visibility !== 'hidden'
          && style.display !== 'none'
          && rect.width > 3
          && rect.height > 3
          && rect.bottom > 0
          && rect.right > 0
          && rect.left < viewport.w
          && rect.top < viewport.h
      })
      .map(({ el, sourceIndex }) => {
        const rect = el.getBoundingClientRect()
        return {
          h: rect.height,
          sourceIndex,
          text: (el.innerText || el.getAttribute('aria-label') || '').slice(0, 80),
          w: rect.width,
          x: rect.left,
          y: rect.top,
        }
      })
    const severe: Array<{ a: string; area: number; b: string }> = []
    for (let i = 0; i < elements.length; i += 1) {
      for (let j = i + 1; j < elements.length; j += 1) {
        const a = elements[i]!
        const b = elements[j]!
        const rawA = candidates[a.sourceIndex]
        const rawB = candidates[b.sourceIndex]
        if (rawA && rawB && (rawA.contains(rawB) || rawB.contains(rawA))) {
          continue
        }
        const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
        const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
        const area = ix * iy
        const smaller = Math.min(a.w * a.h, b.w * b.h)
        if (area > 1200 && area / smaller > 0.7) {
          const sameFrame = Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2
          const nearComplete = area / Math.max(a.w * a.h, b.w * b.h) > 0.95
          if (!sameFrame && !nearComplete) {
            severe.push({ a: a.text, area, b: b.text })
          }
        }
      }
    }
    return severe.slice(0, 10)
  })

  expect(overlaps, `${label} has severe visual overlaps`).toEqual([])
}

const smokePage = async (page: Page, path: string, label: string) => {
  await page.goto(path, { waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  const bodyText = await page.locator('body').innerText()
  for (const text of forbiddenErrorTexts) {
    expect(bodyText, `${label} should not show ${text}`).not.toContain(text)
  }
  await assertNoSevereOverlap(page, label)
}

test('visual smoke covers key desktop and mobile surfaces', async ({ page, request }) => {
  const auth = await register(request)
  const workflow = await createWorkflow(request, auth.session.token)
  const project = await createProject(request, auth.session.token, workflow.item.id)
  await installAuthSession(page, auth)

  await page.setViewportSize({ width: 1440, height: 960 })
  await smokePage(page, '/projects', 'projects desktop')
  await expect(page.getByText('Visual smoke project')).toBeVisible()

  await smokePage(page, '/assets', 'asset library desktop')
  await expect(page.getByRole('button', { name: 'Upload' }).first()).toBeVisible()

  await smokePage(page, '/account/billing', 'billing desktop')
  await expect(page.getByRole('heading', { name: 'Credits and billing' })).toBeVisible()

  await smokePage(page, '/account/agent', 'agent settings desktop')
  await expect(page.getByRole('heading', { name: 'AI agent settings' })).toBeVisible()

  await smokePage(page, `/projects/${project.item.id}/story-assets`, 'story assets desktop')
  await expect(page.getByRole('heading', { name: 'Story assets' })).toBeVisible()

  await smokePage(page, `/canvas/${workflow.item.id}`, 'canvas desktop')
  await page.locator('.react-flow').waitFor()
  await expect(page.locator('.react-flow__node').first()).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await smokePage(page, '/assets', 'asset library mobile')
  await smokePage(page, '/account/billing', 'billing mobile')
  await smokePage(page, `/canvas/${workflow.item.id}`, 'canvas mobile')
  await page.locator('.react-flow').waitFor()
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
})
