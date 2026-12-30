import type { CapabilityPack } from '../agent-kernel/public/capability'
import { resolveAgent, type AgentCatalog, type AgentManifest, type ResolvedAgent } from '../agent-kernel/public/manifest'
import { editroomManifest } from './editroom/manifest'
import { aigcManifest } from './aigc/manifest'

/** Every first-party agent. Adding one is a directory and a line here. */
export const AGENT_MANIFESTS: readonly AgentManifest[] = [aigcManifest]

/**
 * The agents this deployment offers (docs/design/agent-plaza/03 §1). `enabled` is read on every
 * call, so an operator's change takes effect without a restart; absent, every agent is offered.
 */
export const createAgentCatalog = (packs: readonly CapabilityPack[], enabled?: () => readonly string[] | undefined,
  retired: readonly ResolvedAgent[] = []): AgentCatalog => {
  const resolved = new Map<string, ResolvedAgent>(AGENT_MANIFESTS.map(manifest => [manifest.key, resolveAgent(manifest, packs)]))
  if (packs.some(pack => pack.name === 'editing')) {
    resolved.set(editroomManifest.key, resolveAgent(editroomManifest, packs))
  }
  const offered = (): ResolvedAgent[] => {
    const keys = enabled?.()
    return (keys ? keys.flatMap(key => { const agent = resolved.get(key); return agent ? [agent] : [] }) : [...resolved.values()]).filter(agent => agent.manifest.key !== editroomManifest.key)
  }
  const handlers = new Map<string, ResolvedAgent>()
  for (const agent of [...resolved.values(), ...retired]) {
    for (const { tool } of agent.tools) for (const name of [tool.name, ...tool.formerNames ?? []]) {
      const id = JSON.stringify([agent.manifest.key, name, tool.version ?? 1])
      if (!handlers.has(id)) handlers.set(id, agent)
    }
  }
  return { list: offered, get: key => key === editroomManifest.key ? resolved.get(key) : offered().find(agent => agent.manifest.key === key),
    settlement: (key, name, version) => handlers.get(JSON.stringify([key, name, version])) }
}
