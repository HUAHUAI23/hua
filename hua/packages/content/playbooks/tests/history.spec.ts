/** PLY-0 各个历史截面按文档版本、来源位置和采纳序号重建。 */
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import { newDocumentVersionId, type DocumentId, type Documents } from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import type { CheckpointId, Material, MethodId, ScriptId, StageId, StepId } from '@hua/playbooks'
import { expect, it } from 'vitest'
import { locate } from '../src/positions.ts'
import { ScriptState } from '../src/script.ts'
import { definition } from './fixture-method.ts'
import type { FixturePosition, StalenessFixtureSet } from './fixtures/schema.ts'

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/staleness.fixtures.json', import.meta.url), 'utf8')) as StalenessFixtureSet
const scenarios = fixtures.cases.flatMap(({ method, episodes, phases }) => phases.map(phase => ({ method, episodes, ...phase })))
const position = (p: FixturePosition) => ({
  stageId: brandString<StageId>(p.stageId), stepId: brandString<StepId>(p.stepId), episode: p.episode,
})
const checkpointId = brandString<CheckpointId>
const document = brandString<DocumentId>

it.each(scenarios)('$id', ({ method, episodes, documents, checkpoints, expectedTargets, preservedHistoryChecks }) => {
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const methodId = brandString<MethodId>(method.id)
  const rows = documents.filter(row => !row.deleted).map(row => ({
    id: document(row.documentId), currentVersion: row.currentVersion, title: row.documentId,
    scope, kind: 'script' as const, createdAt: 0, updatedAt: 0,
  }))
  const reads: string[] = []
  const docs: Pick<Documents, 'read' | 'list'> = {
    list: () => rows,
    read(documentId, options) {
      const version = options!.version!
      reads.push(`${documentId}:${version}`)
      const cp = checkpoints.find(item => item.documentId === documentId && item.version === version)
      return {
        id: newDocumentVersionId(), documentId, version, content: '', author: 'person', createdAt: 0,
        document: rows.find(row => row.id === documentId)!,
        basisRefs: cp?.inputs.map(ref => ({ documentId: document(ref.documentId), version: ref.version })) ?? [],
      }
    },
  }
  const work = new ScriptState(
    { ...definition(method), id: methodId, scope, stageCount: method.stages.length, updatedAt: 0 },
    { methodId, title: method.name, source: { documentId: document('doc-source'), version: 1 }, episodes },
    docs, brandString<ScriptId>('work'), 1, 0,
  )
  for (const saved of checkpoints) {
    const slot = locate(work.slots, position(saved.position))
    slot.history.push({
      id: checkpointId(saved.id), seq: saved.seq, parentId: saved.parentId ? checkpointId(saved.parentId) : null,
      kind: 'amend', documentId: document(saved.documentId), version: saved.version, position: slot.position,
      inputs: saved.inputs.map((ref): Material => {
        const basis = { documentId: document(ref.documentId), version: ref.version }
        if (!ref.sourcePosition) return { ...basis, position: null }
        const upstream = checkpoints.find(c => c.documentId === ref.documentId && c.seq === ref.sourceSeq)
        return { ...basis, position: position(ref.sourcePosition), checkpointId: checkpointId(upstream?.id ?? 'missing') }
      }),
    })
  }
  for (const target of expectedTargets) {
    reads.length = 0
    const view = work.view(position(target.position))
    expect(new Set(reads).size).toBe(reads.length)
    expect(view.actions.includes('handoff')).toBe(target.handoffAllowed)
    const handoff = () => work.handoff(target.position.episode)
    if (target.handoffAllowed) {
      expect(handoff()).toEqual({ documentId: target.documentId, version: target.adoptedVersion })
      expect(view.changes).toEqual([])
    } else {
      expect(handoff).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
      if (target.blockedReason === 'cycle_detected' || target.blockedReason === 'missing_document') {
        expect(view.actions).toEqual([])
        expect(() => work.prepare(locate(work.slots, view.focus))).toThrow()
      } else {
        for (const path of target.versionPaths) {
          const last = path.at(-1)!
          expect(view.changes).toContainEqual({
            documentId: last.documentId, version: last.expectedVersion, position: last.position, currentVersion: last.currentVersion,
          })
        }
      }
    }
  }
  for (const check of preservedHistoryChecks ?? []) {
    const cp = work.slots.flatMap(slot => slot.history).find(item => item.id === check.checkpointId)!
    expect(Object.fromEntries(cp.inputs.map(input => [input.documentId, input.version]))).toEqual(check.expectedInputVersions)
    expect(reads).toContain(`${check.documentId}:${check.version}`)
  }
})
