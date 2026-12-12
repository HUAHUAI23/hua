import { test, expect } from '@playwright/test'

import { mkdirSync } from 'node:fs'

// Full stack on the disposable E2E database: the canvas and its collaboration document are real;
// only the agent session (which would call a model) and the model list are served from fixtures.
const api = process.env.MINA_E2E_API_BASE_URL ?? 'http://127.0.0.1:3001'
const shots = 'temp/agent-shot-canvas-live'
mkdirSync(shots, { recursive: true })

test('the shot dialog edits the real canvas node through the live collaboration document', async ({ page, request }) => {
  const suffix = Date.now().toString(36)
  const registered = await request.post(`${api}/api/auth/register`, { data: { email: `live-${suffix}@example.com`, password: 'correct horse battery staple', username: `live_${suffix}` } })
  expect(registered.ok()).toBe(true)
  const auth = await registered.json() as { session: { token: string }; user: { id: string } }
  const headers = { Authorization: `Bearer ${auth.session.token}` }
  const task = { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', prompt: '镜头缓慢推近，她在窗边补涂防晒。', params: { ratio: '9:16', durationSeconds: 5, resolution: '720p' } }
  const created = await request.post(`${api}/api/workflows`, { headers, data: { name: 'Live shot', edges: [],
    nodes: [{ id: 'shot_node', type: 'video_generation', position: { x: 0, y: 0 }, data: { nodeType: 'video_generation', title: '#1 补涂', config: { task }, mediaSlots: {} } }] } })
  expect(created.ok()).toBe(true)
  const workflowId = (await created.json() as { item: { id: string } }).item.id

  await page.addInitScript(value => { localStorage.setItem('mina.locale', 'zh-Hans'); localStorage.setItem('mina.auth.session', JSON.stringify(value)) }, auth)
  const at = new Date().toISOString()
  const session = { id: 'sess-live', agentKey: 'aigc', threadId: 'thread-live', title: '实连检查', status: 'idle', autonomy: 'checkpoint', workMode: 'conversation', workStatus: 'idle', noProgressCount: 0,
    plan: { done: 0, total: 0 }, openGates: 0, activeJobs: 0, lastActivityAt: at, createdAt: at, budget: { spent: 0, reserved: 0 }, planItems: [],
    brief: { items: [], assumptions: [] }, granted: [], gates: [], jobs: [], records: { gates: 0, jobs: 0 }, workspaces: { production: { projectId: 'proj-live', episodeId: 'ep-live', workflowId } },
    artifacts: [{ pack: 'production', kind: 'shots', titleMessageKey: 'agent_production_artifact_shots', panel: 'production.shots', exists: true, count: '0/1', attention: false }] }
  const view = { workspace: { projectId: 'proj-live', episodeId: 'ep-live', workflowId }, overview: {
    video: { model: task.model, defaultSeconds: 5, aspect: '9:16' }, assets: [],
    shots: [{ id: 'sh_live', index: 1, title: '补涂', seconds: 5, target: 'shot_node', node: 'shot_node', status: 'ready' }] } }
  await page.route(url => url.pathname === '/api/agents', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-live', route => route.fulfill({ json: { session } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-live/workspaces/production', route => route.fulfill({ json: { view } }))
  await page.route(url => url.pathname.startsWith('/api/chat/threads/thread-live'), route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: { items: [
    { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '9:16', resolution: '720p', durationSeconds: 5 }, displayName: 'Seedance 2.0', fields: [], kind: 'video_generation', model: task.model, provider: 'volcengine' },
  ] } }))

  await page.goto('/agents/s/sess-live')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('button', { name: '#1 补涂' }).click()
  const dialog = page.getByRole('dialog')
  // The form reads the node from the real server.
  const prompt = dialog.getByRole('textbox', { name: '提示词' })
  await expect(prompt).toContainText('镜头缓慢推近，她在窗边补涂防晒。')
  await prompt.click()
  await page.keyboard.press('End')
  await page.keyboard.type('阳光打在手背。')
  await page.screenshot({ path: `${shots}/live-shot-dialog.png` })
  // The edit travels through the collaboration document to the server's canvas.
  await expect.poll(async () => {
    const detail = await request.get(`${api}/api/workflows/${workflowId}`, { headers })
    const body = await detail.json() as { item: { nodes: Array<{ id: string; data: { config?: { task?: { prompt?: string } } } }> } }
    return body.item.nodes.find(node => node.id === 'shot_node')?.data.config?.task?.prompt ?? ''
  }, { timeout: 30_000 }).toContain('阳光打在手背。')
})
