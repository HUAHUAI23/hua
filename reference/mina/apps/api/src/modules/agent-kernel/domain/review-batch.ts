import type { AgentArtifactRef, AgentControlVersion, AgentGatePayload } from '@mina/contracts/modules/agent-kernel'
import type { JobRecord, SessionRecord } from '../agent-kernel.repository'
import type { AgentTool, CapabilityPack, PackFacts, ReviewPart } from '../public/capability'
import { digest } from '../public/execution-identity'
import { sameControl } from './authority'

/** One deferred delivery per workspace. No prompts, images or credentials are stored here. */
export interface ReviewBatch {
  key: string
  tool: string
  workspace: string
  scope: AgentControlVersion
  through: number
  continuation?: string
  subject: AgentArtifactRef
  changes?: AgentGatePayload['changes']
}

export function reviewDiff(before: ReviewPart[], current: ReviewPart[]) {
  const old = new Map(before.map(item => [item.ref, item]))
  const items: NonNullable<AgentGatePayload['changes']>['items'] = []
  const refs = new Set<string>()
  let unchanged = 0
  for (const item of current) {
    const previous = old.get(item.ref)
    old.delete(item.ref)
    if (previous?.hash === item.hash) { unchanged++; continue }
    const fields = previous?.fields && item.fields
      ? Object.keys(item.fields).filter(key => previous.fields?.[key] !== item.fields?.[key]) : []
    const prior = new Map(previous?.parts?.map(part => [part.ref, part]))
    const changed = previous?.parts && item.parts ? item.parts.filter(part => {
      const saved = prior.get(part.ref)
      prior.delete(part.ref)
      return saved?.hash !== part.hash
    }) : []
    const parts = previous?.parts && item.parts ? [...changed, ...prior.values()].slice(0, 30).map(part => part.label) : []
    items.push({ ref: item.ref, label: item.label, type: previous ? 'modified' : 'added',
      ...(previous && previous.label !== item.label ? { previous: previous.label } : {}),
      ...(fields.length ? { fields: fields.slice(0, 16) } : {}), ...(parts.length ? { parts } : {}),
      ...(previous?.hasMedia && item.hasMedia && previous.mediaHash && previous.mediaHash === item.mediaHash ? { retainsMedia: true } : {}) })
    const onlyParts = changed.length && !fields.length && previous?.label === item.label
    for (const id of onlyParts ? changed.map(part => part.ref) : item.refs) refs.add(id)
  }
  for (const item of old.values()) items.push({ ref: item.ref, label: item.label, type: 'removed' })
  return { changes: { unchanged, total: items.length, items: items.slice(0, 120) }, refs: [...refs] }
}

export function reviewBatchFor(session: SessionRecord, pack: string, key: string, subject: AgentArtifactRef) {
  const stored = session.workspaces[pack]
  const batch = stored?.reviewBatch
  return stored && batch?.key === key && batch.workspace === digest(stored.ref) && batch.subject.hash === subject.hash
    && batch.subject.version === subject.version && batch.subject.id === subject.id ? batch : undefined
}

export function callReads(tool: AgentTool, args?: Record<string, unknown>) {
  return [...tool.requires, ...(args && tool.readsFor ? tool.readsFor(args) : tool.reads ?? [])]
}

/** When both sides declare exact refs, compare their owners. A missing ref or a
 * missing scope is deliberately conservative. Scope is derived from immutable job arguments. */
export function intersects(kind: string, facts: PackFacts | undefined, left: AgentTool, args: Record<string, unknown> | undefined,
  right: AgentTool, saved: Record<string, unknown>): boolean {
  const a = args && left.selectedRefs?.(args, kind), b = right.selectedRefs?.(saved, kind)
  if (!a?.length || !b?.length) return true
  const parts = facts?.reviewParts?.[kind]
  if (!parts) return true
  const owners = new Map(parts.flatMap(part => [part.ref, ...part.refs].map(ref => [ref, part.ref] as const)))
  const selected = new Set(a.map(ref => owners.get(ref)))
  return selected.has(undefined) || b.some(ref => !owners.has(ref) || selected.has(owners.get(ref)))
}

/** Only a write or an observation of this artifact can hold up its delivery. */
export function relevantJob(pack: CapabilityPack, kind: string, job: JobRecord, scope: AgentControlVersion): boolean {
  if (pack.key !== job.pack) return false
  const tool = pack.tools.find(item => item.name === job.tool)
  // A writer changes the shared draft even if it began under a different input.
  // A previous input's read cannot contribute a conclusion to this delivery.
  if (!tool) return true
  if (tool.produces.includes(kind)) return true
  return tool.sideEffect === 'read' && (!job.scope || sameControl(scope, job.scope)) && callReads(tool, job.args).includes(kind)
}
