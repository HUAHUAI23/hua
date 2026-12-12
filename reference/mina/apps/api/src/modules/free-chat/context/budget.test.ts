import { describe, expect, test } from 'bun:test'
import { compiledPresets } from '../system-prompt-pack/generated'
import { FreeChatMessagesService } from '../services/messages.service'
import type { FreeChatRepository } from '../free-chat.repository'
import type { FreeChatRuntime } from '../services/ports'
import type { FreeChatCaches } from './caches'
import type { FreeChatNotifier } from '../services/notifier'
import type { FreeChatOutputsService } from '../services/outputs.service'
import { fitsFreeChatInput, freeChatHistoryBudget } from './budget'

describe('free chat follows the connection capacity policy', () => {
  test.each([undefined, 48_000, 57_000, 128_000])('the full long-outline system preset respects window %s', async window => {
    const preset = compiledPresets.find(item => item.name === '01长篇梗概')!
    let sent = 0
    const contexts: unknown[] = []
    const service = new FreeChatMessagesService({
      findConversation: async () => ({ activeLaneId: 'lane' }),
      findLane: async () => ({ id: 'lane', status: 'ready', systemPreset: preset }),
      touchLane: async () => {},
    } as unknown as FreeChatRepository, {
      createMessage: async () => { sent++; return { createdAt: '2026-10-27T00:00:00Z' } },
    } as unknown as FreeChatRuntime, {} as FreeChatCaches,
    { windowTokens: async (model, context) => { contexts.push([model, context]); return window } },
    {} as FreeChatNotifier, {} as FreeChatOutputsService)
    const sending = service.send('account', 'user', 'thread', { laneId: 'lane', parts: [{ type: 'text', text: '你好' }] }, 'zh-Hans')
    if (window === 48_000) {
      await expect(sending).rejects.toMatchObject({ code: 'FREE_CHAT_CONTEXT_TOO_LARGE' })
      expect(sent).toBe(0)
    } else { await sending; expect(sent).toBe(1) }
    expect(contexts).toEqual([[undefined, { accountId: 'account' }]])
  })

  test('known input overflow is rejected and unknown capacity never becomes a fabricated 64k ceiling', () => {
    expect(fitsFreeChatInput(108_656, undefined)).toBe(true)
    expect(fitsFreeChatInput(54_640, 48_000)).toBe(false)
    expect(fitsFreeChatInput(54_640, 57_000)).toBe(true)
    expect(freeChatHistoryBudget(54_640, 57_000)).toBe(0)
    expect(freeChatHistoryBudget(108_656, undefined)).toBe(48_000)
  })
})
