/** 每次读取独立核对采纳时的 DOC 版本和检查点，顺序门槛不参与追溯。 */
import { DocumentError, type BasisRef, type Documents, type DocumentScope } from '@hua/documents'
import { PlaybookError } from './errors.ts'
import { canonicalDigest } from './step-request.ts'
import type { Slot } from './positions.ts'
import type { BasisChange, Checkpoint, Material, Position } from './types.ts'

function key(ref: BasisRef): string {
  return `${ref.documentId}:${ref.version}`
}

/**
 * @param inputs - 实际读取的文档版本。
 * @param expected - 估价或采纳时锁定的版本。
 * @returns 两组文档版本是否一致。
 */
export function sameBasis(inputs: readonly BasisRef[], expected: readonly BasisRef[]): boolean {
  const keys = new Set(inputs.map(key))
  return inputs.length === expected.length && expected.every(ref => keys.delete(key(ref)))
}

function matches(a: Position, b: Position): boolean {
  return a.stageId === b.stageId && a.stepId === b.stepId && a.episode === b.episode
}

/** 同一数据库版本中按 DOC 文档与版本复用的直接依据，不保留正文或失败结果。 */
export type BasisCache = Map<string, readonly BasisRef[]>

type Reference = Material | Checkpoint

/**
 * @param slots - 作品内的位置及完整采纳历史。
 * @param docs - 与工作台共用的 DOC 服务。
 * @param scope - 已获授权的作品作用域。
 * @param source - 原文起点，后续写作可使用其新版本。
 * @param supplements - 作品资料，移除后旧稿仍保留读取版本。
 * @param cache - 只读视图在数据库未变时复用的依据。
 * @returns 有效位置、受影响的实际版本及缺失或循环导致的阻塞。
 */
export function inspectHistory(
  slots: readonly Slot[], docs: Pick<Documents, 'list' | 'read'>, scope: DocumentScope, source: BasisRef, cache?: BasisCache,
  supplements: ReadonlySet<BasisRef['documentId']> = new Set(),
) {
  const documents = docs.list(scope)
  const titles = new Map(documents.map(d => [d.id, d.title]))
  const versions = new Map(documents.map(d => [d.id, d.currentVersion]))
  const index = new Map(slots.flatMap(slot => slot.history.map(cp => [cp.id, { slot, cp }] as const)))
  const metadata = new Map<string, readonly BasisRef[] | null>()
  const visiting = new Set<string>()
  const memo = new Map<Checkpoint, BasisChange[]>()
  const blocked = new Set<Slot>()
  const valid = new Set<Slot>()
  const completed = new Set<Slot>()
  const rolledBack = new Set<Checkpoint>()
  const changes = new Map<Slot, BasisChange[]>()

  function read(ref: BasisRef) {
    const id = key(ref)
    if (!metadata.has(id)) {
      let refs: readonly BasisRef[] | null = null
      if (versions.has(ref.documentId)) {
        const cached = cache?.get(id)
        if (cached) return cached
        try {
          refs = docs.read(ref.documentId, { version: ref.version, range: { from: 0, to: 0 } }).basisRefs
          cache?.set(id, refs)
        } catch (cause) {
          if (!(cause instanceof DocumentError)) throw cause
          if (cause.code !== 'HUA_DOC_NOT_FOUND' && cause.code !== 'HUA_DOC_VERSION_NOT_FOUND') {
            throw new PlaybookError('HUA_PLY_STORAGE_FAILED', { causeCode: cause.code }, { cause })
          }
        }
      }
      metadata.set(id, refs)
    }
    return metadata.get(id)
  }

  function change({ documentId, version, position }: Reference, currentVersion: number | null): BasisChange {
    return { documentId, version, position, currentVersion }
  }

  function trace(cp: Checkpoint): BasisChange[] {
    const cached = memo.get(cp)
    if (cached) return cached
    const id = key(cp)
    if (visiting.has(id)) return [change(cp, null)]
    visiting.add(id)
    const diffs = new Map<string, BasisChange>()
    if (cp.kind === 'reopen' && cp.mode === 'redo') rolledBack.add(cp)
    const refs = read(cp)
    const current = versions.get(cp.documentId)
    if (!refs || !sameBasis(refs, cp.inputs)) diffs.set(id, change(cp, null))
    else if (current !== cp.version) diffs.set(id, change(cp, current ?? null))

    for (const input of cp.inputs) {
      if ('deletedEpisode' in input) {
        diffs.set(key(input), { ...change(input, null), deletedEpisode: true })
        continue
      }
      const version = versions.get(input.documentId)
      if (!input.position) {
        if (input.documentId !== source.documentId && !supplements.has(input.documentId)) {
          diffs.set(key(input), { ...change(input, null), removedMaterial: true })
        } else if (!read(input)) diffs.set(key(input), change(input, null))
        else if (version !== input.version) diffs.set(key(input), change(input, version ?? null))
        continue
      }
      const saved = index.get(input.checkpointId)
      if (!saved || !matches(input.position, saved.cp.position) || key(input) !== key(saved.cp)) {
        diffs.set(key(input), change(input, null))
        continue
      }
      const latest = saved.slot.history.at(-1)
      if (latest?.version !== input.version) diffs.set(key(input), change(input, latest?.version ?? null))
      // 工作稿不改变下游读取的采用稿。同一版确认保持不变后，后续稿沿用该决定。
      const upstream = latest?.version === input.version ? latest : saved.cp
      // 中间稿可能还停在更早的版本。下游稿按每份间接依据上次核对的版本比较。
      const reviewed = input.reviewed && new Map(input.reviewed.map(ref => [ref.documentId, ref.version]))
      for (const diff of trace(upstream)) {
        if (diff.documentId === input.documentId && diff.currentVersion !== null) continue
        const from = reviewed?.get(diff.documentId)
        if (from === diff.currentVersion && (from !== null || diff.deletedEpisode || diff.removedMaterial)) continue
        const next = from == null ? diff : { ...diff, version: from }
        diffs.set(key(next), next)
      }
      if (latest?.kind === 'reopen' || rolledBack.has(upstream)) rolledBack.add(cp)
    }
    visiting.delete(id)
    const changes = [...diffs.values()]
    // 手改沿用同一组依据时，沿修订历史查找最近一次「保持不变」。
    let decision = cp
    while (decision.kind === 'amend' && !decision.keptChanges && decision.parentId) {
      const prior = index.get(decision.parentId)?.cp
      if (!prior || !sameBasis(prior.inputs, cp.inputs)) break
      decision = prior
    }
    const result = decision.kind === 'amend' && decision.keptChanges === canonicalDigest(changes) ? [] : changes
    memo.set(cp, result)
    return result
  }

  for (const slot of slots) {
    const saved = slot.history.at(-1)
    if (slot.definition.context.some(ref => ref.kind === 'source')) {
      const version = versions.get(source.documentId)
      if (!version || !read({ documentId: source.documentId, version })) blocked.add(slot)
    }
    if (!saved) continue
    const diffs = trace(saved)
    if (!diffs.length && !(saved.kind === 'reopen' && saved.mode === 'redo')) valid.add(slot)
    if (diffs.some(diff => diff.currentVersion === null && !diff.deletedEpisode && !diff.removedMaterial)) blocked.add(slot)
    if (!blocked.has(slot) && (!rolledBack.has(saved) || valid.has(slot))) completed.add(slot)
    changes.set(slot, diffs)
  }
  return { versions, titles, valid, completed, changes, blocked, trace }
}
