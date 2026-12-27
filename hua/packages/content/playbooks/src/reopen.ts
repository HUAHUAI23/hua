/** 沿检查点保存的输入计算影响。步骤顺序只决定恢复后的焦点。 */
import { DocumentError } from '@hua/documents'
import { PlaybookError } from './errors.ts'
import { inspectHistory, sameBasis } from './history.ts'
import { locate, type Slot } from './positions.ts'
import type { ScriptState } from './script.ts'
import { canonicalDigest } from './step-request.ts'
import type { CheckpointId, ReopenManuscript, ReopenPreview, ReopenTarget } from './types.ts'

function dependents(slots: readonly Slot[], target: Slot) {
  const consumers = new Map<CheckpointId, CheckpointId[]>()
  for (const slot of slots) {
    for (const cp of slot.history) {
      for (const input of cp.inputs) {
        if (!input.position) continue
        const next = consumers.get(input.checkpointId) ?? []
        next.push(cp.id)
        consumers.set(input.checkpointId, next)
      }
    }
  }
  const impacted = new Set(target.history.map(cp => cp.id))
  for (const id of impacted) {
    for (const child of consumers.get(id) ?? []) impacted.add(child)
  }
  return slots.filter(slot => {
    const latest = slot.history.at(-1)
    return slot !== target && latest && impacted.has(latest.id)
  })
}

/**
 * @param work - 本次重新读取的授权作品。
 * @param target - 历史检查点和恢复方式。
 * @returns 对外预览和仅供事务追加新版本的原始检查点。
 */
export function planReopen(work: ScriptState, target: ReopenTarget) {
  work.check(target.expectedRevision)
  const slot = locate(work.slots, target.position)
  const source = slot.history.find(cp => cp.id === target.checkpointId)
  if (!source) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  const docs = new Map(work.docs.list(work.method.scope).map(doc => [doc.id, doc]))
  function manuscript(item: Slot): ReopenManuscript {
    const cp = item.history.at(-1)
    const doc = cp && docs.get(cp.documentId)
    if (!doc) throw new PlaybookError('HUA_PLY_STALE_INPUT')
    return { position: item.position, stepTitle: item.definition.title, title: doc.title, documentId: doc.id, version: doc.currentVersion }
  }
  const current = manuscript(slot)
  let original
  try {
    original = work.docs.read(source.documentId, { version: source.version })
  } catch (cause) {
    if (!(cause instanceof DocumentError)) throw cause
    throw new PlaybookError(cause.code === 'HUA_DOC_STORAGE_FAILED' ? 'HUA_PLY_STORAGE_FAILED' : 'HUA_PLY_STALE_INPUT', {}, { cause })
  }
  if (!sameBasis(original.basisRefs, source.inputs)) throw new PlaybookError('HUA_PLY_STALE_INPUT')
  const affected = dependents(work.slots, slot).map(manuscript)
  const { valid, trace } = inspectHistory(work.slots, work.docs, work.method.scope, work.input.source)
  const staleInputs = trace(source).some(change => change.documentId !== source.documentId)
  const next = work.slots.slice(work.slots.indexOf(slot) + 1).find(item =>
    !valid.has(item) || affected.some(doc => doc.position === item.position))
  const resume = target.mode === 'redo' || staleInputs || !next ? slot.position : next.position
  const versions = [work.input.source, ...work.slots.flatMap(item => item.history.slice(-1))].map(ref => {
    const doc = docs.get(ref.documentId)
    return [ref.documentId, doc?.currentVersion, doc?.title]
  })
  const fingerprint = canonicalDigest({ target, source, versions, affected, resume, staleInputs, content: original.content })
  const preview: ReopenPreview = { fingerprint, target: current, sourceVersion: source.version, affected, resume, staleInputs }
  return { preview, source, slot }
}
