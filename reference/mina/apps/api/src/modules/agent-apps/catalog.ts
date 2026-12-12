import type { CapabilityPack } from '../agent-kernel/public/capability'
import { resolveAgent, type AgentCatalog, type AgentManifest, type ResolvedAgent } from '../agent-kernel/public/manifest'
import { aigcManifest } from './aigc/manifest'

/** Every first-party agent. Adding one is a directory and a line here. */
export const AGENT_MANIFESTS: readonly AgentManifest[] = [aigcManifest]

/**
 * The agents this deployment offers (docs/design/agent-plaza/03 §1). `enabled` is read on every
 * call, so an operator's change takes effect without a restart; absent, every agent is offered.
 */
export const createAgentCatalog = (packs: readonly CapabilityPack[], enabled?: () => readonly string[] | undefined): AgentCatalog => {
  const resolved = new Map<string, ResolvedAgent>(AGENT_MANIFESTS.map(manifest => [manifest.key, resolveAgent(manifest, packs)]))
  const offered = (): ResolvedAgent[] => {
    const keys = enabled?.()
    return keys ? keys.flatMap(key => { const agent = resolved.get(key); return agent ? [agent] : [] }) : [...resolved.values()]
  }
  return { list: offered, get: key => offered().find(agent => agent.manifest.key === key) }
}
