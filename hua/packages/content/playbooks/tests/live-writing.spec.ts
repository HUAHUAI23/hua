/** 正在写的正文：订阅收到的内容完整且不重复，修正、停下和重新订阅都能对上。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainPreviewEvent, ChainRunId } from '@hua/chains'
import type { RunId, ScriptId, StageId, StepId, WritingFrame } from '@hua/playbooks/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LiveWritings } from '../src/live-writing.ts'

const scriptId = brandString<ScriptId>('script')
const position = { stageId: brandString<StageId>('stage'), stepId: brandString<StepId>('step'), episode: 3 }
const run = (id: string) => ({ id: brandString<RunId>(id), scriptId, position, materials: [] })
type Step = { kind: 'request' | 'received' } | { kind: 'text' | 'thinking'; delta: string }
const event = (step: Step, attempt = 1): ChainPreviewEvent => ({ runId: brandString<ChainRunId>('chain'), unit: 0, attempt, ...step })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** 按协议拼出客户端看到的正文。 */
function reader(live: LiveWritings) {
  const controller = new AbortController()
  const frames: WritingFrame[] = []
  const seen = { text: '', thinking: '' }
  const done = (async () => {
    for await (const frame of live.watch(scriptId, controller.signal)) {
      frames.push(frame)
      if (frame.kind === 'idle') continue
      expect(frame.text.offset).toBeLessThanOrEqual(seen.text.length)
      seen.text = seen.text.slice(0, frame.text.offset) + frame.text.append
      seen.thinking = seen.thinking.slice(0, frame.thinking.offset) + frame.thinking.append
    }
  })()
  return { frames, seen, stop: async () => { controller.abort(); await vi.advanceTimersByTimeAsync(200); await done } }
}

const settle = () => vi.advanceTimersByTimeAsync(150)

it('逐段正文合并发送，中途订阅先收到全文，写完后回到空闲', async () => {
  const live = new LiveWritings(() => {})
  const early = reader(live)
  await settle()
  expect(early.frames).toEqual([{ kind: 'idle' }])

  const first = run('first')
  live.open(first, '')
  live.push(first, event({ kind: 'request' }))
  live.push(first, event({ kind: 'thinking', delta: '先想冲突' }))
  await settle()
  expect(early.frames.at(-1)).toMatchObject({ kind: 'writing', runId: 'first', position, materials: [], phase: 'thinking' })

  for (const delta of ['第', '一', '场']) live.push(first, event({ kind: 'text', delta }))
  await settle()
  expect(early.frames.at(-1)).toMatchObject({ phase: 'writing', text: { offset: 0, append: '第一场' }, thinking: { offset: 4, append: '' } })
  expect(early.frames.at(-1)).not.toHaveProperty('materials')

  const late = reader(live)
  await settle()
  live.push(first, event({ kind: 'text', delta: '\n渡口' }))
  await settle()
  expect(early.seen).toEqual({ text: '第一场\n渡口', thinking: '先想冲突' })
  expect(late.seen).toEqual(early.seen)

  live.close(first)
  await settle()
  expect(early.frames.at(-1)).toEqual({ kind: 'idle' })
  // 运行结束后迟到的内容不再显示。
  live.push(first, event({ kind: 'text', delta: '迟到' }))
  await settle()
  expect(early.seen.text).toBe('第一场\n渡口')
  await Promise.all([early.stop(), late.stop()])
})

it('修正稿出现前保留上一稿，修正途中停下时留下正在显示的修正稿', async () => {
  const live = new LiveWritings(() => {})
  const reading = reader(live)
  const first = run('first')
  live.open(first, '')
  live.push(first, event({ kind: 'request' }))
  live.push(first, event({ kind: 'text', delta: '完整的第一稿' }))
  live.push(first, event({ kind: 'received' }))
  await settle()
  expect(live.progress(first)).toEqual({ phase: 'checking', characters: 6, continuable: true })

  live.push(first, event({ kind: 'request' }, 2))
  live.push(first, event({ kind: 'text', delta: '' }, 2))
  await settle()
  expect(reading.frames.at(-1)).toMatchObject({ phase: 'repairing' })
  expect(reading.seen.text).toBe('完整的第一稿')

  live.push(first, event({ kind: 'text', delta: '修正' }, 2))
  await settle()
  expect(reading.seen.text).toBe('修正')
  expect(live.text(first)).toBe(reading.seen.text)

  live.push(first, event({ kind: 'text', delta: '后的稿' }, 2))
  live.push(first, event({ kind: 'received' }, 2))
  expect(live.text(first)).toBe('修正后的稿')
  await reading.stop()
})

it('接着写时从保留的开头显示，每次修正也从开头重来', async () => {
  const live = new LiveWritings(() => {})
  const reading = reader(live)
  const next = run('next')
  live.open(next, '第一场\n')
  live.push(next, event({ kind: 'request' }))
  live.push(next, event({ kind: 'text', delta: '第二场' }))
  live.push(next, event({ kind: 'received' }))
  live.push(next, event({ kind: 'request' }, 2))
  live.push(next, event({ kind: 'text', delta: '改好的第二场' }, 2))
  await settle()
  expect(reading.seen.text).toBe('第一场\n改好的第二场')
  await reading.stop()
})

it('只在完整重复原文后去重，静默时也按时保存屏幕上的正文', async () => {
  const save = vi.fn()
  const live = new LiveWritings(save)
  const reading = reader(live)
  const next = run('next')
  const common = '船夫撑起竹篙。'.repeat(8)
  const opening = common + '她把密信交给了船夫。'
  live.open(next, opening)
  live.push(next, event({ kind: 'text', delta: common }))
  await settle()
  expect(reading.seen.text).toBe(opening + common)
  live.push(next, event({ kind: 'text', delta: '她把密信交给了船夫。船开了。' }))
  await settle()
  expect(reading.seen.text).toBe(opening + '船开了。')
  expect(live.text(next)).toBe(reading.seen.text)
  vi.advanceTimersByTime(32_000)
  expect(save.mock.calls).toEqual([['next', reading.seen.text]])
  await reading.stop()
})

it('写作中按间隔合并保存，不随每段内容写入，换一次运行后互不影响', () => {
  const save = vi.fn<(id: RunId, text: string) => void>()
  const live = new LiveWritings(save)
  const first = run('first')
  live.open(first, '')
  for (let index = 0; index < 120; index++) {
    live.push(first, event({ kind: 'text', delta: '字' }))
    vi.advanceTimersByTime(100)
  }
  expect(save.mock.calls.map(([id, text]) => [id, text.length])).toEqual([['first', 50], ['first', 100]])

  const second = run('second')
  live.open(second, '')
  live.close(first)
  live.push(first, event({ kind: 'text', delta: '旧' }))
  expect(live.text(first)).toBeUndefined()
  expect(live.progress(second)).toEqual({ phase: 'reading', characters: 0, continuable: false })
  expect(live.text(second)).toBeUndefined()
  live.push(second, event({ kind: 'text', delta: '新' }))
  live.close(second)
  vi.advanceTimersByTime(32_000)
  expect(save).toHaveBeenCalledTimes(2)
})
