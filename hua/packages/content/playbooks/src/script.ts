/** 作品按 DOC 当前版本推导进度，保留每个位置的历次采纳依据。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRequest } from '@hua/chains'
import { DocumentError, type BasisRef, type Documents, type DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import { type BasisCache, inspectHistory, sameBasis } from './history.ts'
import { PlaybookError } from './errors.ts'
import { expand, locate, progression, type Slot } from './positions.ts'
import { stableReferenceOrder } from './step-request.ts'
import type {
  BasisChange, Checkpoint, CheckpointId, CreateScriptInput, Material, MethodSnapshot, PlaybookAction,
  Position, Quote, RunId, RunView, ScriptId, ScriptSummary, ScriptView, Step,
} from './types.ts'

/**
 * @param ref - 原文、已采纳稿或应用回执。
 * @returns 仅含 DOC 标识和版本的引用。
 */
export function basis({ documentId, version }: BasisRef): BasisRef {
  return { documentId, version }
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
  active: { view: RunView; quote: Pick<Quote, 'materials' | 'target'> } | null = null

  constructor(
    readonly method: MethodSnapshot,
    readonly input: CreateScriptInput,
    readonly docs: Pick<Documents, 'list' | 'read'>,
    readonly id: ScriptId,
    public revision: number,
    public updatedAt: number,
    private readonly basisCache?: BasisCache,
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
    return inspectHistory(this.slots, this.docs, this.method.scope, this.input.source, this.basisCache)
  }

  private summary(valid: ReadonlySet<Slot>): ScriptSummary {
    return {
      id: this.id, methodId: this.method.id, scope: { ...this.method.scope }, title: this.input.title,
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
    const { valid, changes, versions, blocked } = this.inspect()
    const { stages, next } = progression(this.slots, valid)
    const selected = focus ?? this.active?.view.position
    const slot = selected ? locate(this.slots, selected) : next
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
        if (!blocked.has(slot)) {
          differences = this.quoteChanges(slot, quote, versions)
          if (!waiting.length && !differences.length) actions.push('adopt')
        }
        actions.push('reject')
      }
    } else if (!this.active && !waiting.length && !blocked.has(slot)) {
      if (saved && versions.get(saved.documentId) !== saved.version) actions.push('amend')
      else actions.push('estimate')
    }
    return structuredClone({
      ...this.summary(valid), method: this.method, source: this.input.source, episodes: this.input.episodes,
      stages, focus: slot.position, checkpoints: slot.history, activeRun: this.active?.view ?? null, waiting,
      changes: differences, actions,
    })
  }

  private quoteChanges(slot: Slot, quote: Pick<Quote, 'materials' | 'target'>, versions: ReadonlyMap<BasisRef['documentId'], number>): BasisChange[] {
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
  checkQuote(slot: Slot, quote: Pick<Quote, 'materials' | 'target'>): void {
    const { versions, valid, blocked } = this.inspect()
    const changes = this.quoteChanges(slot, quote, versions)
    if (blocked.has(slot) || changes.length || slot.required.some(input => !valid.has(input))) {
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
    const upstream: Material[] = []
    for (const item of slot.inputs) {
      const cp = latest(item)
      upstream.push({ ...basis(cp), position: item.position, checkpointId: cp.id })
    }
    inputs.push(...stableReferenceOrder(upstream))
    return inputs
  }

  /**
   * @param slot - 待写作的位置。
   * @param authorRequest - 仅随本次请求发送的要求。
   * @returns 单步链意图与工作台独立保留的追溯信息。
   */
  prepare(slot: Slot, authorRequest?: string) {
    const status = this.inspect()
    if (status.blocked.has(slot)) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
    const materials = this.materials(slot, status)
    const saved = slot.history.at(-1)
    if (saved && status.versions.get(saved.documentId) !== saved.version) {
      const currentVersion = status.versions.get(saved.documentId) ?? null
      throw new PlaybookError('HUA_PLY_STALE_INPUT', {
        positions: [slot.position],
        changes: [{ ...basis(saved), position: slot.position, currentVersion }],
      })
    }
    const source = materials.find(ref => ref.position === null)
    const continuity = materials.filter(ref => ref.position !== null).map(basis)
    const stage = this.method.stages.find(item => item.id === slot.position.stageId)
    if (!stage) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
    const { definition, position } = slot
    const result = stage.steps.at(-1)?.id === definition.id ? stage.deliverable ?? definition.title : definition.title
    const library = new Map(this.method.modules?.map(module => [module.key, module]))
    const enabled = (keys: readonly string[] = []) => keys.flatMap(key => {
      const module = library.get(key)
      if (!module) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
      return module.isEnabled ? [module] : []
    })
    const intent: ChainRequest<'screenplay'>['intent'] = {
      instruction: definition.instruction,
      ...(authorRequest !== undefined && { authorRequest }),
      ...(this.method.formatVersion === 2 && {
        step: {
          title: definition.title, episode: position.episode, result,
          ...(stage.instruction && { stageInstruction: stage.instruction }),
          modules: enabled(definition.modules).map(({ key, name, body, version }) => ({ key, name, body, version })),
          mayActivate: enabled(definition.mayActivate).map(({ key, name, body, version, activateWhen }) =>
            ({ key, name, body, version, activateWhen })),
        },
      }),
      target: saved
        ? { kind: 'save', documentId: saved.documentId, expectedVersion: saved.version }
        : { kind: 'create', title: [this.input.title, position.episode, result].filter(Boolean).join(' ') },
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
      id: brandString<CheckpointId>(uuidv7()), position: slot.position, seq: (slot.history.at(-1)?.seq ?? 0) + 1,
      parentId: slot.history.at(-1)?.id ?? null, ...basis(ref), inputs,
      ...(runId ? { kind: 'adopt', runId } as const : { kind: 'amend' } as const),
    }
    slot.history.push(cp)
    this.revision++
    this.updatedAt = Date.now()
    return cp
  }

  /**
   * @param step - 绑定稿件的位置和修订。
   * @param draft - 手改或恢复后待确认的当前版本。
   * @returns 新检查点，重放同一有效版本时不追加。
   */
  amend(step: Step, draft: BasisRef): Checkpoint | undefined {
    const slot = locate(this.slots, step)
    const prior = slot.history.at(-1)
    if (!prior) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
    if (draft.documentId !== prior.documentId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    let doc
    try {
      doc = this.docs.read(draft.documentId, { range: { from: 0, to: 0 } })
    } catch (cause) {
      if (!(cause instanceof DocumentError)) throw cause
      let code: PlaybookError['code'] = 'HUA_PLY_STALE_INPUT'
      if (cause.code === 'HUA_DOC_NOT_FOUND') code = 'HUA_PLY_NOT_FOUND'
      if (cause.code === 'HUA_DOC_STORAGE_FAILED') code = 'HUA_PLY_STORAGE_FAILED'
      throw new PlaybookError(code, { causeCode: cause.code }, { cause })
    }
    const status = this.inspect()
    if (status.blocked.has(slot)) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
    const inputs = this.materials(slot, status)
    if (!status.versions.has(draft.documentId)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    if (doc.version !== draft.version || !sameBasis(doc.basisRefs, inputs)) {
      throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position] })
    }
    if (prior.version !== draft.version) {
      this.check(step.expectedRevision)
      return this.append(slot, draft, inputs)
    }
    return undefined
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
