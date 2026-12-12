import type { KnowledgeCandidatePayload, KnowledgeEntityContent } from '@mina/contracts/modules/knowledge'
import { candidateSemanticFingerprint } from './extraction-candidates'
import { contentFingerprint } from './content-fingerprint'

export function changedKnowledgeFields(before: KnowledgeEntityContent, after: KnowledgeEntityContent) {
  return (Object.keys(before) as (keyof KnowledgeEntityContent)[]).filter(key => contentFingerprint(before[key]) !== contentFingerprint(after[key]))
}
const normalized = (value: string) => value.toLowerCase().trim()
export function candidateMatchTerms(content: KnowledgeEntityContent) {
  const names = [content.title, ...content.aliases].map(normalized)
  const words = names.flatMap(name => name.match(/[\p{L}\p{N}]{2,}/gu) ?? [])
  return [...new Set([...names, ...words])].filter(Boolean).slice(0, 100)
}
export function compareKnowledgeCandidate(proposal: Extract<KnowledgeCandidatePayload, { kind: 'entity' }>, content: KnowledgeEntityContent) {
  const exact = candidateSemanticFingerprint(proposal) === candidateSemanticFingerprint({ ...proposal, content })
  const names = [content.title, ...content.aliases].map(normalized), candidateNames = [proposal.content.title, ...proposal.content.aliases].map(normalized)
  const text = [...names, normalized(content.summary)].join(' '), matchedTerms = candidateMatchTerms(proposal.content).filter(term => text.includes(term))
  return { match: exact ? 'exact_content' as const : names.some(name => candidateNames.includes(name)) ? 'title_or_alias' as const : 'related_words' as const, matchedTerms, changedFields: changedKnowledgeFields(content, proposal.content) }
}
