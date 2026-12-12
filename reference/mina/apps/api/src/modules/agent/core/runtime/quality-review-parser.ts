import { QualityReviewResponseSchema, type ChatQualityReviewPart } from '@mina/contracts/modules/chat'
import { unwrapJsonFence } from '../../../../lib/ai/json-output'
import type { QualityReviewSnapshot } from './quality-review'

type Finding = Omit<ChatQualityReviewPart['findings'][number], 'id'>
type ReviewDiagnostics = NonNullable<ChatQualityReviewPart['diagnostics']>
type Issue = Omit<ReviewDiagnostics['issues'][number], 'attempt'>
type Normalization = Omit<NonNullable<ReviewDiagnostics['normalizations']>[number], 'attempt'>
export interface InspectedQualityReview {
  summary: string
  findings: Finding[]
  findingCount?: number
  issues: Issue[]
  normalizedFields: string[]
  normalizations: Normalization[]
}

/** Find a complete object without treating brackets inside JSON strings as structure. */
function reportObjectBoundary(text: string): number | undefined {
  if (!text.startsWith('{')) return undefined
  const stack: string[] = []
  let inString = false, escaped = false
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === '{' || character === '[') stack.push(character)
    else if (character === '}' || character === ']') {
      if (stack.pop() !== (character === '}' ? '{' : '[')) return undefined
      if (!stack.length) return index + 1
    }
  }
  return undefined
}

function readReportJson(raw: string): { value: unknown; normalization?: Normalization } | { issue: Issue } {
  const text = unwrapJsonFence(raw).trim()
  try { return { value: JSON.parse(text) } }
  catch { /* Only recover an already complete, valid object with surplus closing tokens. */ }
  const boundary = reportObjectBoundary(text)
  if (boundary !== undefined) {
    let value: unknown
    try { value = JSON.parse(text.slice(0, boundary)) }
    catch { return { issue: { code: 'invalid_json', path: '$', detail: 'Invalid JSON syntax inside the report object. Return valid JSON without changing the report content.' } } }
    const suffix = text.slice(boundary), closers = suffix.replace(/\s/g, '')
    if (/^[\]}]{1,8}$/.test(closers)) {
      return { value, normalization: { code: 'trailing_closers_removed', removedCharacters: closers.length } }
    }
    return { issue: { code: 'invalid_json', path: '$', position: boundary,
      detail: 'Unexpected content after the complete JSON object. Remove trailing content and return exactly one report object.' } }
  }
  // Never include JSON.parse's engine-specific error: it may contain source text.
  return { issue: { code: 'invalid_json', path: '$',
    detail: 'Invalid or incomplete JSON. Return one complete JSON object; check quotes, escapes, commas and matching brackets. Do not invent missing report content.' } }
}

function sourceTexts(text: string): string[] {
  const texts = [text]
  // Snapshots for shots/forms contain JSON strings. A quote may refer to their
  // decoded text, including literal newlines/quotes; never join separate fields.
  try {
    const pending: unknown[] = [JSON.parse(text)]
    while (pending.length) {
      const value = pending.pop()
      if (typeof value === 'string') texts.push(value)
      else if (value && typeof value === 'object') pending.push(...Object.values(value))
    }
  } catch { /* Plain-text source. */ }
  return texts
}

/** Validate each finding independently. Invalid advice never makes it into the result. */
export function inspectQualityReview(raw: string, snapshot: QualityReviewSnapshot): InspectedQualityReview {
  const result: InspectedQualityReview = { summary: '', findings: [], issues: [], normalizedFields: [], normalizations: [] }
  const issue = (code: Issue['code'], path: string, detail?: string) => {
    if (result.issues.length < 16) result.issues.push({ code, path: path.slice(0, 200), ...(detail ? { detail: detail.slice(0, 300) } : {}) })
  }
  const json = readReportJson(raw)
  if ('issue' in json) { result.issues.push(json.issue); return result }
  if (json.normalization) result.normalizations.push(json.normalization)
  const value = json.value
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    issue('invalid_shape', '$', 'The report must be a JSON object with summary and findings.'); return result
  }
  const report = value as Record<string, unknown>
  const summary = QualityReviewResponseSchema.shape.summary.safeParse(report.summary)
  if (summary.success) result.summary = summary.data
  else issue('invalid_shape', 'summary', 'Provide a nonempty summary of at most 800 characters.')
  if (!Array.isArray(report.findings)) { issue('invalid_shape', 'findings', 'Provide a findings array with at most 8 findings.'); return result }
  result.findingCount = report.findings.length
  if (report.findings.length > 8) issue('invalid_shape', 'findings', 'The findings array must contain at most 8 findings.')
  const targetIds = new Set(snapshot.targets.map(target => target.id))
  const sources = new Map([...snapshot.references, ...snapshot.targets].map(source => [source.id, sourceTexts(source.text)]))
  for (const [index, value] of report.findings.slice(0, 8).entries()) {
    let candidate = value
    if (value && typeof value === 'object' && !Array.isArray(value)
      && (value.description === undefined || value.description === null
        || (typeof value.description === 'string' && !value.description.trim()))
      && typeof value.suggestion === 'string' && value.suggestion.trim()) {
      // A display-only field can reuse returned text. Never fabricate targets, evidence or advice.
      candidate = { ...value, description: value.suggestion.trim().slice(0, 500) }
      result.normalizedFields.push(`findings[${index}].description`)
    }
    const parsed = QualityReviewResponseSchema.shape.findings.element.safeParse(candidate)
    if (!parsed.success) {
      for (const error of parsed.error.issues) issue('invalid_shape', `findings[${index}].${error.path.join('.')}`, error.message)
      continue
    }
    const finding = parsed.data
    let grounded = true
    finding.targetIds.forEach((id, targetIndex) => {
      if (!targetIds.has(id)) { grounded = false; issue('unknown_target', `findings[${index}].targetIds[${targetIndex}]`, 'Use an existing id from snapshot.targets; reference ids cannot be review targets.') }
    })
    finding.evidence.forEach((evidence, evidenceIndex) => {
      const source = sources.get(evidence.sourceId)
      if (source === undefined) {
        grounded = false; issue('unknown_source', `findings[${index}].evidence[${evidenceIndex}].sourceId`, 'Use an existing id from snapshot.references or snapshot.targets.')
      } else if (!source.some(text => text.includes(evidence.quote))) {
        grounded = false; issue('unsupported_quote', `findings[${index}].evidence[${evidenceIndex}].quote`, 'Quote an exact contiguous excerpt from this source, or one decoded JSON string field. Preserve punctuation and whitespace; do not paraphrase or join fields.')
      }
    })
    if (grounded) result.findings.push(finding)
  }
  return result
}

/** Strict entry point, also used by offline replay. Accept only completely verified reports. */
export function parseQualityReview(raw: string, snapshot: QualityReviewSnapshot) {
  const result = inspectQualityReview(raw, snapshot)
  if (result.issues.length) throw new Error(`Invalid quality review: ${JSON.stringify(result.issues)}`)
  return { summary: result.summary, findings: result.findings }
}

export function qualityFindingAnchorKey(finding: Finding) {
  return JSON.stringify({ targetIds: [...finding.targetIds].sort(),
    evidence: finding.evidence.map(item => JSON.stringify(item)).sort() })
}

export function qualityFindingKey(finding: Finding) {
  // Two different concerns may legitimately cite the same passage and target.
  return JSON.stringify([qualityFindingAnchorKey(finding), finding.title, finding.description, finding.suggestion])
}
