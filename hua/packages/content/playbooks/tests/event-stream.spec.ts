/**
 * PlaybookEventStream 单元测试。
 * 移植并适配自 `reference/mina/apps/api/src/modules/screenwriting/script-event-stream.test.ts`。
 */
import { expect, it } from 'vitest'
import { PlaybookEventStream, type PlaybookStreamItem } from '../src/event-stream.ts'

interface TestFrame extends PlaybookStreamItem {
  readonly id: string
}

const frame = (sequence: number): TestFrame => ({
  id: `event-${sequence}`,
  kind: 'changed',
  sequence,
})

it('背压暂停时折叠一万次唤醒，并按有界分页顺序回放全部事件', async () => {
  const hold = Promise.withResolvers<boolean>()
  let blocked = true
  let reads = 0
  let projected = 0
  const sent: number[] = []
  const limits: number[] = []
  const rows = Array.from({ length: 123 }, (_, index) => frame(index + 1))

  const stream = new PlaybookEventStream<TestFrame>({
    sinceSequence: 0,
    pageSize: 20,
    coalesceMs: 5,
    async read(after, limit) {
      reads++
      limits.push(limit)
      return rows.filter(row => row.sequence > after).slice(0, limit)
    },
    async project(row) {
      projected++
      return row
    },
    ready: () => (blocked ? hold.promise : Promise.resolve(true)),
    send: row => { sent.push(row.sequence) },
    fail: error => { throw error },
  })

  const work = stream.wake()
  let reused = true
  for (let i = 0; i < 10_000; i++) reused &&= stream.wake() === work
  expect(reused).toBe(true)
  expect(reads).toBe(0)
  expect(projected).toBe(0)

  blocked = false
  hold.resolve(true)
  await work

  expect(sent).toEqual(rows.map(row => row.sequence))
  expect(reads).toBe(7)
  expect(limits.every(limit => limit === 20)).toBe(true)

  rows.push(frame(124))
  await stream.wake()
  expect(sent.at(-1)).toBe(124)
  await stream.close()
})

it('空读取返回前并发到达的新提交会补读一页且不丢失事件', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const rows: TestFrame[] = []
  const sent: number[] = []
  let first = true

  const stream = new PlaybookEventStream<TestFrame>({
    sinceSequence: 0,
    coalesceMs: 5,
    async read(after, limit) {
      if (first) {
        first = false
        entered.resolve(undefined)
        await release.promise
        return []
      }
      return rows.filter(row => row.sequence > after).slice(0, limit)
    },
    project: async row => row,
    ready: async () => true,
    send: row => { sent.push(row.sequence) },
    fail: error => { throw error },
  })

  const work = stream.wake()
  await entered.promise
  rows.push(frame(1))
  void stream.wake()
  release.resolve(undefined)
  await work

  expect(sent).toEqual([1])
  await stream.close()
})

it('关闭流会等待在途投影并阻止迟到投递，不推进客户端游标', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const sent: number[] = []
  const cursors: number[] = []

  const stream = new PlaybookEventStream<TestFrame>({
    sinceSequence: 42,
    coalesceMs: 5,
    async read(after) {
      cursors.push(after)
      return [frame(43)]
    },
    async project(row) {
      entered.resolve(undefined)
      await release.promise
      return row
    },
    ready: async () => true,
    send: row => { sent.push(row.sequence) },
    fail: error => { throw error },
  })

  void stream.wake()
  await entered.promise
  const closed = stream.close()
  release.resolve(undefined)
  await closed

  expect(sent).toEqual([])
  expect(cursors).toEqual([42])
  await stream.wake()
  expect(cursors).toEqual([42])
})

it('投影或游标倒退失败时关闭流，不跳过事件也不重复报错', async () => {
  const errors: unknown[] = []
  const sent: number[] = []

  const failedProjection = new PlaybookEventStream<TestFrame>({
    sinceSequence: 0,
    coalesceMs: 5,
    read: async () => [frame(1)],
    project: async () => { throw new Error('lookup failed') },
    ready: async () => true,
    send: row => { sent.push(row.sequence) },
    fail: error => { errors.push(error) },
  })

  await failedProjection.wake()
  await failedProjection.wake()
  expect(errors).toHaveLength(1)
  expect(sent).toEqual([])
  await failedProjection.close()

  const cursorErrors: unknown[] = []
  const stuckCursor = new PlaybookEventStream<TestFrame>({
    sinceSequence: 5,
    coalesceMs: 5,
    read: async () => [frame(5)],
    project: async row => row,
    ready: async () => true,
    send: row => { sent.push(row.sequence) },
    fail: error => { cursorErrors.push(error) },
  })

  await stuckCursor.wake()
  expect(cursorErrors).toHaveLength(1)
  expect(sent).toEqual([])
  await stuckCursor.close()
})

it('reset 帧替换过期游标，并在后续读取中使用新的代际与缓冲下界', async () => {
  const cursors: unknown[][] = []
  const sent: TestFrame[] = []
  let readCount = 0
  const reset: TestFrame = {
    id: 'reset-4',
    kind: 'reset',
    sequence: 4,
    epoch: 'new-epoch',
    replayFloor: 3,
  }

  const stream = new PlaybookEventStream<TestFrame>({
    sinceSequence: 100,
    streamEpoch: 'old-epoch',
    replayFloor: 1,
    coalesceMs: 5,
    async read(...cursor) {
      cursors.push(cursor)
      const current = readCount++
      if (current === 0) return [reset]
      if (current === 1) return [frame(5)]
      return []
    },
    project: async row => row,
    ready: async () => true,
    send: row => { sent.push(row) },
    fail: error => { throw error },
  })

  await stream.wake()
  await stream.wake()

  expect(cursors).toEqual([
    [100, 50, 'old-epoch', 1],
    [4, 50, 'new-epoch', 3],
  ])
  expect(sent.map(row => [row.kind, row.sequence])).toEqual([
    ['reset', 4],
    ['changed', 5],
  ])
  await stream.close()
})

it('空闲探测仅在流游标、代际或作品修订变化时触发补读，无权访问时不读', async () => {
  const rows = [frame(1)]
  const sent: string[] = []
  const reads: Array<[number, string | undefined]> = []

  const stream = new PlaybookEventStream<TestFrame>({
    sinceSequence: 0,
    coalesceMs: 10,
    async read(after, limit, epoch) {
      reads.push([after, epoch])
      return rows.filter(row => row.sequence > after).slice(0, limit)
    },
    project: async row => row,
    ready: async () => true,
    send: row => { sent.push(row.id) },
    fail: error => { throw error },
  })

  await stream.wake()
  expect(sent).toEqual(['event-1'])
  const settle = () => new Promise(resolve => setTimeout(resolve, 35))

  // 首次探测仅记录基线；重复无变化探测不触发读取。
  stream.probe({ stream: { lastSequence: 1, replayFloor: 0, epoch: 'epoch-a' }, revision: 1 })
  for (let i = 0; i < 5; i++) {
    stream.probe({ stream: { lastSequence: 1, replayFloor: 0, epoch: 'epoch-a' }, revision: 1 })
  }
  await settle()
  expect(reads).toHaveLength(1)

  // 作品修订推进触发补读。
  stream.probe({ stream: { lastSequence: 1, replayFloor: 0, epoch: 'epoch-a' }, revision: 2 })
  await settle()
  expect(reads).toHaveLength(2)

  // 遗漏事件推进顺序号后触发补读。
  rows.push(frame(2))
  stream.probe({ stream: { lastSequence: 2, replayFloor: 0, epoch: 'epoch-a' }, revision: 2 })
  await settle()
  expect(sent.at(-1)).toBe('event-2')

  // 代际轮转时携带已学习的旧代际发起补读，以便服务端返回 reset。
  stream.probe({ stream: { lastSequence: 2, replayFloor: 0, epoch: 'epoch-b' }, revision: 2 })
  await settle()
  expect(reads.at(-1)).toEqual([2, 'epoch-a'])

  // 域失效或无权访问（undefined）不触发读取。
  const before = reads.length
  stream.probe(undefined)
  await settle()
  expect(reads).toHaveLength(before)

  await stream.close()
})

it('ready 返回 false 且未显式关闭时立即停止泵循环，不阻塞事件循环定时器', async () => {
  let readyCalls = 0
  let readCalls = 0
  const sent: number[] = []

  const stream = new PlaybookEventStream<TestFrame>({
    sinceSequence: 0,
    coalesceMs: 10,
    read: async () => {
      readCalls++
      return [frame(1)]
    },
    project: async row => row,
    ready: async () => {
      readyCalls++
      return false
    },
    send: row => { sent.push(row.sequence) },
    fail: error => { throw error },
  })

  stream.notify(1)
  await new Promise<void>(resolve => { setTimeout(resolve, 60) })

  expect(readyCalls).toBe(1)
  expect(readCalls).toBe(0)
  expect(sent).toEqual([])
  await stream.close()
})
