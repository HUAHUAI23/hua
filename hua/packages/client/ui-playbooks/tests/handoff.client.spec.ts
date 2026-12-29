/** 交接引用只随输入框的本次发送生效。 */
import { Context } from '@deepseek-ai/cordis'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DocumentId } from '@hua/documents/types'
import { uuidv7 } from '@hua/ids'
import type { ScriptId } from '@hua/playbooks/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerHandoff } from '../src/client/handoff.ts'
import { zh } from '../src/client/locales.ts'

it('仅发送引用的尝试核对定稿，拒收后关闭确认，历史纯文字不再核对', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const sessionId = SessionId('writing')
  const scriptId = brandString<ScriptId>(uuidv7())
  const draft = { episode: 1, documentId: brandString<DocumentId>(uuidv7()), version: 1 }
  const handoff = { scriptId, finalDrafts: [draft], text: '请制作《雾港灯塔》' }
  const refs: ReferenceInsert[] = []
  const input = {
    state: { getSnapshot: () => ({
      occurrences: refs.map((ref, occurrenceId) => ({ ...ref, occurrenceId, offset: 0, length: ref.clipboardText.length })),
    }) },
    canInsertReferences: () => true,
    addReferences: (items: readonly ReferenceInsert[]) => { refs.push(...items); return true },
    notify: vi.fn(),
    focus: vi.fn(),
  }
  const registerSource = vi.fn((_source: InputTriggerSource) => () => {})
  ctx.provide('inputTriggers', { registerSource })
  let disconnected = false
  const dispose = vi.fn()
  const confirmHandoff = vi.fn(() => ({
    async *[Symbol.asyncIterator]() {
      if (disconnected) throw new Error('offline')
      yield true
    },
    dispose,
  }))
  ctx.provide('remote', { writingContext: { confirmHandoff } })
  const insert = registerHandoff(ctx, key => zh[key], () => input)
  await vi.waitFor(() => { expect(registerSource).toHaveBeenCalledOnce() })
  const codec = registerSource.mock.calls[0]![0].codec!
  expect(insert(sessionId, handoff, [handoff.text, '第 1 集（第 1 版）'])).toBe(true)
  const { signal } = new AbortController()
  const requestId = brandString<SessionRequestId>(uuidv7())
  expect(await Promise.all(refs.map(item => codec.serialize(item.ref, signal)))).toEqual([handoff.text, '第 1 集（第 1 版）'])
  expect(confirmHandoff).not.toHaveBeenCalled()
  const refused = await ctx.waterfall('conversation/submit-prompt', { sessionId, requestId, signal }, async () => {
    expect(confirmHandoff).toHaveBeenCalledWith(sessionId, requestId, handoff, signal)
    expect(dispose).not.toHaveBeenCalled()
    return { kind: 'error' as const }
  })
  expect(refused.kind).toBe('error')
  expect(dispose).toHaveBeenCalledOnce()
  refs.length = 0
  const replay = await ctx.waterfall('conversation/submit-prompt', {
    sessionId, requestId: brandString<SessionRequestId>(uuidv7()), signal: new AbortController().signal,
  }, async () => ({ kind: 'success' as const }))
  expect(replay.kind).toBe('success')
  expect(confirmHandoff).toHaveBeenCalledOnce()

  disconnected = true
  expect(insert(sessionId, handoff, [handoff.text, '第 1 集（第 1 版）'])).toBe(true)
  const retry = new AbortController()
  await Promise.all(refs.map(item => codec.serialize(item.ref, retry.signal)))
  const send = vi.fn(async () => ({ kind: 'success' as const }))
  await expect(ctx.waterfall('conversation/submit-prompt', {
    sessionId, requestId: brandString<SessionRequestId>(uuidv7()), signal: retry.signal,
  }, send)).rejects.toThrow(zh.handoffConfirm)
  expect(send).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledTimes(2)
})
