/** 内存服务与后续 Host provider 共用的黑盒用例。 */
import { ComposeError, type Compose, type ComposeTaskId, type EditList } from '@hua/compose'
import { TaskInitiatorSchema } from '@hua/contracts'
import { isUuidV7, uuidv7, type ProjectId } from '@hua/ids'
import { expect, it } from 'vitest'

interface Fixture {
  readonly compose: Compose
  readonly projectId: ProjectId
  readonly edl: EditList
  readonly otherProjectId: ProjectId
  readonly otherEdl: EditList
  readonly start: (taskId: ComposeTaskId) => void | Promise<void>
  readonly finish: (taskId: ComposeTaskId, outcome: 'succeeded' | 'failed') => void | Promise<void>
}

const person = { author: 'person' } as const
const agent = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'session', callId: 'call' })
const notFound = { code: 'HUA_COMPOSE_NOT_FOUND' }

/**
 * @param setup - 提供素材互不可见的两个项目。主项目使用 CMP §3 的 8 秒样片和一条混音轨，
 *   任务留在队列，直到夹具启动执行并提交成功或失败。
 */
export function composeContract(setup: () => Fixture | Promise<Fixture>): void {
  it('预检只读，叠化从成片时长扣除，混音不延长成片', async () => {
    const { compose, projectId, edl } = await setup()
    const estimate = await compose.validate(projectId, edl)
    expect(estimate.durationMs).toBe(8000)
    expect(estimate.requiredBytes).toBeGreaterThan(0)
    expect(compose.list(projectId, 20)).toEqual([])
  })

  it('视频和混音均受项目权限约束，失败的预检不占用提交键', async () => {
    const { compose, projectId, edl, otherEdl } = await setup()
    const key = uuidv7()
    for (const invalid of [otherEdl, { ...edl, tracks: otherEdl.tracks }]) {
      const error = { code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE', stage: 'check', itemIndex: 0 }
      await expect(compose.validate(projectId, invalid)).rejects.toMatchObject(error)
      await expect(compose.create(projectId, invalid, person, key)).rejects.toMatchObject(error)
    }
    expect(compose.list(projectId, 1)).toEqual([])
    await expect(compose.create(projectId, edl, person, key)).resolves.toMatchObject({ status: 'queued' })
  })

  it('不同项目可复用提交键，越权查询和取消与未找到相同', async () => {
    const { compose, projectId, otherProjectId, edl, otherEdl } = await setup()
    const key = uuidv7()
    const a = await compose.create(projectId, edl, person, key)
    const b = await compose.create(otherProjectId, otherEdl, person, key)
    expect(a.taskId).not.toBe(b.taskId)
    expect(() => compose.get(otherProjectId, a.taskId)).toThrow(ComposeError)
    expect(() => compose.get(otherProjectId, a.taskId)).toThrow(expect.objectContaining(notFound))
    expect(() => compose.edl(otherProjectId, a.taskId)).toThrow(expect.objectContaining(notFound))
    expect(compose.edl(projectId, a.taskId)).toEqual(edl)
    await expect(compose.cancel(otherProjectId, a.taskId)).rejects.toMatchObject(notFound)
    expect(compose.list(projectId, 20)).toEqual([a])
    expect(compose.list(otherProjectId, 20)).toEqual([b])
  })

  it('同键同参并发提交只入队一次，返回同一版本的任务', async () => {
    const { compose, projectId, edl } = await setup()
    const submit = (input: EditList) => compose.create(projectId, input, agent, 'session:call')
    const { version, clips, tracks, captions, output } = edl
    const [a, b] = await Promise.all([submit(edl), submit({ output, captions, tracks, clips, version })])
    expect(isUuidV7(a.taskId)).toBe(true)
    expect(a).toMatchObject({ status: 'queued', durationMs: 8000 })
    expect(b).toEqual(a)
    expect(compose.get(projectId, a.taskId)).toEqual(a)
    expect(compose.list(projectId, 20)).toEqual([a])
  })

  it('同项目同键更换清单或发起者时冲突，优先于新清单预检', async () => {
    const { compose, projectId, edl, otherEdl } = await setup()
    const key = 'session:call'
    const first = await compose.create(projectId, edl, agent, key)
    const conflict = { code: 'HUA_COMPOSE_KEY_CONFLICT' }
    const changed = { ...edl, tracks: [] }
    await expect(compose.create(projectId, changed, agent, key)).rejects.toMatchObject(conflict)
    await expect(compose.create(projectId, otherEdl, agent, key)).rejects.toMatchObject(conflict)
    await expect(compose.create(projectId, edl, person, key)).rejects.toMatchObject(conflict)
    const another = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'session', callId: 'another' })
    await expect(compose.create(projectId, edl, another, key)).rejects.toMatchObject(conflict)
    expect(compose.get(projectId, first.taskId)).toEqual(first)
  })

  it('排队取消立即结算，重复取消与同键重放均保留终态，换键才新建', async () => {
    const { compose, projectId, edl } = await setup()
    const key = uuidv7()
    const queued = await compose.create(projectId, edl, person, key)
    const cancelled = await compose.cancel(projectId, queued.taskId)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.statusVersion).toBeGreaterThan(queued.statusVersion)
    expect(queued.status).toBe('queued')
    expect(await compose.cancel(projectId, queued.taskId)).toEqual(cancelled)
    expect(await compose.create(projectId, edl, person, key)).toEqual(cancelled)
    const retry = await compose.create(projectId, edl, person, uuidv7())
    expect(retry.taskId).not.toBe(queued.taskId)
    expect(retry.status).toBe('queued')
  })

  it.each(['succeeded', 'failed'] as const)('先提交 %s 时取消不得覆盖原结果', async status => {
    const { compose, projectId, edl, start, finish } = await setup()
    const key = uuidv7()
    const { taskId } = await compose.create(projectId, edl, person, key)
    await start(taskId)
    const running = compose.get(projectId, taskId)
    expect(running.status).toBe('running')
    await finish(taskId, status)
    const final = compose.get(projectId, taskId)
    expect(final.status).toBe(status)
    expect(final.statusVersion).toBeGreaterThan(running.statusVersion)
    if (status === 'succeeded') expect(final.outputMediaId).toBeDefined()
    else expect(final.error).toBeDefined()
    expect(await compose.cancel(projectId, taskId)).toEqual(final)
    expect(await compose.create(projectId, edl, person, key)).toEqual(final)
    expect(compose.list(projectId, 1)).toEqual([final])
  })

  it('运行中先请求取消，资源释放后结算，丢弃迟到的成功结果', async () => {
    const { compose, projectId, edl, start, finish } = await setup()
    const { taskId } = await compose.create(projectId, edl, person, uuidv7())
    await start(taskId)
    const pending = await compose.cancel(projectId, taskId)
    expect(pending.status).toBe('running')
    expect(await compose.cancel(projectId, taskId)).toEqual(pending)
    await finish(taskId, 'succeeded')
    const final = compose.get(projectId, taskId)
    expect(final.status).toBe('cancelled')
    expect(final.outputMediaId).toBeUndefined()
    expect(await compose.cancel(projectId, taskId)).toEqual(final)
  })
}
