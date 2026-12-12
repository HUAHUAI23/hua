import type { Sql } from 'postgres'
import type { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { createJobTestRuntime } from './agent-job-runtime'

/** Local HTTP provider with the same intent/key/receipt boundary used by paid job tools. */
export const createReceiptTestRuntime = (repository: DrizzleAgentKernelRepository, client: Sql, providerUrl: string) => {
  const runtime = createJobTestRuntime(repository, client)
  const tool = runtime.deps.catalog.get('demo')!.packs[0]!.tools[0]!
  tool.estimate = async () => ({ credits: 10 })
  tool.execute = async context => {
    const response = await fetch(`${providerUrl}/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: context.idempotencyKey }), signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('Local provider submission failed.')
    const receipt = await response.json() as { id: string }
    return { status: 'started', summary: 'Provider accepted the clip.', job: { title: 'Recovered clip', targets: [{ kind: 'clip', refId: receipt.id }] } }
  }
  tool.reconcile = async context => {
    const response = await fetch(`${providerUrl}/jobs?key=${encodeURIComponent(context.idempotencyKey)}`, { signal: AbortSignal.timeout(5_000) })
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error('Local provider receipt lookup failed.')
    const receipt = await response.json() as { id: string; idempotencyKey: string }
    if (receipt.idempotencyKey !== context.idempotencyKey) throw new Error('Receipt key mismatch.')
    return { status: 'succeeded', receipt, result: { status: 'started', summary: 'Provider accepted the clip.',
      job: { title: 'Recovered clip', targets: [{ kind: 'clip', refId: receipt.id }] } } }
  }
  return runtime
}
