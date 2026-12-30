/** Local provider/recipient fixtures; the kernel and PostgreSQL repository remain real. */
import type { Sql } from 'postgres'
import { z } from 'zod'
import type { KernelDeps } from '../../modules/agent-kernel/services/kernel-deps'
import { Dispatcher } from '../../modules/agent-kernel/services/dispatcher'
import { JobsService } from '../../modules/agent-kernel/services/jobs.service'
import { WakeService } from '../../modules/agent-kernel/services/wake.service'
import type { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { resolveAgent, type AgentManifest } from '../../modules/agent-kernel/public/manifest'
import type { CapabilityPack } from '../../modules/agent-kernel/public/capability'

export const createJobTestRuntime = (repository: DrizzleAgentKernelRepository, client: Sql) => {
  const pack: CapabilityPack = {
    key: 'demo', domainNote: () => '', artifacts: [],
    facts: { read: async () => ({ text: '', fingerprint: '', artifacts: [], describeChange: () => undefined }) },
    probes: { clip: async () => 'succeeded' },
    tools: [{
      name: 'render', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: false, targets: [] }, sideEffect: 'spend', requires: [], produces: [],
      description: () => 'Render a local fixture.', parameters: z.object({}),
      execute: async () => { throw new Error('Recovery must not submit another tool request.') },
      complete: async () => ({ status: 'succeeded', summary: 'Local clip ready.', costCredits: 7 }),
    }],
  }
  const manifest: AgentManifest = {
    key: 'demo', version: 1, titleMessageKey: 't', descriptionMessageKey: 'd', highlights: [], starters: [], packs: ['demo'],
    identity: () => 'Local crash test.', guides: [], defaults: { autonomy: 'auto' },
  }
  const agent = resolveAgent(manifest, [pack])
  const deps: KernelDeps = {
    repository, catalog: { list: () => [agent], get: key => key === 'demo' ? agent : undefined },
    runner: {
      createConversation: async () => { throw new Error('Unused') },
      userTurn: async () => { throw new Error('Unused') },
      noticeTurn: async (_session, input) => {
        // Same recipient guarantee as chat clientMessageId: retries converge on one delivery.
        await client`INSERT INTO test_wakes (id) VALUES (${input.clientMessageId}) ON CONFLICT DO NOTHING`
        return { runId: input.clientMessageId, messageId: `assistant:${input.clientMessageId}`, status: 'queued' as const }
      },
      inspectRun: async () => undefined,
      rename: async () => {}, chooseModel: async () => {}, cancel: async () => {}, purge: async () => {},
    },
    transcript: { post: async () => {}, signal: () => {} },
  }
  return { jobs: new JobsService(deps, new Dispatcher(deps), new WakeService(deps)), deps }
}
