import type { AgentArtifactRef } from '@mina/contracts/modules/agent-kernel'
import type { GateRecord } from '../agent-kernel.repository'
import type { AgentTool, CapabilityPack, PackFacts, SessionRef } from '../public/capability'
import { reviewsCheckpoint } from './policy'

export const reviewKey = (tool: AgentTool) => tool.reviewKey ?? tool.checkpoint
export const gateKey = (gate: GateRecord) => gate.payload.reviewKey ?? gate.payload.artifact?.kind

/** An old decision for a different version, or one inferred from text, cannot satisfy a dependency. */
export const sameReview = (gate: GateRecord, input: AgentArtifactRef & { legacyHash?: string }) => {
  const seen = gate.status === 'approved' && gate.resolution?.applied || gate.payload.artifact
  return seen && !gate.resolution?.byMessage && seen.kind === input.kind && seen.pack === input.pack
    && seen.id === input.id && seen.version === input.version
    && (seen.hash === input.hash || Boolean(input.legacyHash && seen.hash === input.legacyHash))
    && (input.version !== undefined || Boolean(input.hash))
}

export const reviewInputs = (autonomy: SessionRef['autonomy'], tool: AgentTool, pack: CapabilityPack, facts?: PackFacts) => {
  if (!autonomy || autonomy === 'auto' || !facts?.reviewSubjects) return []
  return (tool.reviewInputs ?? []).flatMap(key => {
    if (facts.reviewedInputs?.includes(key)) return []
    const subject = facts.reviewSubjects?.[key]
    const producer = pack.tools.find(candidate => reviewKey(candidate) === key
      && reviewsCheckpoint(autonomy, candidate.checkpoint, candidate.keyCheckpoint))
    return subject && producer ? [{ key, subject, producer }] : []
  })
}

export const pendingReview = (inputs: ReturnType<typeof reviewInputs>, gates: GateRecord[]) => {
  for (const input of inputs) {
    const previous = gates.find(gate => gateKey(gate) === input.key)
    if (previous?.status === 'approved' && sameReview(previous, input.subject)) continue
    return { ...input, previous }
  }
  return undefined
}
