import { KnowledgeCandidatePayloadSchema, KnowledgeEntityContentSchema, KnowledgeExtractionResponseSchema, knowledgeRelationEndpoints, type KnowledgeCandidatePayload, type KnowledgeCandidateIssue, type KnowledgeEntityKind } from '@mina/contracts/modules/knowledge'
import { contentFingerprint } from './content-fingerprint'
import { normalizeCondition } from './graph-rules'
import { ZodError } from 'zod'
import { escapedJsonDiagnostic, invalidDatabaseJsonPath } from './database-json'

export interface CheckedKnowledgeCandidate {
  temporaryKey: string
  kind: 'entity' | 'relation'
  raw: unknown
  proposal: KnowledgeCandidatePayload | null
  issues: KnowledgeCandidateIssue[]
  sourceSpanIds: string[]
  duplicateCandidateKeys: string[]
}
export interface ExtractionEvidenceScope { spans: readonly { id: string; quote: string }[]; ownedSpanIds: readonly string[] }
const issue = (code: KnowledgeCandidateIssue['code'], path = ''): KnowledgeCandidateIssue => ({ code, path: path.slice(0, 500) })
const rawKey = (value: unknown): string | undefined => value !== null && typeof value === 'object' && 'key' in value && typeof value.key === 'string' ? value.key : undefined
const wellFormed = (value: string) => { for (const point of value) { const code = point.charCodeAt(0); if (point.length === 1 && code >= 0xd800 && code <= 0xdfff) return false }; return true }

/** Evidence must be a literal substring of the exact supplied source span.
 * Context neighbors inform extraction but cannot own a second copy of a rule. */
export function checkCandidateEvidence(proposal: KnowledgeCandidatePayload, scope: ExtractionEvidenceScope, author: 'model' | 'curator' = 'model') {
  const issues: KnowledgeCandidateIssue[] = [], spans = new Map(scope.spans.map(span => [span.id, span.quote])), owned = new Set(scope.ownedSpanIds), verified = [] as KnowledgeCandidatePayload['evidence']
  for (const [index, evidence] of proposal.evidence.entries()) {
    const source = spans.get(evidence.spanId)
    if (source === undefined) issues.push(issue('UNKNOWN_SPAN', `evidence.${index}.spanId`))
    else if (!wellFormed(evidence.quote) || !source.includes(evidence.quote)) issues.push(issue('INVALID_QUOTE', `evidence.${index}.quote`))
    else verified.push(evidence)
  }
  if (!verified.length) issues.push(issue('MISSING_EVIDENCE', 'evidence'))
  else if (!verified.some(evidence => owned.has(evidence.spanId))) issues.push(issue('CONTEXT_ONLY', 'evidence'))
  if (proposal.kind === 'entity') {
    if (author === 'model' && proposal.content.validation.level !== 'unverified') issues.push(issue('UNVERIFIED_CLAIM', 'content.validation'))
    if (proposal.entityKind !== 'concept' && !proposal.content.projections.length) issues.push(issue('MISSING_PROJECTION', 'content.projections'))
    const sources = [...new Map(verified.map(evidence => [`${evidence.spanId}:${evidence.role}`, { spanId: evidence.spanId, role: evidence.role }])).values()]
    // Ignore invented content.sources: only checked quotations become evidence.
    proposal = { ...proposal, content: KnowledgeEntityContentSchema.parse({ ...proposal.content, sources }) }
  } else if (author === 'model' && proposal.origin === 'curator_assertion') issues.push(issue('INVALID_ORIGIN', 'origin'))
  return { proposal, issues, sourceSpanIds: [...new Set(verified.map(evidence => evidence.spanId))] }
}

/** IDs are scoped by extraction window and array position, never by a title.
 * Ambiguous or missing temporary IDs are retained as blocked candidates. */
export function checkExtractionResponse(value: unknown, namespace: string, scope: ExtractionEvidenceScope, catalog: readonly { key: string; temporaryKey: string; entityKind: KnowledgeEntityKind }[] = [], reserveCatalogKeys = false) {
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(namespace)) throw new Error('Invalid extraction window namespace.')
  const envelope = KnowledgeExtractionResponseSchema.parse(value), output: CheckedKnowledgeCandidate[] = []
  const reportIssue = invalidDatabaseJsonPath({ missingSections: envelope.missingSections, observations: envelope.observations })
  if (reportIssue !== null) throw new ZodError([{ code: 'custom', path: reportIssue.split('.'), message: 'The extraction report contains unsupported text or JSON values.' }])
  const localKeys = new Map<string, number>()
  for (const raw of [...envelope.entities, ...envelope.relations]) { const key = rawKey(raw); if (key) localKeys.set(key, (localKeys.get(key) ?? 0) + 1) }
  const entityKeys = new Map<string, CheckedKnowledgeCandidate>()
  for (const [kind, candidates] of [['entity', envelope.entities], ['relation', envelope.relations]] as const) {
    for (const [index, raw] of candidates.entries()) {
      const temporaryKey = `${namespace}:${kind}:${index}`
      const parsed = KnowledgeCandidatePayloadSchema.safeParse(raw)
      const candidate: CheckedKnowledgeCandidate = { temporaryKey, kind, raw, proposal: null, issues: [], sourceSpanIds: [], duplicateCandidateKeys: [] }
      if (!parsed.success || parsed.data.kind !== kind) {
        candidate.issues.push(...(parsed.success ? [issue('INVALID_SHAPE', 'kind')] : parsed.error.issues.slice(0, 50).map(error => issue('INVALID_SHAPE', error.path.map(String).join('.')))))
      } else {
        const checked = checkCandidateEvidence({ ...parsed.data, key: temporaryKey }, scope)
        candidate.proposal = checked.proposal; candidate.issues = checked.issues; candidate.sourceSpanIds = checked.sourceSpanIds
        if ((localKeys.get(parsed.data.key) ?? 0) > 1 || reserveCatalogKeys && parsed.data.key.startsWith('catalog:')) candidate.issues.push(issue('DUPLICATE_TEMPORARY_KEY', 'key'))
        if (kind === 'entity' && localKeys.get(parsed.data.key) === 1 && !(reserveCatalogKeys && parsed.data.key.startsWith('catalog:'))) entityKeys.set(parsed.data.key, candidate)
      }
      output.push(candidate)
    }
  }
  const catalogKeys = new Set<string>()
  const endpoint = (key: string) => {
    const fixed = catalog.find(item => item.key === key)
    if (fixed) return fixed
    const local = entityKeys.get(key)
    return local?.proposal?.kind === 'entity' ? { temporaryKey: local.temporaryKey, entityKind: local.proposal.entityKind } : undefined
  }
  for (const candidate of output) {
    const proposal = candidate.proposal
    if (!proposal || proposal.kind !== 'relation') continue
    const from = endpoint(proposal.fromKey), to = endpoint(proposal.toKey)
    if (!from || !to) { candidate.issues.push(issue('MISSING_ENDPOINT', !from ? 'fromKey' : 'toKey')); continue }
    for (const key of [proposal.fromKey, proposal.toKey]) if (catalog.some(item => item.key === key)) catalogKeys.add(key)
    if (from.temporaryKey === to.temporaryKey) candidate.issues.push(issue('SELF_RELATION', 'toKey'))
    const allowed = knowledgeRelationEndpoints[proposal.relationType]
    if (!allowed.from.includes(from.entityKind) || !allowed.to.includes(to.entityKind)) candidate.issues.push(issue('INVALID_ENDPOINT_KIND', 'relationType'))
    candidate.proposal = { ...proposal, fromKey: from.temporaryKey, toKey: to.temporaryKey }
  }
  const fingerprints = new Map<string, CheckedKnowledgeCandidate[]>()
  for (const candidate of output) {
    const rawIssue = invalidDatabaseJsonPath(candidate.raw)
    if (rawIssue !== null) { candidate.raw = escapedJsonDiagnostic(candidate.raw); candidate.proposal = null; candidate.issues.push(issue('INVALID_SHAPE', rawIssue)) }
    if (!candidate.proposal || candidate.issues.length) continue
    const proposal = candidate.proposal
    const hash = candidateSemanticFingerprint(proposal)
    const matches = fingerprints.get(hash) ?? []; matches.push(candidate); fingerprints.set(hash, matches)
  }
  for (const matches of fingerprints.values()) for (const candidate of matches) candidate.duplicateCandidateKeys = matches.filter(other => other !== candidate).map(other => other.temporaryKey)
  return { candidates: output, catalogKeys: [...catalogKeys], missingSections: envelope.missingSections, observations: envelope.observations }
}

/** Similarity only suggests a curator decision; it never discards evidence. */
export function candidateSemanticFingerprint(proposal: KnowledgeCandidatePayload) {
  if (proposal.kind === 'relation') {
    const endpoints = proposal.relationType === 'conflicts_with' ? [proposal.fromKey, proposal.toKey].sort() : [proposal.fromKey, proposal.toKey]
    return contentFingerprint({ type: proposal.relationType, endpoints, condition: normalizeCondition(proposal.condition) })
  }
  const content = proposal.content
  return contentFingerprint({ kind: proposal.entityKind, title: content.title, aliases: [...content.aliases].sort(), summary: content.summary, content: content.content,
    applicability: { ...content.applicability, stages: [...content.applicability.stages].sort(), modelIds: [...content.applicability.modelIds].sort(), when: normalizeCondition(content.applicability.when), unless: normalizeCondition(content.applicability.unless) }, strength: content.strength,
    projections: content.projections.map(projection => ({ ...projection, when: normalizeCondition(projection.when) })).sort((a, b) => `${a.stage}:${a.slot}`.localeCompare(`${b.stage}:${b.slot}`)),
  })
}
