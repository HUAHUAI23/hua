import { afterAll, describe, expect, test } from 'bun:test'
import type { ChatMessageDeltaEvent, ChatMessageSnapshotEvent } from '@mina/contracts/modules/chat'
import { RedisRealtimeBridge } from './realtime-bridge'
import { RedisChatLiveStreamStore } from '../../modules/chat/chat-live-stream-store'

const url = process.env.MINA_REDIS_TEST_URL
const prefix = `mina_test_${crypto.randomUUID().replaceAll('-', '')}`
const waitFor = async (predicate: () => boolean) => {
  for (let i = 0; i < 200 && !predicate(); i += 1) await new Promise(resolve => setTimeout(resolve, 10))
  expect(predicate()).toBe(true)
}

describe.skipIf(!url)('Redis realtime bridge and live chat streams', () => {
  const bridges: RedisRealtimeBridge[] = []
  const bridge = () => { const created = new RedisRealtimeBridge(url!, prefix); bridges.push(created); return created }
  afterAll(() => { for (const created of bridges) created.close() })

  test('delivers to other replicas only, and restores subscriptions after the connection is killed', async () => {
    const a = bridge(), b = bridge()
    const onA: unknown[] = [], onB: unknown[] = []
    a.subscribe('chat:thread_1', payload => onA.push(payload))
    b.subscribe('chat:thread_1', payload => onB.push(payload))
    await new Promise(resolve => setTimeout(resolve, 100))
    a.publish('chat:thread_1', { n: 1 })
    await waitFor(() => onB.length === 1)
    expect(onA).toEqual([])

    let resubscribed = 0
    b.onResubscribed(() => { resubscribed += 1 })
    await a.command('CLIENT', ['KILL', 'TYPE', 'pubsub'])
    await waitFor(() => resubscribed > 0)
    a.publish('chat:thread_1', { n: 2 })
    await waitFor(() => onB.length === 2)
    await new Promise(resolve => setTimeout(resolve, 100))
    // Exactly once: the reconnect must not leave a duplicate listener behind.
    expect(onB).toEqual([{ n: 1 }, { n: 2 }])
  })

  test('live streams append, reseed and refuse stale writes atomically', async () => {
    const store = new RedisChatLiveStreamStore(bridge(), prefix)
    const owner = { accountId: 'account', threadId: 'thread_live', messageId: 'message_live' }
    const at = new Date().toISOString()
    let text = ''
    let sequence = 0
    const snapshot = (): ChatMessageSnapshotEvent => ({ protocol: 2, id: 'e', createdAt: at, messageId: owner.messageId, threadId: owner.threadId,
      type: 'chat.message.snapshot', text, stream: { runId: 'run', attempt: 1, sequence, offset: 0, length: text.length } })
    const delta = (chunk: string): ChatMessageDeltaEvent => {
      const event: ChatMessageDeltaEvent = { protocol: 2, id: 'e', createdAt: at, messageId: owner.messageId, threadId: owner.threadId,
        type: 'chat.message.delta', runId: 'run', attempt: 1, sequence: sequence + 1, offset: text.length, delta: chunk }
      sequence += 1; text += chunk
      return event
    }
    store.record(owner, snapshot(), snapshot)
    store.record(owner, delta('你好，'), snapshot)
    store.record(owner, delta('world'), snapshot)
    await waitFor(() => true)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await store.read(owner.messageId)).toMatchObject({ text: '你好，world', accountId: 'account', stream: { sequence: 2, offset: 0, length: 8 } })
    expect((await store.readThread(owner.threadId))?.messageId).toBe(owner.messageId)

    // A stale write for an older sequence changes nothing.
    store.record(owner, { ...delta('!'), sequence: 1 }, snapshot)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect((await store.read(owner.messageId))?.text).toBe('你好，world')

    // The stored text vanished (eviction, restart): the next append is refused and the writer reseeds.
    const keys = [`${prefix}:live:${owner.messageId}:text`, `${prefix}:live:${owner.messageId}:meta`]
    text = '你好，world'; sequence = 2
    await bridges.at(-1)!.command('DEL', keys)
    store.record(owner, delta(' again'), snapshot)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await store.read(owner.messageId)).toBeUndefined()
    store.record(owner, delta('.'), snapshot)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await store.read(owner.messageId)).toMatchObject({ text: '你好，world again.', stream: { sequence: 4, length: 15 } })

    store.clear(owner)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await store.read(owner.messageId)).toBeUndefined()
  })
})
