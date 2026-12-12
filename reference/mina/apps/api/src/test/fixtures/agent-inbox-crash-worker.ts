import postgres from 'postgres'
import { createInboxTestRuntime } from './agent-inbox-runtime'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
const url = new URL(process.env.MINA_TEST_AGENT_INBOX_DATABASE!)
if (url.hostname !== '127.0.0.1' || url.port !== '55439') throw new Error('Local database required.')
const client = postgres(url.toString(), { max: 5, onnotice() {} })
const entered = Promise.withResolvers<void>()
const runtime = createInboxTestRuntime(client, { isEnabled: () => true, streamAssistantMessage: async () => {
  entered.resolve()
  return new Promise(() => {})
} })
await runtime.kernel.sessions.send('acct', 'session', { parts: [{ type: 'text', text: 'Write the original draft.' }], clientMessageId: 'original' }, 'en')
await entered.promise
runtime.kernel.turns.interruptCommitted = async () => {
  console.log('INBOX_COMMITTED_BEFORE_CANCEL')
  return new Promise(() => {})
}
await runtime.kernel.sessions.send('acct', 'session', {
  parts: [{ type: 'text', text: 'Correction: deliver a concise Chinese answer instead.' }], clientMessageId: 'correction',
}, 'en')
throw new Error('The parent should have killed this worker.')
