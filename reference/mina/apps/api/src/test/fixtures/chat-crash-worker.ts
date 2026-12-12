/** Local-only worker for killing a real process at deterministic chat boundaries. */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { DrizzleChatRepository } from '../../modules/chat/chat.drizzle-repository'
import { ChatService } from '../../modules/chat/chat.service'
import { InMemoryChatEventBus } from '../../modules/chat/chat-event-bus'
import { MediaObjectService } from '../../modules/media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../doubles'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
const provider = new URL(process.env.MINA_TEST_CHAT_PROVIDER!)
const url = new URL(process.env.MINA_TEST_CHAT_DATABASE!)
if (provider.hostname !== '127.0.0.1' || url.hostname !== '127.0.0.1' || url.port !== '55439') throw new Error('Local test endpoints required.')
const client = postgres(url.toString(), { max: 2, onnotice() {} })
const repository = new DrizzleChatRepository(drizzle({ client }) as MinaDbClient)
if (process.env.MINA_TEST_CHAT_BOUNDARY === 'saved') {
  repository.completeAssistantMessage = async () => {
    console.log('CHAT_RESULT_SAVED')
    return new Promise(() => {})
  }
}
const service = new ChatService(repository,
  new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('Unused media path') } }),
  new InMemoryChatEventBus(), {
    isEnabled: () => true,
    async streamAssistantMessage(input) {
      const response = await fetch(provider, { method: 'POST', ...(input.control ? { signal: input.control.signal } : {}) })
      return { status: 'sent', parts: [{ type: 'text', text: await response.text() }] }
    },
  }, { assistantRunTimeoutMs: 120_000 })
await service.reconcileAssistantRuns()
// The parent kills this worker with SIGKILL. No production signal handler participates.
setInterval(() => {}, 1000)
