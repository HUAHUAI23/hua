/** 作品按 DOC 当前版本推导进度，保留每个位置的历次采纳依据。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRequest } from '@hua/chains'
import { DocumentError, type BasisRef, type Documents, type DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import { PlaybookError } from './errors.ts'
import { expand, locate, type Slot } from './positions.ts'
import type {
  BasisChange, Checkpoint, CheckpointId, CreateScriptInput, Material, MethodSnapshot, PlaybookAction,
  Position, Quote, RunId, RunView, ScriptId, ScriptSummary, ScriptView,
} from './types.ts'

/**
 * @param ref - 原文、已采纳稿或应用回执。
 * @returns 仅含 DOC 标识和版本的引用。
 */
export function basis({ documentId, version }: BasisRef): BasisRef {
  return { documentId, version }
}

/**
 * @param inputs - 实际读取的文档版本。
 * @param expected - 估价时锁定的版本。
 * @returns 两组文档版本是否一致。
 */
export function sameBasis(inputs: readonly BasisRef[], expected: readonly BasisRef[]): boolean {
  return inputs.length === expected.length && expected.every(ref =>
    inputs.some(item => item.documentId === ref.documentId && item.version === ref.version))
}

function latest(slot: Slot): Checkpoint {
  const current = slot.history.at(-1)
  if (!current) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
  return current
}

/** @param episodes - 单集也必须从第 1 集开始，顺序与集号一致。 */
export function validateEpisodes(episodes: CreateScriptInput['episodes']): void {
  if (!episodes.length || episodes.some(({ episode }, index) => episode !== index + 1)) {
    throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  }
}

/**
 * 仅在创建时核对当前版本，重读作品保留原文起点。
 * @param scope - 已授权的方法作用域。
 * @param input - 作品信息和原文起点。
 * @param docs - Host 文档服务。
 */
export function validateCreation(scope: DocumentScope, input: CreateScriptInput, docs: Pick<Documents, 'read'>): void {
  const { source, title, episodes } = input
  let doc
  try {
    doc = docs.read(source.documentId, { range: { from: 0, to: 0 } }).document
  } catch (cause) {
    if (!(cause instanceof DocumentError)) throw cause
    const code = cause.code === 'HUA_DOC_NOT_FOUND' ? 'HUA_PLY_NOT_FOUND' : 'HUA_PLY_STORAGE_FAILED'
    throw new PlaybookError(code, { causeCode: cause.code }, { cause })
  }
  if (doc.scope.kind !== scope.kind || doc.scope.id !== scope.id) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  if (doc.kind === 'storyboard' || !title.trim()) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  if (doc.currentVersion !== source.version) throw new PlaybookError('HUA_PLY_STALE_INPUT', {
    changes: [{ ...basis(source), position: null, currentVersion: doc.currentVersion }],
  })
  validateEpisodes(episodes)
}

/** 一个工作台作品及其位置，只有追加检查点时增加作品修订。 */
export class ScriptState {
  readonly slots: Slot[]
  active: { view: RunView; quote: Quote } | null = null

  constructor(
    readonly method: MethodSnapshot,
    readonly input: CreateScriptInput,
    readonly docs: Pick<Documents, 'list'>,
    readonly id: ScriptId,
    public revision: number,
    public updatedAt: number,
  ) {
    this.slots = expand(method, input.episodes)
  }

  /** @param expected - 本次编辑读取的作品修订。 */
  check(expected: number): void {
    if (expected !== this.revision) {
      throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: this.id, revision: this.revision })
    }
    if (this.active) throw new PlaybookError('HUA_PLY_BUSY', { scriptId: this.id, runId: this.active.view.id })
  }

  private inspect() {
    const versions = new Map(this.docs.list(this.method.scope).map(d => [d.id, d.currentVersion]))
    const changes = new Map<Slot, BasisChange[]>()
    const valid = new Set<Slot>()
    for (const slot of this.slots) {
      const saved = slot.history.at(-1)
      const diffs = new Map<BasisRef['documentId'], BasisChange>()
      if (saved) {
        for (const ref of [saved, ...saved.inputs]) {
          const currentVersion = versions.get(ref.documentId) ?? null
          if (currentVersion !== ref.version) diffs.set(ref.documentId, { ...basis(ref), position: ref.position, currentVersion })
        }
        for (const input of slot.inputs) {
          for (const diff of changes.get(input) ?? []) diffs.set(diff.documentId, diff)
        }
        if (!diffs.size) valid.add(slot)
      }
      changes.set(slot, [...diffs.values()])
    }
    return { versions, valid, changes }
  }

  private summary(valid: ReadonlySet<Slot>): ScriptSummary {
    return {
      id: this.id, methodId: this.method.id, scope: this.method.scope, title: this.input.title,
      revision: this.revision, updatedAt: this.updatedAt, progress: { completed: valid.size, total: this.slots.length },
    }
  }

  /** @returns 不含方法指令和稿件正文的列表项。 */
  listItem(): ScriptSummary {
    return this.summary(this.inspect().valid)
  }

  /**
   * @param focus - 选中的位置，默认显示活动运行或下一处未完成的稿件。
   * @returns 按当前 DOC 版本计算的独立视图。
   */
  view(focus?: Position): ScriptView {
    const { valid, changes, versions } = this.inspect()
    const selected = focus ?? this.active?.view.position
    const slot = selected ? locate(this.slots, selected) : this.slots.find(s => !valid.has(s))
      ?? this.slots.find(s => s.position.stepId === this.method.delivery.stepId)
    if (!slot) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
    const waiting = slot.required.filter(s => !valid.has(s)).map(s => s.position)
    const saved = slot.history.at(-1)
    const actions: PlaybookAction[] = []
    if (valid.has(slot) && slot.position.stepId === this.method.delivery.stepId) actions.push('handoff')
    let differences = changes.get(slot) ?? []
    if (this.active && locate(this.slots, this.active.view.position) === slot) {
      const { view: { state }, quote } = this.active
      if (state === 'running') actions.push('cancel')
      if (state === 'running' || state === 'unknown') actions.push('reconcile')
      if (state === 'awaiting_checkpoint') {
        // 重写时，待审候选和上次采纳稿可能使用不同版本的原文。
        differences = this.quoteChanges(slot, quote, versions)
        if (!waiting.length && !differences.length) actions.push('adopt')
        actions.push('reject')
      }
    } else if (!this.active && !waiting.length) {
      if (saved && versions.get(saved.documentId) !== saved.version) actions.push('amend')
      else actions.push('estimate')
    }
    const stages = this.method.stages.map(({ id: stageId }) => {
      const group = this.slots.filter(s => s.position.stageId === stageId)
      return { stageId, completed: group.filter(s => valid.has(s)).length, total: group.length }
    })
    return structuredClone({
      ...this.summary(valid), method: this.method, source: this.input.source, episodes: this.input.episodes,
      stages, focus: slot.position, checkpoints: slot.history, activeRun: this.active?.view ?? null, waiting,
      changes: differences, actions,
    })
  }

  private quoteChanges(slot: Slot, quote: Quote, versions: ReadonlyMap<BasisRef['documentId'], number>): BasisChange[] {
    const { materials, target } = quote
    const refs: (BasisRef & { position: Position | null })[] = [...materials]
    if (target.kind === 'save') {
      refs.push({ documentId: target.documentId, version: target.expectedVersion, position: slot.position })
    }
    return refs.flatMap(ref => {
      const currentVersion = versions.get(ref.documentId) ?? null
      return currentVersion === ref.version ? [] : [{ ...basis(ref), position: ref.position, currentVersion }]
    })
  }

  /**
   * @param slot - 已占用的位置。
   * @param quote - 本次派发或采纳使用的报价。
   */
  checkQuote(slot: Slot, quote: Quote): void {
    const { versions, valid } = this.inspect()
    const changes = this.quoteChanges(slot, quote, versions)
    if (changes.length || slot.required.some(input => !valid.has(input))) {
      throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position], changes })
    }
  }

  /**
   * @param slot - 本次准备生成或手改的位置。
   * @returns 已复核的输入及其上游检查点。
   */
  materials(slot: Slot, { valid, changes, versions } = this.inspect()): Material[] {
    const waiting = slot.required.filter(s => !valid.has(s))
    if (waiting.length) {
      const diffs = waiting.flatMap(s => changes.get(s) ?? [])
      throw new PlaybookError(diffs.length ? 'HUA_PLY_STALE_INPUT' : 'HUA_PLY_MISSING_INPUT',
        { positions: waiting.map(s => s.position), changes: diffs })
    }
    const inputs: Material[] = []
    if (slot.definition.context.some(ref => ref.kind === 'source')) {
      const { documentId } = this.input.source
      const version = versions.get(documentId)
      if (!version) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
      inputs.push({ documentId, version, position: null })
    }
    for (const item of slot.inputs) {
      const cp = latest(item)
      inputs.push({ ...basis(cp), position: item.position, checkpointId: cp.id })
    }
    return inputs
  }

  /**
   * @param slot - 待写作的位置。
   * @returns 单步链意图与工作台独立保留的追溯信息。
   */
  prepare(slot: Slot) {
    const status = this.inspect()
    const materials = this.materials(slot, status)
    const saved = slot.history.at(-1)
    if (saved && status.versions.get(saved.documentId) !== saved.version) {
      throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position] })
    }
    const source = materials.find(ref => ref.position === null)
    const continuity = materials.filter(ref => ref.position !== null).map(basis)
    const intent: ChainRequest<'screenplay'>['intent'] = {
      instruction: slot.definition.instruction,
      target: saved
        ? { kind: 'save', documentId: saved.documentId, expectedVersion: saved.version }
        : { kind: 'create', title: [this.input.title, slot.position.episode, slot.definition.title].filter(Boolean).join(' ') },
      ...(source ? { source: basis(source) } : {}),
      ...(continuity.length ? { continuity } : {}),
    }
    return { materials, intent }
  }

  /**
   * @param slot - 被确认的位置。
   * @param ref - 已经写入的文档版本。
   * @param inputs - 写入该版时的实际依据。
   * @param runId - 由 CHN 应用时的工作台运行。
   * @returns 已追加的检查点。
   */
  append(slot: Slot, ref: BasisRef, inputs: readonly Material[], runId?: RunId): Checkpoint {
    const cp: Checkpoint = {
      id: brandString<CheckpointId>(uuidv7()), position: slot.position, seq: slot.history.length + 1,
      parentId: slot.history.at(-1)?.id ?? null, ...basis(ref), inputs,
      ...(runId ? { kind: 'adopt', runId } as const : { kind: 'amend' } as const),
    }
    slot.history.push(cp)
    this.revision++
    this.updatedAt = Date.now()
    return cp
  }

  /**
   * @param episode - 交付稿集号，全剧稿传 null。
   * @returns 仍然有效的采纳版本。
   */
  handoff(episode: number | null): BasisRef {
    const slot = locate(this.slots, { ...this.method.delivery, episode })
    const cp = latest(slot)
    const changes = this.inspect().changes.get(slot)
    if (changes?.length) throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position], changes })
    return basis(cp)
  }
}
