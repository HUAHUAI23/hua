import type { KnowledgeRuntimePort, KnowledgeContextSnapshot } from './knowledge-runtime.port'
import { textHash } from './domain/content-fingerprint'

/** No I/O, provider requests, billing, or prompt changes while rollout is off. */
export const disabledKnowledgeRuntime: KnowledgeRuntimePort = Object.freeze({
  async bindRun() { return { id: null, decision: 'off' as const, reason: 'runtime_disabled' } },
  async prepareBatch() { return [] },
  async resolveTarget(): Promise<KnowledgeContextSnapshot> {
    return { id: null, text: '', hash: textHash(''), tokenCount: 0, visibility: 'user', degradedReason: 'runtime_disabled', constraints: [] }
  },
})
