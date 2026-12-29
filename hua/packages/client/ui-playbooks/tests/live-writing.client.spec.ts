import { brandString } from '@deepseek-ai/dsh-brand'
import type { RunId, WritingFrame } from '@hua/playbooks'
import { describe, expect, it, vi } from 'vitest'
import { applyWritingFrame, createLiveWriting } from '../src/client/liveWriting.ts'
import { at } from './workbench.client.ts'

const first = brandString<RunId>('run-1')
const second = brandString<RunId>('run-2')

function frame(runId: RunId, offset: number, append: string, more: Partial<Extract<WritingFrame, { kind: 'writing' }>> = {}): WritingFrame {
  return {
    kind: 'writing', runId, position: at.outline, phase: 'writing', elapsedMs: 3000, idleMs: 1000,
    text: { offset, append }, thinking: { offset: 0, append: '' }, ...more,
  }
}

describe('正在写的正文', () => {
  it('按位置拼接新增部分，重写时从指定位置换掉，时刻按本机时钟换算', () => {
    let live = applyWritingFrame(undefined, frame(first, 0, '开头。', { materials: [] }), 10_000)
    expect(live).toMatchObject({ text: '开头。', startedAt: 7000, activeAt: 9000 })
    live = applyWritingFrame(live, frame(first, 3, '接着写'), 11_000)
    expect(live?.text).toBe('开头。接着写')
    live = applyWritingFrame(live, frame(first, 0, '重写'), 12_000)
    expect(live?.text).toBe('重写')
  })

  it('停下后保留最后的正文，另一次写作从头开始', () => {
    const live = applyWritingFrame(undefined, frame(first, 0, '第一集'), 0)
    expect(applyWritingFrame(live, { kind: 'idle' }, 0)).toBe(live)
    expect(applyWritingFrame(live, frame(second, 0, '第二集'), 0)).toMatchObject({ runId: second, text: '第二集' })
  })

  it.each([
    ['连接断开时重新订阅', new Error('offline'), 2],
    ['作品已删除时不再重试', Object.assign(new Error('gone'), { code: 'HUA_PLY_NOT_FOUND' }), 1],
  ])('%s', async (_, failure, attempts) => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const watch = vi.fn(async function* (signal: AbortSignal): AsyncGenerator<WritingFrame> {
      if (watch.mock.calls.length === 1) throw failure
      yield frame(first, 0, '恢复')
      await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }) })
    })
    const live = createLiveWriting(watch)
    const done = live.follow(controller.signal)
    await vi.advanceTimersByTimeAsync(1000)
    expect(watch).toHaveBeenCalledTimes(attempts)
    expect(live.getSnapshot()?.text).toBe(attempts > 1 ? '恢复' : undefined)
    controller.abort()
    await vi.advanceTimersByTimeAsync(0)
    await done
    vi.useRealTimers()
  })
})
