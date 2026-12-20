/** CMP §9 的事务与编码分开计时。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { uuidv7 } from '@hua/ids'
import { host } from './host.mts'

const person = { author: 'person' } as const

test('120 镜入队事务及项目最近 20 项查询 p95 均不超过 100 ms', async t => {
  const { ctx, tasks, projectId, edl, database } = await host(t, 'queue')
  const draft = { ...edl, tracks: [], captions: [] }
  const writes: number[] = []
  const reads: number[] = []
  const enqueue = tasks.enqueue
  tasks.enqueue = (...args) => {
    const start = performance.now()
    const task = enqueue(...args)
    writes.push(performance.now() - start)
    return task
  }
  for (let i = 0; i < 60; i++) {
    const task = await ctx.compose.create(projectId, draft, person, uuidv7())
    if (i < 20) continue
    const start = performance.now()
    const recent = ctx.compose.list(projectId, 20)
    reads.push(performance.now() - start)
    assert.equal(recent.length, 20)
    assert.equal(recent[0]?.taskId, task.taskId)
  }
  const refs = database.read(db => db.get("SELECT COUNT(*) AS n FROM media_runtime_refs WHERE owner_kind='compose_job' AND role='input'"))
  assert.equal(refs?.n, 60 * 120)
  for (const [label, values] of [['enqueue', writes], ['list', reads]] as const) {
    assert.equal(values.length, label === 'enqueue' ? 60 : 40)
    const p95 = values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!
    t.diagnostic(`${label} p95 ${p95.toFixed(3)} ms`)
    assert.ok(p95 <= 100)
  }
})

test('一分钟 1080p 分阶段耗时及阶段结束时磁盘增量峰值', async t => {
  const { ctx, tasks, projectId, edl, metrics, store } = await host(t)
  const clips = Array.from({ length: 12 }, () => ({ ...edl.clips[0]!, dissolveMs: 0 }))
  const { taskId } = await ctx.compose.create(projectId, { ...edl, clips }, person, uuidv7())
  const start = performance.now()
  await tasks.run(projectId, taskId)
  t.diagnostic(JSON.stringify({ platform: process.platform, totalMs: performance.now() - start, ...metrics() }))
  const result = ctx.compose.get(projectId, taskId)
  assert.equal(result.status, 'succeeded', JSON.stringify(result))
  assert.ok(result.outputMediaId)
  assert.equal(store.get(result.outputMediaId)?.durationMs, 60_000)
  assert.ok(metrics().peakBytes > 0)
})
