import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import type { Edit, EditVersion, Take } from '@mina/contracts/modules/production/edit-protocol'

import { modelPreferences } from './model-preferences.fixture'
import { themed, uiColorScheme } from './ui-theme'

// HTTP is served from fixtures. Synthetic local video exercises decoding without provider calls.
const shots = `temp/agent-plaza${uiColorScheme === 'dark' ? '-dark' : ''}`
mkdirSync(shots, { recursive: true })
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 16, 8, minutes)).toISOString()
const user = { id: 'user-lin', username: 'lin', displayName: '林一', email: 'lin@example.test', createdAt: at(0), updatedAt: at(0), role: 'user' }

const agentCard = {
  key: 'aigc', titleMessageKey: 'agent_aigc_title', descriptionMessageKey: 'agent_aigc_description',
  highlights: ['agent_aigc_highlight_ad', 'agent_aigc_highlight_script', 'agent_aigc_highlight_data', 'agent_aigc_highlight_canvas'],
  starters: [{ labelMessageKey: 'agent_aigc_starter_ad_label', textMessageKey: 'agent_aigc_starter_ad_text' }, { labelMessageKey: 'agent_aigc_starter_copy_label', textMessageKey: 'agent_aigc_starter_copy_text' }],
  defaults: { autonomy: 'checkpoint' },
}
const artifacts = [
  { pack: 'production', kind: 'script', titleMessageKey: 'agent_production_artifact_script', panel: 'production.script', exists: true, attention: false },
  { pack: 'production', kind: 'style', titleMessageKey: 'agent_production_artifact_style', panel: 'production.style', exists: true, attention: false },
  { pack: 'production', kind: 'assets', titleMessageKey: 'agent_production_artifact_assets', panel: 'production.assets', exists: true, count: '4', attention: false },
  { pack: 'production', kind: 'storyboard', titleMessageKey: 'agent_production_artifact_storyboard', panel: 'production.storyboard', exists: true, count: '8', attention: false },
  { pack: 'production', kind: 'shots', titleMessageKey: 'agent_production_artifact_shots', panel: 'production.shots', exists: true, count: '2/8', attention: true },
  { pack: 'production', kind: 'final', titleMessageKey: 'agent_production_artifact_final', panel: 'production.final', exists: false, attention: false },
]
const gate = (id: string, kind: string, status: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ id, sessionId: 'sess-1', kind, status, payload, createdAt: at(5), ...extra })
const openApproval = gate('gate-videos', 'approval', 'open', {
  title: '生成镜头视频', items: [{ label: '尚无成品视频的镜头' }], estimate: { credits: 640, units: [{ label: '镜头视频', count: 6 }] }, basis: '计划第 4 项：镜头视频',
}, { tool: 'generate_shot_videos' })
const session = {
  id: 'sess-1', agentKey: 'aigc', threadId: 'thread-1', title: '防晒霜 30 秒广告', status: 'waiting_user', autonomy: 'checkpoint',
  workMode: 'task', workStatus: 'waiting_user', noProgressCount: 0,
  objective: {
    id: 'objective-1', goal: '做一条 30 秒的竖屏广告', revision: 1, status: 'waiting', noProgressCount: 0,
    lastHeartbeatAt: at(20), controlRevision: 1,
    metrics: {
      turnCount: 3, modelCallCount: 7, toolCallCount: 9, duplicateToolCallCount: 0, toolFailureCount: 1,
      unknownOutcomeCount: 0, progressCount: 4, noProgressCorrectionCount: 0, stalledCount: 0, resumeCount: 0,
      approvalRequestedCount: 2, approvalAcceptedCount: 1, approvalRejectedCount: 0, questionCount: 1,
      userCorrectionCount: 0, prerequisiteFailureCount: 0,
    },
    waitingFor: {
      decisions: [{ id: 'gate-videos', kind: 'approval', title: '生成镜头视频' }],
      jobs: [{ id: 'job-videos', title: '镜头视频 ×2', progress: { done: 1, failed: 0, total: 2 }, nextCheckAt: at(40) }],
      modelUsage: { unknownCalls: 1, reservedCredits: 40, unpricedCalls: 0 },
      nextWakeAt: at(40),
    },
    budget: { limit: 800, spent: 86, reserved: 40 },
  },
  plan: { done: 3, total: 5 }, openGates: 1, activeJobs: 1, lastActivityAt: at(20), createdAt: at(0),
  budget: { limit: 800, spent: 86, reserved: 40 },
  planItems: [
    { id: 'p1', title: '写文案', status: 'done' }, { id: 'p2', title: '风格与资产', status: 'done' }, { id: 'p3', title: '分镜', status: 'done' },
    { id: 'p4', title: '镜头视频', status: 'active' }, { id: 'p5', title: '成片', status: 'pending' },
  ],
  brief: { items: [{ label: '时长', value: '30 秒' }, { label: '画幅', value: '9:16 竖屏' }, { label: '受众', value: '通勤女性' }], assumptions: ['投放抖音信息流'] },
  granted: [], artifacts, workspaces: { production: { projectId: 'proj-1', episodeId: 'ep-1', workflowId: 'wf-1' } },
  gates: [
    gate('gate-q', 'question', 'answered', { title: '主打哪类场景？', options: [{ id: 'a', label: '通勤' }, { id: 'b', label: '户外' }] }, { resolution: { optionId: 'a' }, resolvedAt: at(2) }),
    gate('gate-images', 'approval', 'approved', { title: '生成参考图', estimate: { credits: 40 } }, { tool: 'generate_asset_images', resolvedAt: at(8) }),
    openApproval,
  ],
  jobs: [
    { id: 'job-images', sessionId: 'sess-1', tool: 'generate_asset_images', title: '参考图', status: 'succeeded', progress: { done: 4, failed: 0, total: 4 }, summary: '4 个资产状态均已有参考图。', startedAt: at(8), settledAt: at(11) },
    { id: 'job-videos', sessionId: 'sess-1', tool: 'generate_shot_videos', title: '镜头视频 ×2', status: 'running', progress: { done: 1, failed: 0, total: 2 }, startedAt: at(15), nextCheckAt: at(40) },
  ],
  records: { gates: 3, jobs: 2 },
}
const ref = (kind: string, id: string, extra: Record<string, unknown> = {}) => ({ type: 'ref', namespace: 'agent', kind, id, ...extra })
const msg = (id: string, role: string, orderIndex: number, parts: unknown[]) =>
  ({ id, threadId: 'thread-1', accountId: 'acct', role, status: 'sent', orderIndex, parts, createdAt: at(orderIndex), updatedAt: at(orderIndex) })
const step = (sequence: number, kind: string, stepId: string, data: Record<string, unknown>) =>
  ({ sequence, eventSequence: sequence, kind, stepId, state: 'complete', startedAt: at(2), finishedAt: at(2), data: { detailsVisible: false, ...data } })
const messages = [
  msg('u0', 'user', 0, [{ type: 'text', text: '做一条 30 秒的防晒霜广告，投抖音。卖点见附件。' }, { type: 'file', mediaObjectId: 'media-doc', name: '卖点表.xlsx' }]),
  msg('a1', 'assistant', 1, [{ type: 'text', text: '先确认一点再动手。' }, ref('gate', 'gate-q', { label: '主打哪类场景？' })]),
  { ...msg('a2', 'assistant', 2, [{ type: 'text', text: '需求清楚了：30 秒竖屏，主打通勤场景下的**清爽不黏**。文案已写好，接着定风格、抽资产、写分镜。' },
    ref('artifact', 'production:script', { version: 1, label: '文案' }), ref('gate', 'gate-images', { label: '生成参考图' })]),
    runTimeline: { messageId: 'a2', runId: 'run-a2', threadId: 'thread-1', updatedAt: at(2), steps: [
      step(1, 'llm', 'agent.step.1', {}), step(2, 'tool', 'agent.tool.1.1', { tool: 'set_brief', status: 'ok' }), step(3, 'tool', 'agent.tool.1.2', { tool: 'update_plan', status: 'ok' }),
      step(4, 'tool', 'agent.tool.1.3', { tool: 'update_plan', status: 'ok' }), step(5, 'tool', 'agent.tool.1.4', { tool: 'write_script', status: 'started' }),
    ] } },
  msg('s3', 'system', 3, [ref('job', 'job-images', { label: '参考图' })]),
  msg('a4', 'assistant', 4, [{ type: 'text', text: '参考图齐了，分镜 8 个镜头共 32 秒，已编译成视频节点。先生成了两个镜头试效果，其余等你批准。' },
    ref('artifact', 'production:storyboard', { version: 1, label: '分镜' }), ref('job', 'job-videos', { label: '镜头视频 ×2' }), ref('gate', 'gate-videos', { label: '生成镜头视频' })]),
]
const shotsView = Array.from({ length: 8 }, (_unused, index) => ({
  id: `sh_a00${index + 1}`, index: index + 1, title: ['清晨地铁站', '产品特写', '挤地铁', '补涂', '办公室窗边', '午间外出', '傍晚回家', '品牌收尾'][index]!, seconds: 4,
  target: `node_${index + 1}`, status: index === 0 ? 'succeeded' : index === 1 ? 'running' : index === 2 ? 'failed' : 'ready',
  ...(index === 2 ? { error: '上游拦截：画面包含未备案的真人面部' } : {}),
}))
const view = { workspace: { projectId: 'proj-1', episodeId: 'ep-1', workflowId: 'wf-1' }, overview: {
  targetSeconds: 30, video: { model: 'seedance-2-0', minSeconds: 5, maxSeconds: 15, defaultSeconds: 5 },
  script: { id: 'doc-script', version: 1, characters: 320, updatedAt: at(3) }, storyboard: { id: 'doc-board', version: 1, updatedAt: at(12) }, style: { version: 1 },
  assets: [{ ref: 'char_1', name: '她', type: 'character', states: [{ ref: 'var_char-1-base', title: '通勤装', images: 1 }] }], shots: shotsView,
} }
const storyboard = shotsView.map(shot => `#shot ${shot.index} [${shot.id}] - ${shot.title}\nduration: ${shot.seconds}s\n---\n画面：${shot.title}，自然光，手持跟拍。`).join('\n\n')

async function setup(page: Page, options: { session?: typeof session } = {}) {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript(({ auth }) => {
    if (!localStorage.getItem('mina.locale')) localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth })
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: {
    byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, creditsVisible: true, marketEnabled: false, revision: 0, source: 'env', growthEnabled: false,
  } } }))
  await page.route('**/api/user-activity/visit', route => route.fulfill({ json: { recorded: true } }))
  await page.route(url => url.pathname === '/api/language-models/preferences', route => route.fulfill({ json: modelPreferences() }))
  const current = options.session ?? session
  await page.route(url => url.pathname === '/api/agents', route => route.fulfill({ json: { items: [agentCard] } }))
  await page.route(url => url.pathname === '/api/agents/sessions', route => route.request().method() === 'GET' ? route.fulfill({ json: { items: [
    current, { ...current, id: 'sess-2', title: '民宿宣传片', status: 'waiting_jobs', openGates: 0, activeJobs: 2, lastActivityAt: at(-600) },
    { ...current, id: 'sess-3', title: '新品发布预热', status: 'idle', workStatus: 'completed', openGates: 0, activeJobs: 0, plan: { done: 5, total: 5 }, lastActivityAt: at(-4000) },
  ] } }) : route.fallback())
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', route => route.fulfill({ json: { session: current } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view } }))
  await page.route(url => url.pathname === '/api/chat/threads/thread-1/messages', route => route.fulfill({ json: { items: messages } }))
  await page.route(url => url.pathname === '/api/story-documents/doc-board', route => route.fulfill({ json: { item: {
    id: 'doc-board', accountId: 'acct', scope: { type: 'project', id: 'proj-1' }, docType: 'storyboard', episodeId: 'ep-1', title: '分镜', format: 'storyboard', content: storyboard, version: 1, createdAt: at(12), updatedAt: at(12),
  } } }))
  await page.setViewportSize({ width: 1440, height: 900 })
}

let editingVideos: Buffer[] | undefined
let editingSprite: Buffer | undefined
async function setupEditing(page: Page) {
  const advanced = { ...session, settings: { editing: 'advanced' }, artifacts: [...artifacts,
    { pack: 'production', kind: 'edit', titleMessageKey: 'agent_edit_title', panel: 'production.edit', exists: true, attention: false }],
    status: 'idle', workStatus: 'completed', openGates: 0, activeJobs: 0, gates: [], jobs: [] }
  await setup(page, { session: advanced })
  const takes: Take[] = [8000, 7000].map((durationMs, index) => ({
    id: `take-${index}`, shotId: shotsView[index]!.id, nodeId: `node-${index}`, taskId: `task-${index}`, mediaObjectId: `video-${index}`,
    index: 1, createdAt: at(10), durationMs, fps: 30, current: true, stale: false, viewed: true,
    proxyMediaObjectId: `video-${index}`, spriteMediaObjectId: 'editing-sprite', sprite: { width: 160, height: 90, columns: 1, intervalMs: durationMs, frames: 1 },
  }))
  const original: Edit = { mode: 'free', clips: takes.map((take, index) => ({
    id: `clip-${index}`, shotId: take.shotId, take: { mediaObjectId: take.mediaObjectId, nodeId: take.nodeId, taskId: take.taskId },
    in: 0, out: take.durationMs!, audio: 'mute', note: '', lastEditedBy: 'agent',
  })) }
  takes.push({ ...takes[0]!, id: 'take-alt', mediaObjectId: 'video-alt', proxyMediaObjectId: 'video-alt', index: 2, current: false })
  let current: EditVersion = { documentId: 'edit-doc', version: 1, baseVersion: 0, state: 'draft', by: 'agent', at: at(20), hash: 'initial-edit', edit: original }
  const saves: Edit[] = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: {
    ...view, overview: { ...view.overview, targetSeconds: 15, editing: 'advanced', shots: shotsView.slice(0, 2),
      edit: { version: 1, state: 'draft', by: 'agent', hash: 'initial-edit', durationMs: 15_000, clips: 2, missing: [], unusedNewTakes: 0 } },
  } } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/production/takes', route => {
    const shotId = new URL(route.request().url()).searchParams.get('shotId')
    return route.fulfill({ json: { items: takes.filter(take => !shotId || take.shotId === shotId), draft: original } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/production/edit', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { baseVersion: number; edit: Edit }
      expect(body.baseVersion).toBe(current.version)
      saves.push(body.edit)
      current = { ...current, version: current.version + 1, baseVersion: body.baseVersion, hash: `saved-${saves.length}`, by: 'person', edit: body.edit }
    }
    await route.fulfill({ json: { current } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/production/edit/finalize', async route => {
    expect(route.request().postDataJSON()).toEqual({ version: current.version, expectedHash: current.hash })
    current = { ...current, state: 'finalized', finalizedBy: 'person' }
    await route.fulfill({ json: { current } })
  })
  editingVideos ??= [8, 7].map(seconds => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30', '-t', String(seconds),
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '35', '-pix_fmt', 'yuv420p', '-g', '30', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']))
  editingSprite ??= execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'])
  const mediaRequests = new Set<string>()
  await page.route(url => /^\/api\/media-objects\/(?:video-(?:[01]|alt)|editing-sprite)\/content$/.test(url.pathname), async route => {
    mediaRequests.add(new URL(route.request().url()).pathname)
    if (route.request().url().includes('editing-sprite')) return route.fulfill({ contentType: 'image/png', body: editingSprite! })
    const body = editingVideos![route.request().url().includes('video-1') ? 1 : 0]!
    const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/)
    if (!range) return route.fulfill({ contentType: 'video/mp4', body, headers: { 'accept-ranges': 'bytes' } })
    const start = Number(range[1]), end = Math.min(body.length - 1, range[2] ? Number(range[2]) : body.length - 1)
    return route.fulfill({ status: 206, contentType: 'video/mp4', body: body.subarray(start, end + 1),
      headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${body.length}` } })
  })
  await page.goto('/agents/s/sess-1')
  await page.getByRole('tab', { name: /剪辑/ }).click()
  const workbench = page.getByTestId('edit-workbench')
  await expect(workbench.getByTestId('timeline-clip')).toHaveCount(2)
  await expect.poll(() => workbench.locator('video').first().evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2)
  return { workbench, original, saves, mediaRequests, current: () => current }
}

test('timeline handles trim by dragging at a stable scale and one undo restores the gesture', async ({ page }) => {
  const { workbench } = await setupEditing(page)
  const clips = workbench.getByTestId('timeline-clip'), first = clips.first(), second = clips.nth(1)
  await first.getByRole('button', { name: '调整第 1 段顺序' }).click()
  await expect(workbench.getByRole('spinbutton')).toHaveCount(0)
  const initial = (await first.boundingBox())!, other = (await second.boundingBox())!
  const handle = first.getByRole('button', { name: '拖动左侧裁剪开始', exact: true })
  const bounds = (await handle.boundingBox())!
  expect(bounds.width).toBeGreaterThanOrEqual(16)
  expect(bounds.height).toBeGreaterThan(80)
  expect(await handle.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(await first.evaluate(element => getComputedStyle(element).borderLeftColor))
  expect(await workbench.getByRole('button', { name: '导出成片', exact: true }).evaluate(element => getComputedStyle(element).backgroundColor)).toBe(themed.foreground)
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  // Many small moves expose snapping accidentally following the trim preview itself.
  await page.mouse.move(bounds.x + bounds.width / 2 + initial.width / 4, bounds.y + bounds.height / 2, { steps: 40 })
  await page.mouse.up()
  await expect.poll(async () => (await first.boundingBox())!.width).toBeLessThan(initial.width * 0.8)
  expect((await second.boundingBox())!.width).toBeCloseTo(other.width, 0)
  await expect(workbench.getByTestId('clip-actions')).toContainText('0:02.00')
  await expect(handle).toBeFocused()
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await first.boundingBox())!.width).toBeCloseTo(initial.width, 0)
  await expect(workbench.getByRole('button', { name: '撤销', exact: true })).toBeDisabled()
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(async () => (await first.boundingBox())!.width).toBeLessThan(initial.width * 0.8)
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.screenshot({ path: `${shots}/editing-timeline.png` })
})

test('timeline handles trim the end visually and Escape cancels an unfinished gesture', async ({ page }) => {
  const { workbench } = await setupEditing(page)
  const first = workbench.getByTestId('timeline-clip').first()
  await first.getByRole('button', { name: '调整第 1 段顺序' }).click()
  const initial = (await first.boundingBox())!, handle = first.getByRole('button', { name: '拖动右侧裁剪结束', exact: true })
  const bounds = (await handle.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 - initial.width / 4, bounds.y + bounds.height / 2, { steps: 20 })
  await page.mouse.up()
  await expect(workbench.getByTestId('clip-actions')).toContainText('0:06.00')
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await first.boundingBox())!.width).toBeCloseTo(initial.width, 0)
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 - initial.width / 4, bounds.y + bounds.height / 2, { steps: 20 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect.poll(async () => (await first.boundingBox())!.width).toBeCloseTo(initial.width, 0)
  await expect(workbench.getByRole('button', { name: '撤销', exact: true })).toBeDisabled()
})

test('editing previews cross a cut with two decoders and Enter reorders without consuming Space', async ({ page }) => {
  const { workbench, mediaRequests } = await setupEditing(page)
  const ruler = workbench.getByRole('button', { name: '时间线刻度', exact: true }), bounds = (await ruler.boundingBox())!
  await ruler.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } })
  await page.keyboard.press('Space')
  await expect.poll(() => workbench.locator('video:not(.invisible)').getAttribute('src')).toContain('/video-1/')
  await expect.poll(() => workbench.locator('video:not(.invisible)').evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0)
  expect(await workbench.locator('video').count()).toBeLessThanOrEqual(2)
  expect([...mediaRequests].some(path => path.includes('video-alt'))).toBe(false)
  await page.keyboard.press('k')
  await ruler.click({ position: { x: bounds.width * 0.98, y: bounds.height / 2 } })
  await page.keyboard.press('Space')
  await expect(workbench.getByTestId('virtual-player').getByRole('button', { name: '播放', exact: true })).toBeVisible()
  await expect(workbench.getByTestId('virtual-player')).toContainText('0:15.00 / 0:15.00')
  const clips = workbench.getByTestId('timeline-clip')
  await clips.first().getByRole('button', { name: '调整第 1 段顺序' }).click()
  // The library attaches its keyboard listener after activation; wait for the
  // gesture and its movement before confirming, as a person sees each state.
  await page.keyboard.press('Enter', { delay: 50 })
  await expect(clips.first()).toHaveAttribute('data-dragging', 'true')
  const originalX = (await clips.first().boundingBox())!.x
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await clips.first().boundingBox())!.x).toBeGreaterThan(originalX + 50)
  await page.keyboard.press('Enter')
  await expect(clips.first()).toHaveAttribute('data-clip-id', 'clip-1')
  await expect(workbench.locator('[data-dragging="true"]')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(clips.first()).toHaveAttribute('data-clip-id', 'clip-0')
})

test('editing adds and replaces takes, toggles audio and undoes deletion after saving', async ({ page }) => {
  const { workbench, saves } = await setupEditing(page)
  const clips = workbench.getByTestId('timeline-clip')
  await clips.first().getByRole('button', { name: '调整第 1 段顺序' }).click()
  await workbench.getByRole('button', { name: '已静音', exact: true }).click()
  await expect(workbench.getByRole('button', { name: '保留原声', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await workbench.getByRole('button', { name: '选择镜头版本', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '使用第 2 版', exact: true }).click()
  await workbench.getByRole('button', { name: '立即保存', exact: true }).click()
  await expect.poll(() => saves.at(-1)?.clips[0]?.take.mediaObjectId).toBe('video-alt')
  expect(saves.at(-1)?.clips[0]).toMatchObject({ in: 0, out: 8000, audio: 'keep' })
  await workbench.getByTestId('take-bin').getByRole('button', { name: '将第 2 版加入剪辑', exact: true }).click()
  await expect(clips).toHaveCount(3)
  await page.keyboard.press('Delete')
  await expect(clips).toHaveCount(2)
  await page.keyboard.press('Control+z')
  await expect(clips).toHaveCount(3)
  await workbench.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(clips).toHaveCount(2)
  await workbench.getByRole('button', { name: '撤销', exact: true }).click()
  await workbench.getByRole('button', { name: '立即保存', exact: true }).click()
  await expect.poll(() => saves.at(-1)?.clips[0]?.take.mediaObjectId).toBe('video-0')
})

test('editing uses the ruler and playhead for cuts, supports reordering, saves and finalizes', async ({ page }) => {
  const { workbench, saves, current } = await setupEditing(page)
  const clips = workbench.getByTestId('timeline-clip')
  const first = clips.first(), second = clips.nth(1)
  const from = (await first.getByRole('button', { name: '调整第 1 段顺序' }).boundingBox())!
  const to = (await second.getByRole('button', { name: '调整第 2 段顺序' }).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 16 })
  await page.mouse.up()
  await expect(clips.first()).toHaveAttribute('data-clip-id', 'clip-1')
  await workbench.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(clips.first()).toHaveAttribute('data-clip-id', 'clip-0')
  await clips.first().getByRole('button', { name: '调整第 1 段顺序' }).click()
  const ruler = workbench.getByRole('button', { name: '时间线刻度', exact: true })
  const rulerBounds = (await ruler.boundingBox())!
  await ruler.click({ position: { x: rulerBounds.width * 0.2, y: rulerBounds.height / 2 } })
  await expect(workbench.getByRole('button', { name: '裁掉左侧', exact: true })).toBeEnabled()
  await page.keyboard.press('i')
  await expect(workbench.getByTestId('clip-actions')).toContainText('0:03.00')
  await workbench.getByRole('button', { name: '撤销', exact: true }).click()
  await ruler.click({ position: { x: rulerBounds.width * 0.2, y: rulerBounds.height / 2 } })
  await page.keyboard.press('Control+b')
  await expect(clips).toHaveCount(3)
  await page.keyboard.press('Control+z')
  await expect(clips).toHaveCount(2)
  await clips.first().getByRole('button', { name: '调整第 1 段顺序' }).click()
  await page.keyboard.press('Space')
  await expect(workbench.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
  await page.keyboard.press('k')
  await expect(workbench.getByRole('button', { name: '播放', exact: true })).toBeVisible()
  await workbench.getByRole('button', { name: '精确调整', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: '入点' })).toBeVisible()
  await page.keyboard.press('Escape')
  await ruler.click({ position: { x: rulerBounds.width * 0.2, y: rulerBounds.height / 2 } })
  await page.keyboard.press('o')
  await workbench.getByRole('button', { name: '立即保存', exact: true }).click()
  await expect.poll(() => saves.at(-1)?.clips[0]?.out).toBe(3000)
  await workbench.getByRole('button', { name: '剪辑定稿', exact: true }).click()
  await expect.poll(() => current().state).toBe('finalized')
  expect(current().edit.clips).toHaveLength(2)
  expect(current().edit.clips[1]?.out).toBe(7000)
  await expect(workbench.getByRole('button', { name: '导出成片', exact: true })).toBeEnabled()
})

test('the plaza offers the agents and the sessions to come back to', async ({ page }) => {
  await setup(page)
  await page.goto('/agents')
  await expect(page.getByRole('heading', { name: 'Agent', level: 1 })).toBeVisible()
  // The plaza is a page of the workspace: the navigation rail stays, with Agent as its first destination.
  await expect(page.getByRole('link', { name: 'Agent', exact: true }).first()).toBeVisible()
  const card = page.getByRole('link', { name: /给它文案、剧本或数据/ })
  await expect(card).toContainText('AIGC 成片')
  await expect(card).toContainText('电商广告')
  const recent = page.getByRole('region', { name: '最近的会话' })
  await expect(recent.getByRole('link', { name: /防晒霜 30 秒广告/ })).toContainText('等你决定 · 1')
  await expect(recent.getByRole('link', { name: /民宿宣传片/ })).toContainText('生成中 · 2')
  await expect(recent.getByRole('link', { name: /新品发布预热/ })).toContainText('已完成')
  await page.screenshot({ path: `${shots}/plaza.png` })
  await card.click()
  await expect(page).toHaveURL(/\/agents\/aigc$/)
})

test('an agent starts from one input; a fully automatic session works without a spending cap', async ({ page }) => {
  await setup(page)
  let created: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u0' } })
  })
  await page.goto('/agents/aigc')
  await expect(page.getByRole('heading', { name: 'AIGC 成片' })).toBeVisible()
  const input = page.getByRole('textbox', { name: '消息' })
  const send = page.getByRole('button', { name: '发送' })
  await expect(send).toBeDisabled()
  // A starter fills the input; it never sends on its own.
  await page.getByRole('button', { name: '30 秒产品广告' }).click()
  await expect(input).toHaveValue('为这款产品做一条 30 秒的竖屏广告。卖点：')
  await input.fill('为这款防晒霜做一条 30 秒的竖屏广告。卖点：清爽不黏、通勤友好。')
  await page.getByRole('button', { name: 'Agent 多久停下来问你' }).click()
  await page.screenshot({ path: `${shots}/start-autonomy.png` })
  await page.getByRole('menuitem', { name: /全自动/ }).click()
  await expect(send).toBeEnabled()
  await expect(page.getByRole('button', { name: '平台积分预算（可选）' })).toContainText('不限平台积分')
  await page.screenshot({ path: `${shots}/start.png` })
  await send.click()
  await expect(page).toHaveURL(/\/agents\/s\/sess-1$/)
  expect(created).toMatchObject({ agentKey: 'aigc', mode: 'task', autonomy: 'auto', message: { parts: [{ type: 'text', text: '为这款防晒霜做一条 30 秒的竖屏广告。卖点：清爽不黏、通勤友好。' }] } })
  expect(created).not.toHaveProperty('budgetCredits')
})

test('platform credit budget stays optional and explains that personal BYOK is excluded', async ({ page }) => {
  await setup(page)
  let created: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u0' } })
  })
  await page.goto('/agents/aigc')
  await page.getByRole('textbox', { name: '消息' }).fill('用当前方案完成一条 15 秒成片。')
  await page.getByRole('button', { name: '平台积分预算（可选）' }).click()
  await expect(page.getByText('仅限制本任务使用的平台积分。留空则不设任务上限；个人 BYOK 不占用此预算。')).toBeVisible()
  await page.getByRole('textbox', { name: '平台积分预算（可选）' }).fill('200')
  await page.getByRole('button', { name: '设定', exact: true }).click()
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page).toHaveURL(/\/agents\/s\/sess-1$/)
  expect(created).toMatchObject({ budgetCredits: 200 })
})

test('a stalled task stays visible on the plaza and can be explicitly continued', async ({ page }) => {
  const stalled = { ...session, status: 'idle', workStatus: 'stalled', noProgressCount: 2, workStopReason: 'The model ended without making progress.',
    openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 } }
  await setup(page, { session: stalled })
  let patch: unknown
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', async route => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: { session: stalled } })
    patch = route.request().postDataJSON()
    await route.fulfill({ json: { session: { ...stalled, workStatus: 'working', noProgressCount: 0 } } })
  })
  await page.goto('/agents')
  await expect(page.getByRole('link', { name: /防晒霜 30 秒广告/ })).toContainText('停止推进')
  await page.getByRole('link', { name: /防晒霜 30 秒广告/ }).click()
  await expect(page.getByRole('button', { name: '继续', exact: true })).toBeVisible()
  await expect(page.getByText(stalled.workStopReason)).toHaveCount(0)
  await page.getByRole('button', { name: '继续', exact: true }).click()
  await expect.poll(() => patch).toEqual({ resume: true })
  await expect(page.getByText('停止推进', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '进行中' })).toBeVisible()
})

test('a blocked task shows why it stopped and is never mistaken for a completed plan', async ({ page }) => {
  const blocked = { ...session, status: 'idle', workStatus: 'blocked', workStopReason: '等待你上传品牌素材', plan: { done: 5, total: 5 },
    openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 } }
  await setup(page, { session: blocked })
  let patch: unknown
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', async route => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: { session: blocked } })
    patch = route.request().postDataJSON()
    await route.fulfill({ json: { session: { ...blocked, workStatus: 'working' } } })
  })
  await page.goto('/agents')
  await expect(page.getByRole('link', { name: /防晒霜 30 秒广告/ })).toContainText('受外部条件阻塞')
  await expect(page.getByRole('link', { name: /防晒霜 30 秒广告/ })).not.toContainText('已完成')
  await page.getByRole('link', { name: /防晒霜 30 秒广告/ }).click()
  await expect(page.getByText('等待你上传品牌素材')).toBeVisible()
  await page.getByRole('button', { name: '继续', exact: true }).click()
  await expect.poll(() => patch).toEqual({ resume: true })
})

test('an unknown provider result shows a reconciliation wait without a resume shortcut', async ({ page }) => {
  const reconciling = { ...session, status: 'idle', workStatus: 'reconciling', openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 },
    objective: { ...session.objective, status: 'reconciling', waitingFor: { decisions: [], jobs: [], nextWakeAt: at(40),
      unknownOutcomes: [{ id: 'call-1', callId: 'call-1', tool: 'generate_shot_videos', summary: 'Provider result pending' }] } },
  }
  await setup(page, { session: reconciling })
  await page.goto('/agents')
  await expect(page.getByRole('link', { name: /防晒霜 30 秒广告/ })).toContainText('等待核对结果')
  await page.getByRole('link', { name: /防晒霜 30 秒广告/ }).click()
  await expect(page.getByText(/有 1 个工具调用的供应商结果尚未核对/)).toBeVisible()
  await expect(page.getByRole('button', { name: '继续', exact: true })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: '消息' })).toBeEditable()
})

test('a person can confirm an unknown provider result with written evidence', async ({ page }) => {
  const reconciling = { ...session, status: 'idle', workStatus: 'reconciling', openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 },
    objective: { ...session.objective, status: 'reconciling', waitingFor: { decisions: [], jobs: [],
      unknownOutcomes: [{ id: 'call-1', callId: 'call-1', tool: 'generate_shot_videos', summary: 'Provider result pending' }] } } }
  await setup(page, { session: reconciling })
  let resolution: Record<string, unknown> | undefined
  let attempts = 0
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/unknown-calls/call-1/resolve', async route => {
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 409, json: { code: 'AGENT_UNKNOWN_OUTCOME_SETTLED', message: 'Already resolved.' } })
    resolution = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session: { ...reconciling, workStatus: 'working', objective: { ...reconciling.objective, status: 'active', waitingFor: undefined } } } })
  })
  await page.goto('/agents/s/sess-1')
  await page.getByRole('button', { name: '确认未执行' }).first().click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  const note = dialog.getByRole('textbox', { name: '核对依据' })
  await note.fill('供应商后台没有对应任务记录。')
  const confirm = dialog.getByRole('button', { name: '确认未执行' })
  await confirm.click()
  await expect(dialog).toBeVisible()
  await expect(note).toHaveValue('供应商后台没有对应任务记录。')
  await confirm.click()
  await expect.poll(() => resolution).toEqual({ outcome: 'not_executed', note: '供应商后台没有对应任务记录。' })
  await expect(dialog).toBeHidden()
  expect(attempts).toBe(2)
})

test('a historical conversation enters task mode only after the person states its goal', async ({ page }) => {
  const conversation = { ...session, status: 'idle', openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 }, workMode: 'conversation', workStatus: 'idle', workStopReason: undefined, objective: undefined, workGoal: undefined }
  await setup(page, { session: conversation })
  let patch: unknown
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', async route => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: { session: conversation } })
    patch = route.request().postDataJSON()
    await route.fulfill({ json: { session: { ...conversation, workMode: 'task', workStatus: 'working', workGoal: 'Finish the ad and deliver the verified video.' } } })
  })
  await page.goto('/agents/s/sess-1')
  await expect(page.getByRole('status').filter({ hasText: '待命' })).toBeVisible()
  await expect(page.getByRole('button', { name: /3\/5/ })).toContainText('镜头视频')
  await page.getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '开始任务模式' }).click()
  await expect(page.getByRole('heading', { name: '把这次对话交给 Agent 持续完成' })).toBeVisible()
  const goal = page.getByRole('textbox', { name: '任务目标' })
  const start = page.getByRole('button', { name: '开始任务模式' })
  await expect(start).toBeDisabled()
  await goal.fill('Finish the ad and deliver the verified video.')
  await start.click()
  await expect.poll(() => patch).toEqual({ mode: 'task', workGoal: 'Finish the ad and deliver the verified video.' })
  await expect(page.getByRole('dialog')).toBeHidden()
})

test('a fully checked plan does not mark a conversation complete', async ({ page }) => {
  const conversation = { ...session, status: 'idle', openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 }, workMode: 'conversation', workStatus: 'idle',
    objective: undefined, workGoal: undefined, plan: { done: 5, total: 5 }, planItems: session.planItems.map(item => ({ ...item, status: 'done' })) }
  await setup(page, { session: conversation })
  await page.goto('/agents/s/sess-1')
  await expect(page.getByRole('status').filter({ hasText: '待命' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: '已完成' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /5\/5/ })).toBeVisible()
})

test('starting a fully automatic task from a conversation requires only its goal', async ({ page }) => {
  const conversation = { ...session, workMode: 'conversation', workStatus: 'idle', autonomy: 'auto', workStopReason: undefined,
    objective: undefined, workGoal: undefined, budget: { spent: 0, reserved: 0 } }
  await setup(page, { session: conversation })
  let patch: unknown
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', async route => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: { session: conversation } })
    patch = route.request().postDataJSON()
    await route.fulfill({ json: { session: { ...conversation, workMode: 'task', workStatus: 'working', workGoal: 'Finish the ad.', budget: { limit: 800, spent: 0, reserved: 0 } } } })
  })
  await page.goto('/agents/s/sess-1')
  await page.getByRole('button', { name: '更多' }).click()
  await page.getByRole('menuitem', { name: '开始任务模式' }).click()
  const goal = page.getByRole('textbox', { name: '任务目标' })
  const start = page.getByRole('button', { name: '开始任务模式' })
  await goal.fill('Finish the ad.')
  await expect(start).toBeEnabled()
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  await start.click()
  await expect.poll(() => patch).toEqual({ mode: 'task', workGoal: 'Finish the ad.' })
  await expect(page.getByRole('dialog')).toBeHidden()
})

test('a long session carries only its recent settled records; one the conversation shows from earlier is read by id once', async ({ page }) => {
  // The first answered question has fallen out of the session read; the conversation still shows it.
  const long = { ...session, gates: session.gates.filter(gate => gate.id !== 'gate-q'), jobs: session.jobs.filter(job => job.id !== 'job-images'),
    records: { gates: 40, jobs: 30 } }
  await setup(page, { session: long as typeof session })
  const reads: string[] = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/gates', async route => {
    reads.push(`gates:${new URL(route.request().url()).searchParams.get('ids')}`)
    await route.fulfill({ json: { items: session.gates.filter(gate => gate.id === 'gate-q') } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/jobs', async route => {
    reads.push(`jobs:${new URL(route.request().url()).searchParams.get('ids')}`)
    await route.fulfill({ json: { items: session.jobs.filter(job => job.id === 'job-images') } })
  })
  await page.goto('/agents/s/sess-1')
  const transcript = page.getByLabel('对话')
  await expect(transcript.getByText('已回答：通勤')).toBeVisible()
  await expect(transcript.getByText('参考图', { exact: true })).toBeVisible()
  // The live decision and the running job come with the session itself.
  await expect(page.getByRole('group', { name: '生成镜头视频' })).toBeVisible()
  await expect(transcript.getByRole('progressbar', { name: '镜头视频 ×2' })).toBeVisible()
  await page.waitForTimeout(300)
  expect(reads.sort()).toEqual(['gates:gate-q', 'jobs:job-images'])
})

test('a session shows the conversation, what waits for the person, and the workspace beside it', async ({ page }) => {
  await setup(page)
  await page.goto('/agents/s/sess-1')
  // The session owns the screen; the way back is the plaza.
  await expect(page.getByText('快速跳转')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '返回 Agent' })).toBeVisible()
  await expect(page.getByRole('button', { name: '防晒霜 30 秒广告' })).toBeVisible()
  await expect(page.getByRole('button', { name: '平台积分预算（可选）' })).toContainText('已用 86 · 预留 40 / 800')
  await expect(page.getByRole('status').filter({ hasText: '模型调用的用量尚未确认' })).toContainText('预留的 40 积分仍计入上方预算')
  const transcript = page.getByLabel('对话')
  await expect(transcript.getByText('卖点表.xlsx')).toBeVisible()
  // Settled decisions and finished work read as one line each.
  await expect(transcript.getByText('已回答：通勤')).toBeVisible()
  // What a finished job reported to the agent is not shown; its name and mark are.
  await expect(transcript.getByText('参考图', { exact: true })).toBeVisible()
  await expect(transcript.getByText('4 个资产状态均已有参考图。')).toHaveCount(0)
  // The agent's own bookkeeping (brief, plan) is not narrated; work with a row of its own is not repeated either.
  await expect(transcript.getByText(/更新计划|记录需求/)).toHaveCount(0)
  await expect(transcript.getByRole('button', { name: '打开 文案' })).toBeVisible()
  // Work in flight is a live bar; the open decision is the one card with the primary action.
  await expect(transcript.getByRole('progressbar', { name: '镜头视频 ×2' })).toHaveAttribute('aria-valuenow', '1')
  await expect(page.getByRole('status').filter({ hasText: '镜头视频 ×2' })).toContainText('成功 1 / 2，失败 0')
  await expect(page.getByRole('status').filter({ hasText: '镜头视频 ×2' })).toContainText('下次检查 08:40 UTC')
  const gateCard = page.getByRole('group', { name: '生成镜头视频' })
  await expect(gateCard).toContainText('预计 640 积分')
  await expect(gateCard).toContainText('依据：计划第 4 项：镜头视频')
  // The open decision stays above the composer; where it arose, one line points there.
  await expect(page.getByRole('region', { name: /等你决定 · 1/ }).getByRole('group', { name: '生成镜头视频' })).toBeVisible()
  await expect(transcript.getByRole('button', { name: /生成镜头视频.*等你决定，见下方/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /3\/5/ })).toContainText('镜头视频')
  // The workspace opened by itself on the first artifact that exists.
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await expect(workspace.getByRole('tab', { name: /文案/ })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByText('通勤女性')).toBeVisible()
  await workspace.getByRole('tab', { name: /镜头/ }).click()
  await expect(workspace.getByText('上游拦截：画面包含未备案的真人面部')).toBeVisible()
  await page.screenshot({ path: `${shots}/session.png` })
  // The full editors are one menu away, not a bar under every panel.
  await workspace.getByRole('button', { name: '工作区操作' }).click()
  await expect(page.getByRole('menuitem', { name: '在画布中打开' })).toHaveAttribute('href', '/canvas/wf-1')
  await expect(page.getByRole('menuitem', { name: '在制片工作台打开' })).toHaveAttribute('href', '/studio/proj-1/ep-1')
  await page.keyboard.press('Escape')
  // The primary action of the open decision is filled with ink: the one strong element on screen.
  const approve = gateCard.getByRole('button', { name: '批准', exact: true })
  expect(await approve.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(themed.foreground)
  expect(await gateCard.evaluate(element => getComputedStyle(element).borderTopColor)).toBe(themed.border)
})

test('approving sends the decision, and a shot pointed at in the workspace travels with the next message', async ({ page }) => {
  await setup(page)
  let decision: Record<string, unknown> | undefined
  let sent: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/gates/gate-videos/resolve', async route => {
    decision = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session: { ...session, status: 'waiting_jobs', openGates: 0, gates: session.gates.map(entry => entry.id === 'gate-videos' ? { ...entry, status: 'approved', resolvedAt: at(21) } : entry) } } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/messages', async route => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u9' } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /分镜/ }).click()
  // The storyboard is read against the length that was settled, and a shot the video model cannot render as written is marked.
  await expect(workspace.getByText('8 个镜头 · 合计 32 秒')).toBeVisible()
  await expect(workspace.getByText('目标 30 秒')).toBeVisible()
  await expect(workspace.getByTitle('当前视频模型每个镜头 5–15 秒，编译时会调整到最接近的时长').first()).toHaveText('4s')
  // The way to talk about one shot is in sight without hovering, and using it puts the cursor in the composer.
  await workspace.getByRole('button', { name: '就这一项对话: #2' }).click()
  await expect(page.getByText('#2 产品特写').last()).toBeVisible()
  await expect(page.getByRole('textbox', { name: '消息' })).toBeFocused()
  await page.keyboard.type('这一镜太暗了，换成明亮的窗边。')
  await page.getByRole('button', { name: '发送' }).click()
  await expect.poll(() => sent).toMatchObject({
    parts: [{ type: 'text', text: '这一镜太暗了，换成明亮的窗边。' }],
    focus: { panel: 'production.storyboard', selection: [{ kind: 'shot', id: 'sh_a002', label: '#2 产品特写' }] },
  })
  await page.getByRole('group', { name: '生成镜头视频' }).getByRole('button', { name: '批准且不再询问' }).click()
  await expect.poll(() => decision).toEqual({ decision: 'approve', grant: true })
  await expect(page.getByLabel('对话').getByText('已批准').last()).toBeVisible()
  await expect(page.getByRole('group', { name: '生成镜头视频' })).toHaveCount(0)
})

test('a question is answered with one click, and a narrow screen keeps the conversation in front', async ({ page }) => {
  const question = gate('gate-open-q', 'question', 'open', { title: '成片要不要加字幕？', options: [{ id: 'yes', label: '加', detail: '信息流常静音播放' }, { id: 'no', label: '不加' }], allowCustom: true })
  await setup(page, { session: { ...session, gates: [question as never], openGates: 1, activeJobs: 0, jobs: [] } })
  await page.route(url => url.pathname === '/api/chat/threads/thread-1/messages', route => route.fulfill({ json: { items: [
    messages[0], msg('a1', 'assistant', 1, [{ type: 'text', text: '还有一件事需要你定。' }, ref('gate', 'gate-open-q')]),
  ] } }))
  let answer: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/gates/gate-open-q/resolve', async route => {
    answer = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session: { ...session, gates: [{ ...question, status: 'answered', resolution: { optionId: 'yes' } }], openGates: 0, jobs: [] } } })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/agents/s/sess-1')
  // On a narrow screen the workspace does not open by itself.
  await expect(page.getByRole('complementary', { name: '工作区' })).toHaveCount(0)
  const card = page.getByRole('group', { name: '成片要不要加字幕？' })
  await expect(card.getByRole('textbox', { name: '或写下你自己的回答' })).toBeVisible()
  await page.screenshot({ path: `${shots}/session-mobile.png` })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await card.getByRole('button', { name: /^加/ }).click()
  await expect.poll(() => answer).toEqual({ decision: 'answer', optionId: 'yes' })
  await expect(page.getByLabel('对话').getByText('已回答：加')).toBeVisible()
})

test('a session pinned to a model shows it and can be switched to another, or back to the account default', async ({ page }) => {
  await setup(page, { session: { ...session, model: 'kimi-k3' } as typeof session })
  const patches: Array<Record<string, unknown>> = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const patch = route.request().postDataJSON() as Record<string, unknown>
    patches.push(patch)
    await route.fulfill({ json: { session: { ...session, ...(patch.model ? { model: patch.model } : {}) } } })
  })
  await page.goto('/agents/s/sess-1')
  const picker = page.getByRole('banner').getByRole('combobox', { name: /切换模型/ })
  await expect(picker).toContainText('Kimi K3')
  await picker.click()
  await page.getByRole('option', { name: /Claude Sonnet 5.5/ }).click()
  await expect.poll(() => patches).toEqual([{ model: 'claude-sonnet-5-5' }])
  await expect(picker).toContainText('Claude Sonnet 5.5')
  await picker.click()
  await page.screenshot({ path: `${shots}/session-model.png` })
  await page.getByRole('option', { name: /账户默认/ }).click()
  await expect.poll(() => patches.at(-1)).toEqual({ model: null })
  await expect(picker).toContainText('Gemini 3.7 Flash')
})

const assetFixture = () => {
  const variant = { id: 'var-1', storyAssetId: 'asset-1', accountId: 'acct', refKey: 'var_prop-1-base', stateKey: 'base', title: '默认造型', isDefault: true, sortOrder: 0, createdAt: at(0), updatedAt: at(0) }
  const asset = { id: 'asset-1', accountId: 'acct', scope: { type: 'project', id: 'proj-1' }, assetType: 'prop', aliases: [], name: '无糖气泡水', refKey: 'prop_1', attributes: {}, description: '薄荷绿铝罐',
    variants: [variant, { ...variant, id: 'var-2', refKey: 'var_prop-1-cold', stateKey: 'cold', title: '冰镇挂水珠', isDefault: false, inheritsFromVariantId: 'var-1', sortOrder: 1 }], images: [], voices: [], createdAt: at(0), updatedAt: at(0) }
  return { variant, asset }
}

test('an asset opens into its states, images and description; the person\'s own picture goes to the state in view', async ({ page }) => {
  await setup(page)
  const { variant, asset } = assetFixture()
  const requests: Array<{ path: string; body: unknown }> = []
  await page.route(url => url.pathname === '/api/projects/proj-1/story-assets', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: [asset] } })
    requests.push({ path: 'create', body: route.request().postDataJSON() })
    await route.fulfill({ status: 201, json: { item: { ...asset, id: 'asset-2', name: '品牌标志', refKey: 'prop_2', variants: [{ ...variant, id: 'var-3', storyAssetId: 'asset-2', refKey: 'var_prop-2-base' }] } } })
  })
  await page.route('**/api/assets/upload', route => route.fulfill({ status: 201, json: { item: {
    id: 'lib-1', accountId: 'acct', mediaObjectId: 'media-photo', displayName: 'can.png', status: 'active', sourceType: 'local_upload', sourceRef: {}, tags: [], usageCount: 0, createdAt: at(0), updatedAt: at(0),
    mediaObject: { id: 'media-photo', kind: 'image', displayName: 'can.png', storageKey: 'can.png', status: 'ready', lifecycleState: 'live', origin: 'user_upload', purpose: 'asset_library', byteSize: 68,
      createdAt: at(0), accountId: 'acct', bucket: 'test', url: 'mina://media/media-photo', retention: 'library', updatedAt: at(0) },
  } } }))
  await page.route(url => url.pathname === '/api/media-objects', route => route.fulfill({ status: 201, json: { item: {
    id: 'media-photo', kind: 'image', displayName: 'can.png', storageKey: 'can.png', status: 'ready', lifecycleState: 'live', origin: 'user_upload', purpose: 'asset_library', byteSize: 68,
    createdAt: at(0), accountId: 'acct', bucket: 'test', url: 'mina://media/media-photo', retention: 'library', updatedAt: at(0) } } }))
  await page.route(url => url.pathname === '/api/story-assets/asset-1/images', async route => {
    requests.push({ path: 'bind', body: route.request().postDataJSON() })
    await route.fulfill({ status: 201, json: { item: asset } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  // An asset without an image yet is ordinary progress: its tab carries no warning mark.
  await expect(workspace.getByRole('tab', { name: /资产/ }).getByRole('img')).toHaveCount(0)
  await expect(workspace.getByRole('tab', { name: /镜头/ }).getByRole('img', { name: '有失败项' })).toBeVisible()
  await workspace.getByRole('tab', { name: /资产/ }).click()
  await expect(workspace.getByText('无糖气泡水')).toBeVisible()
  await expect(workspace.getByText('2 个缺图')).toBeVisible()
  await page.screenshot({ path: `${shots}/assets.png` })
  await workspace.getByRole('button', { name: '打开资产: 无糖气泡水' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox', { name: '名称' })).toHaveValue('无糖气泡水')
  await expect(dialog.getByRole('textbox', { name: '基本描述' })).toHaveValue('薄荷绿铝罐')
  await expect(dialog.getByText('还没有镜头用到它。')).toBeVisible()
  // The picture goes to the state that is open, not always the first one.
  await dialog.getByRole('button', { name: '冰镇挂水珠' }).first().click()
  await page.screenshot({ path: `${shots}/asset-dialog.png` })
  await dialog.locator('input[type=file]').setInputFiles({ name: 'can.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })
  await expect.poll(() => requests.find(entry => entry.path === 'bind')?.body).toMatchObject({ mediaObjectId: 'media-photo', variantId: 'var-2' })
  await page.keyboard.press('Escape')
  await workspace.getByRole('button', { name: '添加资产' }).click()
  await page.getByRole('textbox', { name: '名称' }).fill('品牌标志')
  await page.getByRole('dialog').getByRole('button', { name: '添加资产' }).click()
  await expect.poll(() => requests.at(-1)).toEqual({ path: 'create', body: { name: '品牌标志', assetType: 'prop', aliases: [], attributes: {} } })
  // Pointing at an asset starts a sentence about it.
  await workspace.getByRole('button', { name: '就这一项对话: 无糖气泡水' }).click()
  await expect(page.getByRole('textbox', { name: '消息' })).toBeFocused()
})

test('redrawing a state goes to the agent with the basis the person chose', async ({ page }) => {
  await setup(page)
  const { asset } = assetFixture()
  let sent: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/projects/proj-1/story-assets', route => route.fulfill({ json: { items: [asset] } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/messages', async route => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u9' } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /资产/ }).click()
  await workspace.getByRole('button', { name: '打开资产: 无糖气泡水' }).click()
  const dialog = page.getByRole('dialog').first()
  await dialog.getByRole('button', { name: '冰镇挂水珠' }).first().click()
  await dialog.getByRole('button', { name: '重新出图' }).click()
  await page.getByRole('textbox', { name: '要改什么（可选）' }).fill('水珠更密')
  await page.getByRole('button', { name: '交给 Agent' }).last().click()
  await expect.poll(() => sent).toMatchObject({
    parts: [{ type: 'text', text: '基于当前图修改「无糖气泡水 · 冰镇挂水珠」的参考图：水珠更密。' }],
    focus: { selection: [{ kind: 'asset_state', id: 'var_prop-1-cold', label: '无糖气泡水 · 冰镇挂水珠' }] },
  })
})

test('a shot opens with its storyboard text and video; rendering it is the person\'s own call after the estimate, and asking says which layer changes', async ({ page }) => {
  await setup(page)
  let estimated: Record<string, unknown> | undefined
  let acted: Record<string, unknown> | undefined
  let sent: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions/estimate', async route => {
    estimated = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { estimate: { credits: 80 } } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions', async route => {
    acted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session, result: { status: 'started', summary: '1 shots are rendering: #4.' } } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/messages', async route => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u9' } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /分镜/ }).click()
  await page.screenshot({ path: `${shots}/storyboard.png` })
  await workspace.getByRole('button', { name: /^#4 补涂/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '#4 补涂' })).toBeVisible()
  await expect(dialog.getByText('画面：补涂，自然光，手持跟拍。')).toBeVisible()
  await page.screenshot({ path: `${shots}/shot-dialog.png` })
  await dialog.getByRole('button', { name: '生成视频' }).first().click()
  await expect.poll(() => estimated).toEqual({ tool: 'generate_shot_videos', args: { shots: ['sh_a004'] } })
  await expect(page.getByText('预计 80 积分')).toBeVisible()
  await page.getByRole('button', { name: '确认' }).click()
  await expect.poll(() => acted).toMatchObject({ tool: 'generate_shot_videos', args: { shots: ['sh_a004'] } })
  // Asking the agent sits in the section it changes: the storyboard's own ask writes about the storyboard.
  await dialog.getByRole('button', { name: '让 Agent 改' }).first().click()
  await dialog.getByRole('textbox', { name: '这一镜要怎么改…' }).fill('改成在镜前补涂')
  await dialog.getByRole('button', { name: '交给 Agent' }).click()
  await expect.poll(() => sent).toMatchObject({
    parts: [{ type: 'text', text: '修改分镜中镜头 #4 补涂 的内容（视频提示词随之更新）：改成在镜前补涂' }],
    focus: { selection: [{ kind: 'shot', id: 'sh_a004', label: '#4 补涂' }] },
  })
  // The next shot is one key away.
  await dialog.getByRole('heading', { name: '#4 补涂' }).click()
  await page.keyboard.press('ArrowRight')
  await expect(dialog.getByRole('heading', { name: '#5 办公室窗边' })).toBeVisible()
})

test('a compiled shot shows its video prompt in the canvas node\'s own form', async ({ page }) => {
  await setup(page)
  const compiled = { ...view, overview: { ...view.overview, video: { ...view.overview.video, aspect: '9:16' },
    shots: view.overview.shots.map(shot => shot.id === 'sh_a004' ? { ...shot, node: 'node_4', promptEdited: true, stale: true, staleReasons: ['shot_changed'] } : shot) } }
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: compiled } }))
  const task = { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', prompt: '镜头缓慢推近，她在窗边补涂防晒，阳光打在手背。', params: { ratio: '9:16', durationSeconds: 5, resolution: '720p' } }
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: { items: [
    { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '9:16', resolution: '720p', durationSeconds: 5 }, displayName: 'Seedance 2.0', fields: [], kind: 'video_generation', model: 'doubao-seedance-2-0-260128', provider: 'volcengine' },
  ] } }))
  await page.route(url => url.pathname === '/api/workflows/wf-1', route => route.fulfill({ json: { viewerRole: 'owner', nodeRuntime: [], item: {
    id: 'wf-1', accountId: 'acct', name: '防晒霜', version: 3, createdAt: at(0), updatedAt: at(0), edges: [],
    nodes: [{ id: 'node_4', type: 'video_generation', position: { x: 0, y: 0 }, data: { nodeType: 'video_generation', title: '#4 补涂', config: { task }, mediaSlots: {} } }],
  } } }))
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /镜头/ }).click()
  await workspace.getByRole('button', { name: '#4 补涂' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('镜头缓慢推近，她在窗边补涂防晒，阳光打在手背。')).toBeVisible()
  await expect(dialog.getByText('手动修改过')).toBeVisible()
  await expect(dialog.getByText('编译之后分镜改过，已过期。重新编译即可更新。')).toBeVisible()
  // The form brings fields only: running is the dialog's one button, and asking the agent is per section.
  await expect(dialog.getByRole('button', { name: /生成视频|运行/ })).toHaveCount(1)
  await expect(dialog.getByRole('button', { name: '让 Agent 改' })).toHaveCount(2)
  await page.screenshot({ path: `${shots}/shot-dialog-compiled.png` })
})

test('shots are added after a shot or at the end, and deleted after a confirmation; each writes the storyboard', async ({ page }) => {
  await setup(page)
  const saves: Array<{ content: string; expectedVersion: number }> = []
  await page.route(url => url.pathname === '/api/story-documents/doc-board', async route => {
    if (route.request().method() === 'PUT') {
      saves.push(route.request().postDataJSON() as { content: string; expectedVersion: number })
      return route.fulfill({ json: { item: { id: 'doc-board', accountId: 'acct', scope: { type: 'project', id: 'proj-1' }, docType: 'storyboard', episodeId: 'ep-1', title: '分镜', format: 'storyboard', content: saves.at(-1)!.content, version: 2, createdAt: at(12), updatedAt: at(30) } } })
    }
    return route.fulfill({ json: { item: { id: 'doc-board', accountId: 'acct', scope: { type: 'project', id: 'proj-1' }, docType: 'storyboard', episodeId: 'ep-1', title: '分镜', format: 'storyboard', content: storyboard, version: 1, createdAt: at(12), updatedAt: at(12) } } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /分镜/ }).click()
  await workspace.getByRole('button', { name: '添加镜头' }).click()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0]!.expectedVersion).toBe(1)
  expect(saves[0]!.content.match(/#shot /g)).toHaveLength(9)
  // The new shot opens ready to be written.
  await expect(page.getByRole('dialog').getByRole('textbox', { name: '分镜正文' })).toBeFocused()
  // What the shot shows is edited here; its number and length are the storyboard's structure.
  await expect(page.getByRole('dialog').getByRole('spinbutton')).toHaveCount(0)
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await workspace.getByRole('button', { name: /^#3 挤地铁/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '镜头操作' }).click()
  await page.getByRole('menuitem', { name: '删除镜头' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('删除#3 挤地铁？')
  await page.getByRole('alertdialog').getByRole('button', { name: '删除镜头' }).click()
  await expect.poll(() => saves.length).toBe(2)
  expect(saves[1]!.content).not.toContain('[sh_a003]')
})

test('a failed job shows its reason on request', async ({ page }) => {
  const failedJob = { id: 'job-revise', sessionId: 'sess-1', tool: 'revise_assets', title: '修订资产', status: 'failed', progress: { done: 0, failed: 1, total: 1 },
    summary: 'Revising assets failed: Asset operation could not be classified.', startedAt: at(16), settledAt: at(17) }
  await setup(page, { session: { ...session, jobs: [...session.jobs, failedJob as never] } })
  await page.route(url => url.pathname === '/api/chat/threads/thread-1/messages', route => route.fulfill({ json: { items: [...messages, msg('s5', 'system', 5, [ref('job', 'job-revise', { label: '修订资产' })])] } }))
  await page.goto('/agents/s/sess-1')
  const transcript = page.getByLabel('对话')
  await expect(transcript.getByText('Revising assets failed: Asset operation could not be classified.')).toHaveCount(0)
  await transcript.getByRole('button', { name: '查看原因' }).click()
  await expect(transcript.getByText('Revising assets failed: Asset operation could not be classified.')).toBeVisible()
})

test('out-of-date shots are brought up to date with one click; a call the agent never got through is named', async ({ page }) => {
  await setup(page)
  const stale = { ...view, overview: { ...view.overview, shots: view.overview.shots.map(shot => shot.id === 'sh_a004' ? { ...shot, stale: true, staleReasons: ['reference_changed'] } : shot) } }
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: stale } }))
  const failing = { ...messages[4]!, id: 'a6', orderIndex: 6, parts: [{ type: 'text', text: '没能读取附件。' }],
    runTimeline: { messageId: 'a6', runId: 'run-a6', threadId: 'thread-1', updatedAt: at(6), steps: [
      step(1, 'tool', 'agent.tool.1.1', { tool: 'use_attached_image', status: 'error' }),
      step(2, 'tool', 'agent.tool.2.1', { tool: 'write_script', status: 'error' }), step(3, 'tool', 'agent.tool.3.1', { tool: 'write_script', status: 'ok' }),
    ] } }
  await page.route(url => url.pathname === '/api/chat/threads/thread-1/messages', route => route.fulfill({ json: { items: [...messages, failing] } }))
  let acted: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions', async route => {
    acted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session, result: { status: 'started', summary: 'The shots are being compiled.' } } })
  })
  await page.goto('/agents/s/sess-1')
  const transcript = page.getByLabel('对话')
  // Recovered: not mentioned. Never got through: named.
  await expect(transcript.getByText('使用你的图片未成功')).toBeVisible()
  await expect(transcript.getByText('撰写文案未成功')).toHaveCount(0)
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /镜头/ }).click()
  await expect(workspace.getByText('1 个镜头已过期')).toBeVisible()
  await workspace.getByRole('button', { name: '更新' }).click()
  await expect.poll(() => acted).toMatchObject({ tool: 'compile_shots', args: { scope: 'stale' } })
})

const mediaCatalog = { items: [
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2K' }, displayName: 'Seedream 5.0 Pro', fields: [], kind: 'image_generation', model: 'doubao-seedream-5-0-pro-260628', provider: 'volcengine' },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '16:9', resolution: '720p', durationSeconds: 5 }, displayName: 'Seedance 2.0', fields: [], kind: 'video_generation', model: 'doubao-seedance-2-0-260128', provider: 'volcengine' },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 8 }, displayName: 'Veo 3.1', fields: [], kind: 'video_generation', model: 'veo-3.1-generate-preview', provider: 'google' },
] }
const accountProfile = {
  imageDefaults: { providerName: 'volcengine', model: 'doubao-seedream-5-0-pro-260628', size: '2K', params: { size: '2K' } },
  videoDefaults: { providerName: 'volcengine', model: 'doubao-seedance-2-0-260128', aspectRatio: '16:9', resolution: '720p', defaultDurationSeconds: 5, characterImageFallback: false, params: { durationSeconds: 5 } },
}
async function generationFixtures(page: Page, { available = true, realPersonMode = null as boolean | null } = {}) {
  const layers: Record<string, unknown>[] = []
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: mediaCatalog }))
  await page.route(url => url.pathname === '/api/agent/generation-profile', route => route.fulfill({ json: { item: { id: 'p', accountId: 'a', ...accountProfile } } }))
  await page.route('**/api/media-review/availability', route => route.fulfill({ json: available
    ? { available: true, source: 'platform', models: [{ provider: 'volcengine', model: 'doubao-seedance-2-0-260128' }] }
    : { available: false, source: 'account', models: [], reason: 'not_configured' } }))
  await page.route(url => url.pathname === '/api/agent/generation-profile/layer', route => {
    if (route.request().method() === 'PUT') layers.push(route.request().postDataJSON())
    return route.fulfill({ json: { item: { scope: { type: 'workflow', id: 'wf-1' }, imageDefaults: null, videoDefaults: accountProfile.videoDefaults, realPersonMode },
      inherited: { ...accountProfile, imageSource: 'account', videoSource: 'account' } } })
  })
  return { layers }
}

test('a video agent asks for its generation settings before the first message, with real-person mode first', async ({ page }) => {
  await setup(page)
  await generationFixtures(page)
  await page.route(url => url.pathname === '/api/agents', route => route.fulfill({ json: { items: [{ ...agentCard, packs: ['production'] }] } }))
  let created: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u0' } })
  })
  await page.goto('/agents/aigc')
  // In view before anything is sent: whether real-person mode is on.
  await expect(page.getByRole('button', { name: '生成设置 · 真人：关' })).toBeVisible()
  await page.getByRole('textbox', { name: '消息' }).fill('用我上传的模特照片做一条 15 秒的口红广告。')
  await page.getByRole('button', { name: '发送' }).click()
  const dialog = page.getByRole('dialog', { name: '生成设置' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('画面里有真实人物时开启。', { exact: false })).toBeVisible()
  // Backing out sends nothing and keeps the draft.
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toHaveCount(0)
  expect(created).toBeUndefined()
  await expect(page.getByRole('textbox', { name: '消息' })).toHaveValue('用我上传的模特照片做一条 15 秒的口红广告。')
  await page.getByRole('button', { name: '发送' }).click()
  await dialog.getByRole('combobox', { name: '真人模式' }).click()
  await page.getByRole('option', { name: '开', exact: true }).click()
  // How much picture the models see: saving tokens until the person chooses the source resolution.
  const viewing = dialog.getByRole('radiogroup', { name: '看片精度' })
  await expect(viewing.getByRole('radio', { name: '省 token' })).toBeChecked()
  await viewing.getByRole('radio', { name: '效果优先' }).click()
  await expect(viewing.getByRole('radio', { name: '效果优先' })).toBeChecked()
  await page.screenshot({ path: `${shots}/start-generation-settings.png` })
  await dialog.getByRole('button', { name: '开始' }).click()
  await expect(page).toHaveURL(/\/agents\/s\/sess-1$/)
  expect(created).toMatchObject({ agentKey: 'aigc', settings: { viewing: 'quality' }, setup: { production: { realPersonMode: true, imageDefaults: null, videoDefaults: null, viewing: 'quality' } } })
  // The next session offers the same choice, the viewing detail included.
  await page.goto('/agents/aigc')
  await expect(page.getByRole('button', { name: '生成设置 · 真人：开' })).toBeVisible()
  await page.getByRole('button', { name: '生成设置 · 真人：开' }).click()
  await expect(page.getByRole('dialog', { name: '生成设置' }).getByRole('radiogroup', { name: '看片精度' }).getByRole('radio', { name: '效果优先' })).toBeChecked()
})

test('a shot refused for a real person\'s face raises its fix above the composer: turn the mode on, then render those shots', async ({ page }) => {
  await setup(page)
  await generationFixtures(page)
  const refused = { ...view, overview: { ...view.overview, video: { ...view.overview.video, model: 'doubao-seedance-2-0-260128' }, realPerson: { on: false, available: true },
    shots: view.overview.shots.map(shot => shot.id === 'sh_a003' ? { ...shot, rejection: 'real_person' } : shot) } }
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: refused } }))
  const acted: Record<string, unknown>[] = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions/estimate', route => route.fulfill({ json: { estimate: { credits: 80, units: [] } } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions', async route => {
    acted.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ json: { session, result: { status: acted.length === 1 ? 'ok' : 'started', summary: 'done' } } })
  })
  await page.goto('/agents/s/sess-1')
  await expect(page.getByRole('button', { name: '生成设置 · 真人：关' })).toBeVisible()
  const notice = page.getByRole('alert').filter({ hasText: '参考图里有真人面部' })
  await expect(notice).toContainText('1 个镜头没有生成：参考图里有真人面部，需要开启真人模式')
  await expect(notice).toContainText('#3 挤地铁')
  await page.screenshot({ path: `${shots}/real-person-refused.png` })
  await notice.getByRole('button', { name: '开启真人模式并重新生成' }).click()
  await expect(page.getByText('本视频每个镜头的参考图都会先在视频服务商处完成真人素材备案', { exact: false })).toBeVisible()
  await expect(page.getByText('80', { exact: false }).first()).toBeVisible()
  await page.screenshot({ path: `${shots}/real-person-confirm.png` })
  await page.getByRole('button', { name: '确认' }).click()
  await expect.poll(() => acted.length).toBe(2)
  expect(acted[0]).toMatchObject({ tool: 'set_real_person_mode', args: { on: true } })
  expect(acted[1]).toMatchObject({ tool: 'generate_shot_videos', args: { shots: ['sh_a003'] } })
  // The shot itself says what it needs, not a bare failure.
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /镜头/ }).click()
  await expect(workspace.getByText('需开启真人模式')).toBeVisible()
})

test('the session\'s generation settings are the canvas\'s own and can be changed from the header', async ({ page }) => {
  await setup(page)
  const { layers } = await generationFixtures(page)
  const updates: Array<Record<string, unknown>> = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    updates.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ json: { session } })
  })
  await page.goto('/agents/s/sess-1')
  await page.getByRole('button', { name: '生成设置 · 真人：关' }).click()
  const dialog = page.getByRole('dialog', { name: '生成设置' })
  await dialog.getByRole('combobox', { name: '真人模式' }).click()
  await page.getByRole('option', { name: '开', exact: true }).click()
  await page.screenshot({ path: `${shots}/session-generation-settings.png` })
  await dialog.getByRole('radiogroup', { name: '看片精度' }).getByRole('radio', { name: '效果优先' }).click()
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => layers.length).toBe(1)
  await expect.poll(() => updates.some(body => (body.settings as { viewing?: string } | undefined)?.viewing === 'quality')).toBe(true)
  expect(layers[0]).toMatchObject({ scope: { type: 'workflow', id: 'wf-1' }, realPersonMode: true, videoDefaults: { model: 'doubao-seedance-2-0-260128' } })
})

test('the person\'s own photo of someone is flagged before any video while real-person mode is off', async ({ page }) => {
  await setup(page)
  await generationFixtures(page)
  const supplied = { ...view, overview: { ...view.overview, realPerson: { on: false, available: true }, shots: view.overview.shots.map(shot => ({ ...shot, status: 'ready', error: undefined })),
    assets: [{ ref: 'char_1', name: '她', type: 'character', states: [{ ref: 'var_char-1-base', title: '通勤装', images: 1, supplied: true }] }] } }
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: supplied } }))
  let acted: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions', async route => {
    acted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session, result: { status: 'ok', summary: 'Real-person mode is on.' } } })
  })
  await page.goto('/agents/s/sess-1')
  const notice = page.getByRole('status').filter({ hasText: '你上传的人物照片' })
  await expect(notice).toContainText('参考图里有你上传的人物照片：她。真人模式未开')
  await notice.getByRole('button', { name: '开启真人模式' }).click()
  await expect.poll(() => acted).toMatchObject({ tool: 'set_real_person_mode', args: { on: true } })
  await notice.getByRole('button', { name: '不再提示' }).click()
  await expect(notice).toHaveCount(0)
})

const styleProfile = {
  id: 'style-1', accountId: 'acct', scope: { type: 'project', id: 'proj-1' }, version: 3, summary: '清爽通勤风，自然光',
  image: { prompt: '写实摄影，自然光，低饱和', negativePrompt: '卡通' }, video: { prompt: '手持跟拍，柔和运动', negativePrompt: '强烈闪烁' },
  referenceNotes: [], createdAt: at(1), updatedAt: at(4),
}

test('the style is a workspace tab: read and edited in place, saved as a new version, or changed by the agent', async ({ page }) => {
  await setup(page)
  let saved: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agent/style-profile', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { item: styleProfile } })
    saved = route.request().postDataJSON() as Record<string, unknown>
    return route.fulfill({ json: { item: { ...styleProfile, version: 4, summary: saved.summary } } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /风格/ }).click()
  await expect(workspace.getByText('v3')).toBeVisible()
  const summary = workspace.getByRole('textbox').first()
  await expect(summary).toHaveValue('清爽通勤风，自然光')
  await page.screenshot({ path: `${shots}/style-panel.png` })
  await summary.fill('清爽通勤风，清晨自然光')
  await workspace.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => saved).toMatchObject({ summary: '清爽通勤风，清晨自然光', expectedVersion: 3 })
  let sent: Record<string, unknown> | undefined
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/messages', async route => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u9' } })
  })
  await workspace.getByRole('button', { name: '让 Agent 改' }).click()
  await page.getByRole('textbox', { name: '让 Agent 改风格…' }).fill('色彩更暖一些')
  await page.getByRole('button', { name: '交给 Agent' }).click()
  await expect.poll(() => JSON.stringify(sent ?? {})).toContain('在当前风格上调整：色彩更暖一些。其余保持不变。')
  expect(JSON.stringify(sent)).toContain('"kind":"style"')
})

const referenceFact = {
  id: 'ref-1', name: '参考广告.mp4', status: 'ready', version: 2, method: 'frames', model: 'deepseek-flash', durationSeconds: 12, aspect: '9:16', shotCount: 3, unread: 1,
  focus: ['camera'], cast: [{ id: 'c1', name: '红衣女子', type: 'character', use: 'keep' }], allowMediaReference: false, limitations: ['镜头由三张静帧读取：运镜为推断。'],
}
const referenceShot = (index: number, extra: Record<string, unknown> = {}) => ({ index, start: (index - 1) * 4, end: index * 4, framing: '近景', angle: '平视', camera: index === 1 ? '缓慢推近' : '固定',
  action: '', content: `参考第 ${index} 镜画面`, castIds: ['c1'], transition: index === 1 ? '开场' : '硬切', onScreenText: '', speech: '', sound: '', method: 'frames', sheetMediaId: `sheet-${index}`, ...extra })
const referenceItem = {
  id: 'ref-1', projectId: 'proj-1', episodeId: 'ep-1', sourceMediaObjectId: 'media-ref', sourceName: '参考广告.mp4', status: 'ready', method: 'frames', model: 'deepseek-flash',
  probe: { durationSeconds: 12, width: 1080, height: 1920, hasAudio: true }, version: 2, focus: ['camera'], castMapping: [], allowMediaReference: false, overviewSheetIds: ['ov-1'],
  breakdown: {
    overview: { durationSeconds: 12, aspect: '9:16', shotCount: 3, averageShotSeconds: 4, pacing: '前快后慢', structure: [{ label: '开场钩子', start: 0, end: 4, purpose: '制造悬念' }], tone: '轻快' },
    style: { look: '胶片颗粒', palette: '暖橙', lighting: '逆光', lens: '浅景深', motion: '手持', editing: '硬切', typography: '', avoid: '' },
    shots: [referenceShot(1), referenceShot(2), referenceShot(3, { method: 'none', framing: '', angle: '', camera: '', content: '' })],
    cast: [{ id: 'c1', type: 'character', name: '红衣女子', description: '长发红衣', shots: [1, 2] }],
    narrative: { logline: '一个清晨的转变', beats: [], hook: '突然停下', callToAction: '' }, audio: { voice: '', music: '', notes: '' },
    limitations: ['镜头由三张静帧读取：运镜为推断。'],
  },
  createdAt: at(1), updatedAt: at(5),
}
const referenceSession = { ...session, artifacts: [{ pack: 'production', kind: 'reference', titleMessageKey: 'agent_production_artifact_reference', panel: 'production.reference', exists: true, count: '3', attention: true }, ...artifacts] }

const referenceRoutes = async (page: Page, options: { fact?: Record<string, unknown>; item?: Record<string, unknown>; result?: Record<string, unknown> } = {}) => {
  await setup(page, { session: referenceSession })
  const fact = { ...referenceFact, ...options.fact }
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: { ...view, overview: { ...view.overview, reference: fact } } } }))
  const saved: Array<Record<string, unknown>> = []
  await page.route(url => url.pathname === '/api/references/ref-1/breakdown', async route => {
    saved.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ json: { item: { ...referenceItem, ...options.item, version: 3 } } })
  })
  await page.route(url => url.pathname === '/api/references/ref-1', route => route.fulfill({ json: { item: { ...referenceItem, ...options.item } } }))
  const acted: Array<Record<string, unknown>> = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions', async route => {
    acted.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ json: { session: referenceSession, result: options.result ?? { status: 'ok', summary: 'ok' } } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions/estimate', route => route.fulfill({ json: {} }))
  const { asset } = assetFixture()
  await page.route(url => url.pathname === '/api/projects/proj-1/story-assets', route => route.request().method() === 'GET' ? route.fulfill({ json: { items: [asset] } }) : route.fallback())
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /参考片/ }).click()
  await expect(workspace.getByText('参考广告.mp4')).toBeVisible()
  return { workspace, acted, saved }
}

test('the reference video shows what was read from it; switches say plainly what is followed and settle into one choice', async ({ page }) => {
  const { workspace, acted } = await referenceRoutes(page)
  await expect(workspace.getByText('逐镜静帧')).toBeVisible()
  await expect(workspace.getByText('1 个镜头未能解析')).toBeVisible()
  await expect(workspace.getByText('参考第 1 镜画面')).toBeVisible()
  await expect(workspace.getByText('缓慢推近')).toBeVisible()
  await page.screenshot({ path: `${shots}/reference-panel.png`, fullPage: true })
  // On is on, off is off; the summary says what the new video follows.
  await expect(workspace.getByRole('switch', { name: '运镜', exact: true })).toBeChecked()
  await expect(workspace.getByRole('switch', { name: '画面风格', exact: true })).not.toBeChecked()
  await expect(workspace.getByTestId('reference-follow-summary')).toHaveText('复刻：运镜')
  // Several clicks in a moment are one choice, and the switches move before the server answers.
  await workspace.getByRole('switch', { name: '画面风格', exact: true }).click()
  await workspace.getByRole('switch', { name: '叙事', exact: true }).click()
  await expect(workspace.getByRole('switch', { name: '叙事', exact: true })).toBeChecked()
  await expect(workspace.getByTestId('reference-follow-summary')).toHaveText('复刻：画面风格、运镜、叙事')
  await expect.poll(() => acted.filter(action => action.tool === 'set_ref_use')).toHaveLength(1)
  expect(acted.find(action => action.tool === 'set_ref_use')).toMatchObject({ args: { focus: ['style', 'camera', 'narrative'] } })
  // Sending clips belongs to the camera.
  await workspace.getByRole('switch', { name: '把参考片段发给视频模型' }).click()
  await expect.poll(() => acted.at(-1)).toMatchObject({ tool: 'set_ref_media_use', args: { on: true } })
  await workspace.getByRole('button', { name: '解析未读镜头' }).click()
  await expect.poll(() => acted.at(-1)).toMatchObject({ tool: 'analyze_ref_video', args: { retry: 'failed', request: '' } })
})

test('a refused choice falls back and says why in the person\'s language, never the model\'s English', async ({ page }) => {
  const { workspace } = await referenceRoutes(page, { result: { status: 'error', summary: 'The session or objective changed before this action could start. Re-read the current state and choose the next action.', code: 'control_changed' } })
  await workspace.getByRole('switch', { name: '画面风格', exact: true }).click()
  await expect(page.getByText('会话状态刚刚变化，操作没有开始。请刷新后重试。')).toBeVisible()
  await expect(page.getByText(/Re-read the current state/)).toHaveCount(0)
  await expect(workspace.getByRole('switch', { name: '画面风格', exact: true })).not.toBeChecked()
})

test('the cast is decided per person with a picture of where they appear; a replacement is picked by its picture or uploaded', async ({ page }) => {
  const { workspace, acted } = await referenceRoutes(page, { item: { breakdown: { ...referenceItem.breakdown,
    cast: [{ ...referenceItem.breakdown.cast[0]!, states: [{ id: 'S1', label: '室内红衣', description: '红色长裙', shots: [1] }, { id: 'S2', label: '室外风衣', description: '米色风衣', shots: [2] }] }] } } })
  // With the cast not followed, the list says so instead of offering choices that would do nothing.
  await expect(workspace.getByText('出场未复刻')).toBeVisible()
  await workspace.getByRole('switch', { name: '出场', exact: true }).click()
  // The list is there at once; the choice of layers settles a moment later as one call.
  await expect(workspace.getByRole('img', { name: '红衣女子' })).toBeVisible()
  // One person in two outfits is one subject; the outfits are its looks.
  await expect(workspace.getByText('室内红衣', { exact: true })).toBeVisible()
  await expect(workspace.getByText('室外风衣', { exact: true })).toBeVisible()
  await expect.poll(() => acted.at(-1)).toMatchObject({ tool: 'set_ref_use', args: { focus: ['camera', 'cast'] } })
  const uses = workspace.getByRole('group', { name: '处理方式: 红衣女子' })
  await uses.getByRole('radio', { name: '删去' }).click()
  await expect.poll(() => acted.at(-1)).toMatchObject({ tool: 'set_ref_use', args: { cast: [{ castId: 'c1', use: 'drop' }] } })
  await uses.getByRole('radio', { name: '替换' }).click()
  const picker = workspace.getByRole('group', { name: '替换为: 红衣女子' })
  await picker.getByRole('button', { name: '替换为 无糖气泡水' }).click()
  await expect.poll(() => acted.at(-1)).toMatchObject({ tool: 'set_ref_use', args: { cast: [{ castId: 'c1', use: 'replace', asset: 'prop_1' }] } })
  // The person's own picture becomes a new asset that replaces the reference's one.
  await uses.getByRole('radio', { name: '替换' }).click()
  let created: Record<string, unknown> | undefined
  const { asset } = assetFixture()
  await page.route(url => url.pathname === '/api/projects/proj-1/story-assets', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { item: { ...asset, id: 'asset-new', refKey: 'char_2', name: '红衣女子', assetType: 'character', variants: [] } } })
  })
  await workspace.locator('input[type="file"][accept="image/*"]').first().setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) })
  await expect.poll(() => created).toMatchObject({ name: '红衣女子', assetType: 'character' })
  await expect.poll(() => acted.at(-1)).toMatchObject({ tool: 'set_ref_use', args: { cast: [{ castId: 'c1', use: 'replace', asset: 'char_2' }] } })
})

test('graphics the edit added are never offered to be made; the filmed length and missing words are told; shots play in their own row; one field is corrected in place', async ({ page }) => {
  const breakdown = { ...referenceItem.breakdown,
    shots: [...referenceItem.breakdown.shots, referenceShot(4, { start: 12, end: 20, hold: true, layer: 'graphic', content: '四格对比排版' })],
    overlays: [{ id: 'G1', kind: '对比排版', start: 12, end: 20, description: '四幅肖像压在道路画面上', text: '1899 / 2020s', shots: [4] }] }
  const { workspace, saved } = await referenceRoutes(page, {
    fact: { shotCount: 4, durationSeconds: 20, filmedSeconds: 12, speech: 'missing' },
    item: { breakdown },
  })
  // The edit's graphics are not made, so there is nothing to decide about them.
  await expect(workspace.getByText('画面包装')).toHaveCount(0)
  await expect(workspace.getByRole('radio', { name: '保留为静帧' })).toHaveCount(0)
  await expect(workspace.getByText('拍摄画面 0:12.0')).toBeVisible()
  await expect(workspace.getByText('原片有声音，但未识别出台词', { exact: false })).toBeVisible()
  await expect(workspace.getByText('画面静止')).toBeVisible()
  await expect(workspace.getByText('后期图形')).toBeVisible()
  // Watching a shot never needs the list scrolled back to the top: it plays where it is.
  await workspace.getByRole('button', { name: '播放 R2' }).click()
  await expect(workspace.getByLabel('R2', { exact: true })).toBeAttached()
  // A correction touches one field and is saved against the version it was read at.
  await workspace.getByRole('button', { name: '编辑: 节奏' }).click()
  await workspace.getByRole('textbox', { name: '节奏' }).fill('前快后慢，结尾停在静帧')
  await workspace.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0]).toMatchObject({ expectedVersion: 2, breakdown: { overview: { pacing: '前快后慢，结尾停在静帧', tone: '轻快' } } })
})

test('a storyboard shot that follows reference shots shows them in its dialog', async ({ page }) => {
  await setup(page, { session: referenceSession })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/workspaces/production', route => route.fulfill({ json: { view: { ...view, overview: { ...view.overview, reference: referenceFact } } } }))
  await page.route(url => url.pathname === '/api/references/ref-1', route => route.fulfill({ json: { item: referenceItem } }))
  const followed = storyboard.replace('画面：补涂，自然光，手持跟拍。', '参考镜头: R1–R2\n画面：补涂，自然光，手持跟拍。')
  await page.route(url => url.pathname === '/api/story-documents/doc-board', route => route.fulfill({ json: { item: {
    id: 'doc-board', accountId: 'acct', scope: { type: 'project', id: 'proj-1' }, docType: 'storyboard', episodeId: 'ep-1', title: '分镜', format: 'storyboard', content: followed, version: 1, createdAt: at(12), updatedAt: at(12),
  } } }))
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /分镜/ }).click()
  await workspace.getByRole('button', { name: /^#4 补涂/ }).click()
  const dialog = page.getByRole('dialog')
  const section = dialog.getByRole('region', { name: '参考镜头' }).or(dialog.locator('section', { hasText: '参考镜头' }).first())
  await expect(section.getByText('R1 · 4.0s')).toBeVisible()
  await expect(section.getByText('近景 · 平视 · 缓慢推近')).toBeVisible()
  await expect(section.getByText('R2 · 4.0s')).toBeVisible()
  await expect(dialog.getByLabel('本镜复刻的参考片段')).toBeAttached()
})

test('a video attached to the agent goes straight to storage and is sent as a file the agent can analyse', async ({ page }) => {
  await setup(page)
  const calls: string[] = []
  let sent: Record<string, unknown> | undefined
  const video = { id: 'media-video', kind: 'video', status: 'ready', mimeType: 'video/mp4', byteSize: 2048, purpose: 'chat_attachment', retention: 'project_scoped', origin: 'user_upload',
    accountId: 'acct', bucket: 'b', storageKey: 'k', url: 'https://storage.test/k', createdAt: at(1), updatedAt: at(1) }
  await page.route(url => url.pathname === '/api/media-objects/presigned-upload', async route => {
    calls.push(`presign:${JSON.stringify(route.request().postDataJSON())}`)
    await route.fulfill({ status: 201, json: { item: { ...video, status: 'uploading' }, uploadUrl: 'https://storage.test/put', storageKey: 'k', expiresAt: '2099-01-01T00:00:00.000Z' } })
  })
  await page.route('https://storage.test/put', async route => { calls.push(`put:${route.request().method()}`); await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' }) })
  await page.route(url => url.pathname === '/api/media-objects/media-video/complete-upload', async route => { calls.push('complete'); await route.fulfill({ json: { item: video } }) })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/messages', async route => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 201, json: { session, messageId: 'u9' } })
  })
  await page.goto('/agents/s/sess-1')
  const input = page.locator('input[type="file"]').first()
  await expect(input).toHaveAttribute('accept', /video\/\*/)
  await input.setInputFiles({ name: '参考广告.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(2048) })
  await expect.poll(() => calls.join('|')).toContain('complete')
  expect(calls[0]).toContain('"kind":"video"')
  expect(calls[0]).toContain('"purpose":"chat_attachment"')
  expect(calls[1]).toBe('put:PUT')
  await page.getByRole('textbox', { name: '消息' }).fill('按这条视频的运镜做一条新的')
  await page.keyboard.press('Enter')
  await expect.poll(() => JSON.stringify(sent ?? {})).toContain('"mediaObjectId":"media-video"')
})

test('a state\'s image is edited from pictures through the agent\'s edit tool; images kept back wait as candidates to adopt', async ({ page }) => {
  await setup(page)
  const { asset: base } = assetFixture()
  const asset = { ...base, images: [{ id: 'img-own', storyAssetId: 'asset-1', variantId: 'var-1', accountId: 'acct', mediaObjectId: 'media-own', refKey: 'img_1', isPrimary: true, sortOrder: 0, createdAt: at(0), updatedAt: at(0) }] }
  let estimated: Record<string, unknown> | undefined
  let acted: Record<string, unknown> | undefined
  let adopted = ''
  await page.route(url => url.pathname === '/api/projects/proj-1/story-assets', route => route.fulfill({ json: { items: [asset] } }))
  await page.route(url => url.pathname === '/api/story-assets/asset-1/candidates', route => route.fulfill({ json: { items: [
    { id: '41', assetId: 'asset-1', variantId: 'var-1', renderKey: 'product_anchor', mediaObjectId: 'media-candidate', createdAt: at(30), reason: 'manual_selection' },
    { id: '42', assetId: 'asset-1', variantId: 'var-1', renderKey: 'product_anchor', mediaObjectId: 'media-conflict', createdAt: at(31), reason: 'sync_conflict' },
  ] } }))
  await page.route(url => url.pathname === '/api/story-assets/asset-1/candidates/41/adopt', async route => {
    adopted = route.request().method()
    await route.fulfill({ json: { item: asset } })
  })
  await page.route(url => url.pathname === '/api/media-objects', route => route.fulfill({ status: 201, json: { item: {
    id: 'media-label', kind: 'image', displayName: 'label.png', storageKey: 'label.png', status: 'ready', lifecycleState: 'live', origin: 'user_upload', purpose: 'asset_library', byteSize: 68,
    createdAt: at(0), accountId: 'acct', bucket: 'test', url: 'mina://media/media-label', retention: 'library', updatedAt: at(0) } } }))
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions/estimate', async route => {
    estimated = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { estimate: { credits: 12 } } })
  })
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/actions', async route => {
    acted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { session, result: { status: 'started', summary: 'The edit is being planned.' } } })
  })
  await page.goto('/agents/s/sess-1')
  const workspace = page.getByRole('complementary', { name: '工作区' })
  await workspace.getByRole('tab', { name: /资产/ }).click()
  await workspace.getByRole('button', { name: '打开资产: 无糖气泡水' }).click()
  const dialog = page.getByRole('dialog').first()
  // The rendered image kept back by the person's own choice waits as a candidate.
  await expect(dialog.getByText('候选 2')).toBeVisible()
  // One that could not be attached says so.
  await expect(dialog.getByText('未挂上')).toBeVisible()
  await dialog.getByRole('button', { name: '采用' }).first().click({ force: true })
  await expect.poll(() => adopted).toBe('POST')

  await dialog.getByRole('button', { name: '用图片修改' }).click()
  const form = page.getByRole('dialog').last()
  // The current image is the base; an added picture is a reference with what to take from it.
  await expect(form.getByText('当前图')).toBeVisible()
  await form.locator('input[type=file]').setInputFiles({ name: 'label.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })
  await form.getByRole('textbox', { name: '取用什么' }).fill('标签的配色')
  await form.getByRole('textbox', { name: '要改什么', exact: true }).fill('换成新标签')
  await expect(form.getByRole('switch', { name: '替换主图' })).toBeChecked()
  await page.screenshot({ path: `${shots}/asset-edit.png` })
  await form.getByRole('button', { name: '生成' }).click()
  const expected = { tool: 'edit_asset_image', args: { target: 'var_prop-1-base', replace: true, request: '换成新标签',
    pictures: [{ from: 'current', role: 'base' }, { from: 'media', ref: 'media-label', role: 'reference', note: '标签的配色' }] } }
  await expect.poll(() => estimated).toEqual(expected)
  await expect(page.getByText('预计 12 积分')).toBeVisible()
  await page.getByRole('button', { name: '确认' }).click()
  await expect.poll(() => acted).toMatchObject(expected)
})

test('a running task is stopped from the header, its usage is in view, and a passing fault counts down to its retry', async ({ page }) => {
  const running = { ...session, status: 'running', objective: { ...session.objective, status: 'active', retryAt: new Date(Date.now() + 45_000).toISOString(),
    usage: { calls: 37, inputTokens: 120_000, cacheReadTokens: 64_000, outputTokens: 8_000 } } }
  await setup(page, { session: running as typeof session })
  const stops: unknown[] = []
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/stop', async route => {
    stops.push(route.request().postDataJSON())
    await route.fulfill({ json: { session: { ...running, status: 'paused', workStatus: 'paused' } } })
  })
  await page.goto('/agents/s/sess-1')
  await expect(page.getByText('调用 37 次')).toBeVisible()
  // What the provider served from its prompt cache is part of the input it reports.
  await page.getByText('调用 37 次').hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText('输入 120,000（其中缓存 64,000），输出 8,000')
  await expect(page.getByText(/模型服务暂时出错，\d+ 秒后重试/)).toBeVisible()
  await page.screenshot({ path: `${shots}/stop-and-usage.png` })
  await page.locator('header').getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: '停止并取消后台任务' })).toBeVisible()
  await page.getByRole('menuitem', { name: '暂停（后台任务继续）' }).click()
  await expect.poll(() => stops).toEqual([{ cancelJobs: false }])
})

test('a task that failed for a missing connection says so and leads to the connection settings', async ({ page }) => {
  const failed = { ...session, status: 'failed', workStatus: 'failed', workStopReason: 'wake_queue_rejected', openGates: 0, activeJobs: 0, gates: [], jobs: [], records: { gates: 0, jobs: 0 },
    objective: { ...session.objective, status: 'failed', stopReason: 'wake_queue_rejected', stopDetail: { code: 'AI_CREDENTIAL_MISSING' }, waitingFor: undefined } }
  await setup(page, { session: failed as unknown as typeof session })
  await page.goto('/agents/s/sess-1')
  await expect(page.locator('header').getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  await expect(page.getByText('尚未启用可用的 AI 连接。', { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: '前往连接设置' })).toHaveAttribute('href', '/account/ai-credentials')
})

test('a reply that failed on the person\'s own connection shows what the upstream said and leads to the connection settings', async ({ page }) => {
  await setup(page)
  const failed = { ...msg('a5', 'assistant', 5, [{ type: 'error', code: 'AI_PROVIDER_REQUEST_FAILED', message: 'The AI provider request failed.', messageKey: 'chat_error_ai_provider_request_failed',
    retryable: false, params: { credentialSource: 'user', upstreamCode: 'upstream_error', upstreamMessage: "Invalid 'tools[13].name': string does not match pattern." } }]), status: 'failed' }
  await page.route(url => url.pathname === '/api/chat/threads/thread-1/messages', route => route.fulfill({ json: { items: [...messages, failed] } }))
  await page.goto('/agents/s/sess-1')
  const alert = page.getByRole('alert').filter({ hasText: "tools[13].name" })
  await expect(alert).toBeVisible()
  await expect(alert.getByText('upstream_error')).toBeVisible()
  await expect(alert.getByRole('link', { name: '前往连接设置' })).toHaveAttribute('href', '/account/ai-credentials')
  await page.screenshot({ path: `${shots}/upstream-failure.png` })
})

test('what waits for the person stays above the composer; a review shows the images it changed, and a review answered by a message says so', async ({ page }) => {
  const { asset: base } = assetFixture()
  const asset = { ...base, images: [{ id: 'img-1', storyAssetId: 'asset-1', variantId: 'var-1', accountId: 'acct', mediaObjectId: 'media-new', refKey: 'img_1', isPrimary: true, sortOrder: 0, createdAt: at(0), updatedAt: at(0) }] }
  const review = gate('gate-assets', 'review', 'open', { title: '资产', summary: '4 of 4 asset states have a reference image.', artifact: { pack: 'production', kind: 'assets', label: '资产', refs: ['var_prop-1-base'] } }, { tool: 'edit_asset_image' })
  const earlier = gate('gate-old', 'review', 'rejected', { title: '资产', artifact: { pack: 'production', kind: 'assets' } }, { tool: 'generate_asset_images', resolution: { note: '把界面融进屏幕', byMessage: true }, resolvedAt: at(30) })
  const current = { ...session, gates: [earlier, review], openGates: 1 }
  await setup(page, { session: current as typeof session })
  await page.route(url => url.pathname === '/api/projects/proj-1/story-assets', route => route.fulfill({ json: { items: [asset] } }))
  await page.route(url => url.pathname === '/api/chat/threads/thread-1/messages', route => route.fulfill({ json: { items: [
    ...messages, msg('a6', 'assistant', 6, [{ type: 'text', text: '改好了，请审阅。' }, ref('gate', 'gate-old', { label: '资产' }), ref('gate', 'gate-assets', { label: '资产' })]),
  ] } }))
  let decided: unknown
  await page.route(url => url.pathname === '/api/agents/sessions/sess-1/gates/gate-assets/resolve', async route => { decided = route.request().postDataJSON(); await route.fulfill({ json: { session: current } }) })
  await page.goto('/agents/s/sess-1')
  const dock = page.getByRole('region', { name: /等你决定/ })
  const card = dock.getByRole('group', { name: '资产' })
  await expect(card.getByRole('list', { name: '这次的变化' }).getByText('无糖气泡水')).toBeVisible()
  // The summary written for the model is not shown.
  await expect(card.getByText('asset states have a reference image')).toHaveCount(0)
  // Where it arose, the conversation keeps one line pointing below.
  await expect(page.getByRole('button', { name: /资产.*等你决定，见下方/ })).toBeVisible()
  await expect(page.getByText('已按你的消息修改')).toBeVisible()
  await page.screenshot({ path: `${shots}/review-dock.png` })
  await card.getByRole('button', { name: '通过' }).click()
  await expect.poll(() => decided).toMatchObject({ decision: 'pass' })
})
