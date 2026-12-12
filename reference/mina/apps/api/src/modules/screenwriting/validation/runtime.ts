import { type ScriptCheckResult,type ScriptValidationSnapshot,type ScriptViolation } from '@mina/contracts/modules/screenwriting'
import type { ResolvedScriptPlaybook } from '../capability/playbook-resolution'
import type { ScriptStepRunnerInput } from '../engine/step-runner'
import { checkHash, type ValidationContext } from './core'

export const scriptValidationSnapshot = (playbook: ResolvedScriptPlaybook): ScriptValidationSnapshot => ({
  schemaVersion: 3, locale: playbook.locale, methodFingerprint: playbook.fingerprint,
})

export const scriptValidationContext = (input: ScriptStepRunnerInput): ValidationContext => {
  const requiredIds = new Set([...input.targets.map((target) => target.documentId), ...(input.readSections ?? []).map((section) => section.documentId),
    ...(input.inputRefs ?? []).filter((ref) => ref.kind === 'document').map((ref) => ref.id)])
  const documents = new Map<string, ValidationContext['documents'][number]>()
  for (const item of input.relatedDocuments ?? []) {
    const id = item.id ?? `${item.docType}:${item.episodeNumber ?? 0}`
    const inCursor = item.episodeNumber === undefined || (item.episodeNumber >= Math.max(1, (input.stageRun.cursorFrom ?? 1) - 4) && item.episodeNumber <= (input.stageRun.cursorTo ?? 1))
    if (inCursor || requiredIds.has(id)) documents.set(id, { ...item, id, revision: input.documentVersions?.[id] ?? 1 })
  }
  for (const target of input.targets) documents.set(target.documentId, { id: target.documentId, content: target.content, docType: target.docType,
    contentFormat: target.contentFormat, bodySectionId: target.sectionId,
    revision: input.documentVersions?.[target.documentId] ?? 1, ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}) })
  return { accountId: input.accountId, locale: input.script.locale, when: 'after_write', step: input.stageRun.step,
    documents: [...documents.values()], facts: { ...(input.stageRun.cursorFrom ? { 'cursor.from': input.stageRun.cursorFrom, 'episode.number': input.stageRun.cursorFrom } : {}),
      ...(input.stageRun.cursorTo ? { 'cursor.to': input.stageRun.cursorTo } : {}), ...(input.script.totalEpisodes ? { totalEpisodes: input.script.totalEpisodes } : {}) } }
}

/** What a validation run keeps of its documents: identity, revision and the hash it checked. */
export const scriptValidationSnapshotDocuments = (documents: ValidationContext['documents']) =>
  documents.map(({ content, ...document }) => ({ ...document, contentHash: checkHash(content) }))

/** Whether a document body still matches what a validation run checked. */
export const scriptValidationSnapshotMatches = (snapshot: { content?: string | undefined; contentHash?: string | undefined }, content: string) =>
  snapshot.contentHash ? checkHash(content) === snapshot.contentHash : snapshot.content === content

// Compatibility presentation only. Workflow never derives policy from these severities.
export const scriptChecksAsViolations = (results: ScriptCheckResult[], snapshot: ScriptValidationSnapshot): ScriptViolation[] => results
  .filter((item) => item.status === 'fail' || item.status === 'error').map((item) => {
    const name = snapshot.locale === 'zh-Hans' ? '稿件内容或归属不完整' : 'Incomplete document content or ownership'
    return { code: item.contractKey ?? item.messageKey, severity: item.effect === 'required' ? 'block' : 'warn',
      where: `/${item.location.sectionId ?? item.location.documentId ?? 'delivery'}`,
      message: `${name}: ${JSON.stringify({ status: item.status, actual: item.actual, expected: item.expected, ...item.params })}`.slice(0, 5000),
      fixes: [{ label: snapshot.locale === 'zh-Hans' ? '检查定位内容' : 'Inspect this section', patch: JSON.stringify(item.location) },
        { label: snapshot.locale === 'zh-Hans' ? '补充或保存本步稿件' : 'Complete and save the current document', patch: JSON.stringify(item.expected ?? item.params).slice(0, 10000) || '{}' }] }
  })
