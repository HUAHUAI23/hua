/** 工作台 Remote 和模型工具共用同一项目、SQLite 任务队列和 MED。 */
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { test } from 'node:test'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as agentKit from '@hua/agent-kit'
import { ComposeController, ComposeTaskIdSchema, placeClips, type ComposeProgress } from '@hua/compose'
import { newCanvasId, uuidv7 } from '@hua/ids'
import * as wake from '@hua/agent-wake'
import { Receipts } from '../../../packages/generation/gen-tasks/src/receipts.ts'
import { GEN_TASK_MIGRATIONS } from '../../../packages/generation/gen-tasks/src/schema.ts'
import * as tools from '@hua/tool-compose'
import { exportMovie } from '../../../packages/media/compose/src/export.ts'
import { mediaRoute } from '../../../packages/media/media-store/src/route.ts'
import { verifyDissolve8sCheckpoints } from '../../compose-fixtures/index.ts'
import { host } from './host.mts'

test('同一清单经工作台和 Agent 合成，重开可播放且取消和另存失败不损坏成片', async t => {
  const { ctx, tasks, projectId, store, edl, home, ffmpeg, database } = await host(t)
  const canvasId = newCanvasId()
  const sessionId = SessionId('compose-offline')
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(LocalJobRegistry, {})
  ctx.jobs.attachController('compose-offline')
  await ctx.plugin(agentKit)
  // 隔离选版，两个入口获得同一份不可变的测试输入。
  ctx.provide('canvas', { canvasForSession: () => canvasId, get: () => ({ projectId }) })
  ctx.provide('composePlanner', { plan: () => ({ edl }) })
  await ctx.plugin(tools)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId)
  database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
  ctx.provide('genTasks', { deliveryReceipts: (ms: number) => new Receipts(database, ms) })
  ctx.provide('sessionController', { resolveAgent: async () => ({ agent }) })
  const log = join(home, 'session.json')
  ctx.on('session/flush', async session => {
    await writeFile(log, JSON.stringify(await session.readEvents()))
  })
  await ctx.plugin(wake).await()
  Object.defineProperty(ctx, 'invocation', { value: { peer: { principal: { kind: 'owner' } } } })
  const panel = new ComposeController(ctx, () => ({ edl }))
  const input = { projectId, draft: edl }
  assert.deepEqual(placeClips(edl.clips).map(c => [c.startMs, c.endMs]), [[0, 5000], [4000, 8000]])
  assert.equal((await panel.validate(input)).kind, 'validated')
  const person = await panel.create(input, uuidv7())
  assert.equal(person.kind, 'submitted')
  const callId = ToolCallId('compose-8s')
  const reply = await executeModelToolFixture(ctx, {
    agent, callId, name: 'compose_final_cut', arguments: { edl }, signal: t.signal,
  })
  assert.equal(reply.isError, false, JSON.stringify(reply))
  const humanId = ComposeTaskIdSchema.parse(person.taskId)
  const agentId = ctx.compose.list(projectId, 2).find(item => item.taskId !== humanId)?.taskId
  assert.ok(agentId)
  assert.deepEqual(tasks.get(projectId, humanId).initiator, { author: 'person' })
  assert.deepEqual(tasks.get(projectId, agentId).initiator, { author: 'agent', sessionId, callId })
  const job = tasks.attachJob(projectId, agentId, sessionId)
  assert.partialDeepStrictEqual(reply.value, { taskId: agentId, jobId: job, status: 'queued', durationMs: 8000, shotCount: 2 })
  const settled: string[] = []
  ctx.on('hua/task/local-settled', event => { settled.push(event.taskId) })
  const route = mediaRoute('127.0.0.1', store, {
    get: () => undefined, derive: async () => assert.fail(), probe: async () => assert.fail(),
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('http://localhost/hua/media/**', async request => {
    const req = request.request()
    const res = await route.resource(new Request(req.url(), { headers: req.headers() }))
    await request.fulfill({
      status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()),
    })
  })
  async function reopen(): Promise<readonly ComposeProgress[]> {
    for await (const rows of panel.watch({ projectId }, t.signal)) return rows
    assert.fail('未收到任务快照')
  }
  for (const taskId of [humanId, agentId]) {
    const row = database.read(db => db.get('SELECT edl_json FROM compose_jobs WHERE task_id=?', [taskId]))
    assert.deepEqual(JSON.parse(String(row?.edl_json)), edl)
    const running = tasks.run(projectId, taskId)
    try {
      const updates = panel.watch({ projectId }, t.signal)
      for await (const rows of updates) {
        const current = rows.find(item => item.taskId === taskId)
        assert.equal(current?.status, 'running')
        if (current.stage === 'transcode' && current.completed === 1) break
      }
    } finally {
      await running
    }
    const result = ctx.compose.get(projectId, taskId)
    assert.equal(result.status, 'succeeded', JSON.stringify(result))
    assert.ok(result.outputMediaId)
    const id = result.outputMediaId
    assert.ok(store.projectAccess(projectId, id))
    const preview = (await reopen()).find(item => item.taskId === taskId)
    assert.equal(preview?.previewUrl, store.urlFor(id))
    const response = await route.resource(new Request(new URL(store.urlFor(id), 'http://localhost'), {
      headers: { Range: 'bytes=0-31' },
    }))
    assert.equal(response.status, 206)
    const path = store.pathFor(id)
    const data = await readFile(path)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(0, 32))
    await page.setContent('<video muted></video>')
    await page.evaluate(async url => {
      const video = document.querySelector('video')!
      video.src = url
      await video.play()
      video.currentTime = 4.5
    }, new URL(preview.previewUrl, 'http://localhost').href)
    await page.waitForFunction(() => {
      const video = document.querySelector('video')!
      return !video.seeking && video.currentTime > 5 && video.videoWidth === 1920 && video.videoHeight === 1080
    }, undefined, { timeout: 10_000 })
    const report = await verifyDissolve8sCheckpoints(ffmpeg, path, home, t.signal)
    t.diagnostic(JSON.stringify({ taskId, rms: report.audioRms, midpoint: report.frames.dissolveMidpoint.centerRgb }))

    const target = join(home, '已有成片.mp4')
    await writeFile(target, 'original')
    assert.equal(await exportMovie(path, data.length, t.signal, async () => ''), 'cancelled')
    // 模拟流式复制后长度核验失败，检查替换前回滚。
    await assert.rejects(exportMovie(path, data.length + 1, t.signal, async () => target), { code: 'HUA_COMPOSE_EXPORT_FAILED' })
    assert.equal(await readFile(target, 'utf8'), 'original')
    assert.deepEqual(await readFile(path), data)
    assert.ok(!(await readdir(home)).some(file => file.startsWith('.hua-')))
  }
  assert.equal((await ctx.jobs.wait(job, 1000, sessionId)).status, 'completed')
  const delivered = database.read(db => db.all('SELECT task_id, session_id, state FROM local_task_deliveries'))
  assert.deepEqual(delivered.map(row => [row.task_id, row.session_id, row.state]), [[agentId, sessionId, 'delivered']])
  const events = await agent.session.readEvents()
  const notices = events.flatMap(event => event.type === 'agent/inbox/spliced'
    ? event.data.inserted.filter(message => message.source.kind === 'hua-task-notice') : [])
  // 离线 Agent 无模型可开步时，Inbox 会把已领取的同一条消息放回队首。
  assert.equal(new Set(notices.map(message => message.id)).size, 1)
  assert.ok(notices[0])
  assert.ok(JSON.stringify(notices[0].content).includes(ctx.compose.get(projectId, agentId).outputMediaId!))
  assert.deepEqual(notices[0].source, { kind: 'hua-task-notice', notices: [{
    kind: 'compose', taskId: agentId, projectId, statusVersion: ctx.compose.get(projectId, agentId).statusVersion,
  }] })
  assert.ok((await readFile(log, 'utf8')).includes(notices[0].id))
  const cancel = await panel.create(input, uuidv7())
  assert.equal(cancel.kind, 'submitted')
  assert.equal(await panel.cancel({ projectId, taskId: cancel.taskId }), 'cancelled')
  const rows = await reopen()
  assert.equal(rows.find(row => row.taskId === cancel.taskId)?.status, 'cancelled')
  assert.equal(rows.filter(row => row.previewUrl).length, 2)
  assert.deepEqual(settled, [humanId, agentId, cancel.taskId])
})
