import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createConfirm, internals } from '../src/confirm.ts'

const original = { ...internals }
let shown: string
beforeEach(() => {
  shown = ''
  internals.stderr = { write: text => { shown += text } }
})
afterEach(() => { Object.assign(internals, original) })

it.each([['y', 'allowed-once'], [' YES ', 'allowed-once'], ['', 'rejected'], ['n', 'rejected'], ['yep', 'rejected']])('回答 %j 的结果是 %s', async (answer, outcome) => {
  internals.ask = () => Promise.resolve(answer)
  await expect(createConfirm()(['模型：GPT image 1'], '提交生成？')).resolves.toBe(outcome)
  expect(shown).toBe('\n模型：GPT image 1\n')
})

it('同时到达的请求依次提问，已取消的不再提问', async () => {
  const answers: ((answer: string) => void)[] = []
  const ask = vi.fn(() => new Promise<string>(resolve => { answers.push(resolve) }))
  internals.ask = ask
  const confirm = createConfirm()
  const stopped = new AbortController()
  const outcomes = [confirm(['第一项'], '？'), confirm(['第二项'], '？', stopped.signal), confirm(['第三项'], '？')]
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledTimes(1) })
  expect(shown).not.toContain('第二项')
  stopped.abort()
  answers[0]!('y')
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledTimes(2) })
  answers[1]!('n')
  await expect(Promise.all(outcomes)).resolves.toEqual(['allowed-once', 'cancelled', 'rejected'])
  expect(shown).not.toContain('第二项')
})

it('终端同意回调晚于停止信号时取消本次生成', async () => {
  const stop = new AbortController()
  internals.ask = async () => {
    stop.abort()
    return 'y'
  }
  await expect(createConfirm()([], '提交生成？', stop.signal)).resolves.toBe('cancelled')
})

it('终端出错时视为取消，不影响下一个问题', async () => {
  internals.ask = vi.fn().mockRejectedValueOnce(new Error('EIO')).mockResolvedValueOnce('y')
  const confirm = createConfirm()
  await expect(confirm([], '？')).resolves.toBe('cancelled')
  await expect(confirm([], '？')).resolves.toBe('allowed-once')
})
