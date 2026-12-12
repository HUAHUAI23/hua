import { knowledgeRelationEndpoints, type KnowledgeCondition, type KnowledgeEntityKind, type KnowledgeRelationType } from '@mina/contracts/modules/knowledge'
import { canonicalJson, contentFingerprint } from './content-fingerprint'

export interface GraphEntity { id: string; kind: KnowledgeEntityKind; versionId: string; archived?: boolean }
export interface GraphRelation {
  id: string; type: KnowledgeRelationType; fromEntityId: string; toEntityId: string
  fromVersionId: string; toVersionId: string; condition: KnowledgeCondition | null
  origin: 'documented' | 'inferred' | 'curator_assertion'; rationale: string; evidenceSpanIds: string[]
}
export interface GraphIssue { code: 'endpoint_missing' | 'endpoint_stale' | 'endpoint_kind' | 'self_loop' | 'duplicate' | 'cycle' | 'evidence_missing'; relationId: string; path?: string[] }

// Conjunction/disjunction and membership order do not change condition identity.
export function normalizeCondition(condition: KnowledgeCondition | null): KnowledgeCondition | null {
  if (condition === null) return null
  if ('not' in condition) return { not: normalizeCondition(condition.not)! }
  if ('field' in condition) return Array.isArray(condition.value)
    ? { ...condition, value: [...new Set(condition.value as (string | number | boolean)[])].sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))) as typeof condition.value }
    : condition
  const key = 'all' in condition ? 'all' : 'any'
  const children = ('all' in condition ? condition.all : condition.any).map(child => normalizeCondition(child)!)
  const unique = [...new Map(children.map(child => [canonicalJson(child), child])).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, child]) => child)
  return key === 'all' ? { all: unique } : { any: unique }
}
export function relationIdentity(relation: Pick<GraphRelation, 'type' | 'fromEntityId' | 'toEntityId' | 'condition'>): string {
  const endpoints = [relation.fromEntityId, relation.toEntityId]
  if (relation.type === 'conflicts_with') endpoints.sort()
  return contentFingerprint({ type: relation.type, endpoints, condition: normalizeCondition(relation.condition) })
}

/** Checks the complete working/manifest graph, never a UI-truncated neighborhood. */
export function validateGraph(entities: readonly GraphEntity[], relations: readonly GraphRelation[]): GraphIssue[] {
  const nodes = new Map(entities.map(entity => [entity.id, entity]))
  const issues: GraphIssue[] = []
  const identities = new Set<string>()
  for (const relation of relations) {
    const from = nodes.get(relation.fromEntityId), to = nodes.get(relation.toEntityId)
    const issue = (code: GraphIssue['code']) => issues.push({ code, relationId: relation.id })
    if (!from || !to || (relation.type !== 'supersedes' && (from.archived || to.archived))) { issue('endpoint_missing'); continue }
    if (from.id === to.id) issue('self_loop')
    if (relation.type !== 'supersedes' && (from.versionId !== relation.fromVersionId || to.versionId !== relation.toVersionId)) issue('endpoint_stale')
    const allowed = knowledgeRelationEndpoints[relation.type]
    if (!allowed.from.includes(from.kind) || !allowed.to.includes(to.kind) || (relation.type === 'supersedes' && from.kind !== to.kind)) issue('endpoint_kind')
    if ((relation.type === 'requires' || relation.type === 'conflicts_with') && relation.evidenceSpanIds.length === 0 && !(relation.origin === 'curator_assertion' && relation.rationale.trim())) issue('evidence_missing')
    const identity = relationIdentity(relation)
    if (identities.has(identity)) issue('duplicate')
    identities.add(identity)
  }
  for (const type of ['requires', 'is_a'] as const) {
    const outgoing = new Map<string, GraphRelation[]>()
    for (const edge of relations.filter(edge => edge.type === type)) outgoing.set(edge.fromEntityId, [...(outgoing.get(edge.fromEntityId) ?? []), edge])
    const done = new Set<string>()
    // Iterative traversal handles large graphs without overflowing the JS stack.
    for (const root of nodes.keys()) {
      if (done.has(root)) continue
      const stack: { id: string; edges: GraphRelation[]; next: number }[] = [{ id: root, edges: outgoing.get(root) ?? [], next: 0 }]
      const active = new Map([[root, 0]])
      while (stack.length) {
        const current = stack[stack.length - 1]!
        const edge = current.edges[current.next++]
        if (!edge) { done.add(current.id); active.delete(current.id); stack.pop(); continue }
        const index = active.get(edge.toEntityId)
        if (index !== undefined) { issues.push({ code: 'cycle', relationId: edge.id, path: [...stack.slice(index).map(frame => frame.id), edge.toEntityId] }); continue }
        if (done.has(edge.toEntityId)) continue
        active.set(edge.toEntityId, stack.length)
        stack.push({ id: edge.toEntityId, edges: outgoing.get(edge.toEntityId) ?? [], next: 0 })
      }
    }
  }
  return issues
}
