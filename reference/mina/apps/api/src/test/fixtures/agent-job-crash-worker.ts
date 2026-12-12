/** Real worker killed by SIGKILL at a job transaction boundary. */
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { createJobTestRuntime } from './agent-job-runtime'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
const url = new URL(process.env.MINA_TEST_AGENT_JOB_DATABASE!)
if (url.hostname !== '127.0.0.1' || url.port !== '55439') throw new Error('Local database required.')
const client = postgres(url.toString(), { max: 3, onnotice() {} })
const repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
const boundary = process.env.MINA_TEST_AGENT_JOB_BOUNDARY
if (boundary === 'uncommitted') {
  const complete = repository.completeJob.bind(repository)
  repository.completeJob = async (...args) => {
    await complete(...args)
    console.log('JOB_UPDATED_UNCOMMITTED')
    return new Promise(() => {})
  }
} else if (boundary === 'committed') {
  repository.claimOutbox = async () => {
    console.log('JOB_COMMITTED_BEFORE_DELIVERY')
    return new Promise(() => {})
  }
} else throw new Error('Unknown boundary.')
const { jobs } = createJobTestRuntime(repository, client)
await jobs.finish((await repository.findJob('job'))!)
throw new Error('The parent should have killed this worker.')
