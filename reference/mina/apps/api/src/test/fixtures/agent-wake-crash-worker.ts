/** Worker killed after the durable wake claim and notice/run commit. */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { createJobTestRuntime } from './agent-job-runtime'
import { WakeService } from '../../modules/agent-kernel/services/wake.service'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
const url = new URL(process.env.MINA_TEST_AGENT_WAKE_DATABASE!)
if (url.hostname !== '127.0.0.1' || url.port !== '55439') throw new Error('Local database required.')
const client = postgres(url.toString(), { max: 3, onnotice() {} })
const repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
const { deps } = createJobTestRuntime(repository, client)
deps.runner.noticeTurn = async (_session, input) => {
  const runId = `wake-run:${input.clientMessageId}`
  await client`INSERT INTO test_wake_runs (client_message_id, run_id, message_id, status) VALUES (${input.clientMessageId}, ${runId}, ${`assistant:${runId}`}, 'queued') ON CONFLICT (client_message_id) DO NOTHING`
  console.log('WAKE_RUN_COMMITTED')
  return new Promise(() => {})
}
const wake = new WakeService(deps)
await wake.wake('session', [], 'crash')
throw new Error('The parent should have killed this worker.')
