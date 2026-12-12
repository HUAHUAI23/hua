import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { Dispatcher } from '../../modules/agent-kernel/services/dispatcher'
import { createReceiptTestRuntime } from './agent-receipt-runtime'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
const database = new URL(process.env.MINA_TEST_AGENT_RECEIPT_DATABASE!)
const provider = new URL(process.env.MINA_TEST_AGENT_RECEIPT_PROVIDER!)
if (database.hostname !== '127.0.0.1' || database.port !== '55439' || provider.hostname !== '127.0.0.1') throw new Error('Local fixtures required.')
const client = postgres(database.toString(), { max: 3, onnotice() {} })
const repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
const runtime = createReceiptTestRuntime(repository, client, provider.toString().replace(/\/$/, ''))
await new Dispatcher(runtime.deps).dispatch('session', runtime.deps.catalog.get('demo')!, { id: 'paid-call', name: 'render', args: {} })
throw new Error('The parent should kill this worker while the provider reply is still pending.')
