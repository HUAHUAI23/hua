/** 作品按 DOC 当前版本推导进度，保留每个位置的历次采纳依据。 */
import { changeCharacter, character, characterProfile, type CharacterStore } from './characters.ts'
import { collectCharacters } from './character-extraction.ts'
import { syncInstruction } from './sync-drafts.ts'
import { excerpt } from './excerpt.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TaskInitiator } from '@hua/contracts'
import type { ChainRequest, WrittenOpening } from '@hua/chains'
import { DocumentError, type BasisRef, type Documents, type DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import { type BasisCache, inspectHistory, sameBasis } from './history.ts'
import { PlaybookError } from './errors.ts'
import { expand, followingStep, locate, nextSlot, progression, type Slot } from './positions.ts'
import { stepGuidance } from './guidance.ts'
import { currentRevision, type AdoptedRevision, type CandidateNotes, type Revision } from './author-edits.ts'
import { canonicalDigest, samePosition, stableReferenceOrder } from './step-request.ts'
import { detectEpisodeCount } from './episode-count.ts'
import { MAX_CREATIVE_NOTES_LENGTH, MAX_EPISODES } from './types.ts'
import type {
  AffectedDraft, AutoWriteView,
  WorkExport, WorkExportOptions,
  BasisChange, Checkpoint, CheckpointId, CreateScriptInput, Material, MethodSnapshot, PlaybookAction,
  CreateFromTextInput, EpisodeSpec, ScriptChange, Position, Quote, ReopenTarget, RunId, RunView, ScriptHandoff, ScriptHistory, ScriptId, ScriptSummary, ScriptView, Step,
} from './types.ts'


export { excerpt }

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

/** @param episodes - 空目录表示尚未分集，否则从第 1 集开始连续编号。 */
export function validateEpisodes(episodes: readonly EpisodeSpec[]): void {
  if (episodes.length > MAX_EPISODES || episodes.some(({ episode }, index) => episode !== index + 1)) {
    throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  }
}

/**
 * 仅在创建时核对当前版本，重读作品保留原文起点。
 * @param scope - 已授权的方法作用域。
 * @param input - 作品信息和原文起点。
 * @param docs - Host 文档服务。
 */
export function validateCreation(scope: DocumentScope, input: CreateScriptInput, docs: Pick<Documents, 'read'>): string {
  const { source, title } = input
  let original
  try {
    original = docs.read(source.documentId)
  } catch (cause) {
    if (!(cause instanceof DocumentError)) throw cause
    const code = cause.code === 'HUA_DOC_NOT_FOUND' ? 'HUA_PLY_NOT_FOUND' : 'HUA_PLY_STORAGE_FAILED'
    throw new PlaybookError(code, { causeCode: cause.code }, { cause })
  }
  const doc = original.document
  if (doc.scope.kind !== scope.kind || doc.scope.id !== scope.id) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  if (doc.kind === 'storyboard' || !title.trim()) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  if (doc.currentVersion !== source.version) throw new PlaybookError('HUA_PLY_STALE_INPUT', {
    changes: [{ ...basis(source), position: null, currentVersion: doc.currentVersion }],
  })
  return excerpt(original.content)
}

/** @param input - 写入 DOC 前校验作品元数据。 */
export function validateText(input: CreateFromTextInput): void {
  if (!input.title.trim() || !input.text.trim() || !input.requestId.trim()) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
}

interface Supplement {
  documentId: BasisRef['documentId']
  title: string
  selections: { stepId: Position['stepId']; episodeKey: number | null }[]
}

/** 工作台作品，集号连续，持久化位置键在删集后保持不变。 */
export class ScriptState {
  slots: Slot[]
  supplements: Supplement[] = []
  cast: CharacterStore = { cards: [], jobs: [], selections: [] }
  characterOrigin: () => TaskInitiator = () => ({ author: 'person' })
  creativeNotes = ''
  archived = false
  excerpt = ''
  episodeKeys: number[]
  lastEpisodeKey: number
  /** 已采纳运行的作者要求与手改，仅在准备写作时加载。 */
  adopted = new Map<CheckpointId, AdoptedRevision>()
  active: { view: RunView; quote: Pick<Quote, 'materials' | 'target'>; notes?: CandidateNotes; request?: string } | null = null
  pendingSync: readonly CheckpointId[] = []
  autoWrite: AutoWriteView | null = null

  constructor(
    readonly method: MethodSnapshot,
    public input: CreateScriptInput & { readonly episodes: readonly EpisodeSpec[] },
    readonly docs: Pick<Documents, 'list' | 'read'>,
    readonly id: ScriptId,
    public revision: number,
    public updatedAt: number,
    private readonly basisCache?: BasisCache,
  ) {
    this.slots = expand(method, input.episodes)
    this.episodeKeys = input.episodes.map(item => item.episode)
    this.lastEpisodeKey = input.episodes.length
  }

  /** @returns 不读取正文或依据的创作历史目录。 */
  history(): ScriptHistory {
    return {
      scope: { ...this.method.scope }, revision: this.revision,
      groups: this.slots.flatMap(({ position, history }) => {
        const first = history[0]
        if (!first) return []
        return [{
          position: { ...position }, documentId: first.documentId,
          records: history.toReversed().map(cp => ({
            id: cp.id, version: cp.version, kind: cp.kind === 'reopen' ? cp.mode : cp.kind,
          })),
        }]
      }),
    }
  }

  /** @param expected - 本次编辑读取的作品修订。 */
  check(expected: number): void {
    if (expected !== this.revision) {
      throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: this.id, revision: this.revision })
    }
    if (this.active) throw new PlaybookError('HUA_PLY_BUSY', { scriptId: this.id, runId: this.active.view.id })
    if (this.autoWrite?.state === 'running') {
      throw new PlaybookError('HUA_PLY_BUSY', {
        scriptId: this.id,
        ...(this.autoWrite.currentRunId && { runId: this.autoWrite.currentRunId }),
      })
    }
  }

  /** @param step - 估价与占位时必须仍指向同一待审稿。 */
  checkStep(step: Step): void {
    if (this.autoWrite?.state === 'running') {
      throw new PlaybookError('HUA_PLY_BUSY', {
        scriptId: this.id,
        ...(this.autoWrite.currentRunId && { runId: this.autoWrite.currentRunId }),
      })
    }
    if (!step.candidate) {
      this.check(step.expectedRevision)
      return
    }
    if (this.revision !== step.expectedRevision) throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: this.id, revision: this.revision })
    const active = this.active
    if (!active || active.view.id !== step.candidate.runId || active.view.state !== 'awaiting_checkpoint'
      || !samePosition(active.view.position, step)) throw new PlaybookError('HUA_PLY_BUSY', { scriptId: this.id })
    if (step.candidate.text !== undefined && (!step.authorRequest?.trim() || !step.candidate.text.trim())) {
      throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    }
    if (step.authorRequest?.trim() && step.referenceKey === undefined) this.checkQuote(locate(this.slots, step), active.quote)
  }

  /** 替换正文沿用 DOC 的独立版本，原有检查点保持不变。
   * @param change - 已检查作品修订与活动运行的资料替换。
   * @param docs - 授权的文档服务。
   * @param author - 入口绑定的作者。
   */
  replaceMaterial(change: Extract<ScriptChange, { kind: 'replaceMaterial' }>, docs: Pick<Documents, 'save'>, author: 'person' | 'agent') {
    if (!change.text.trim()) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    const { documentId, version } = change.target
    this.supplement(documentId)
    if (this.inspect().versions.get(documentId) !== version) throw new PlaybookError('HUA_PLY_STALE_INPUT')
    try {
      docs.save(documentId, change.text, { expectedVersion: version, author })
    } catch (cause) {
      if (!(cause instanceof DocumentError)) throw cause
      throw new PlaybookError(cause.code === 'HUA_DOC_VERSION_CONFLICT' ? 'HUA_PLY_STALE_INPUT' : 'HUA_PLY_STORAGE_FAILED',
        { causeCode: cause.code }, { cause })
    }
  }

  private selectionKey({ stepId, episode }: Position) {
    const episodeKey = episode === null ? null : this.episodeKeys[episode - 1]
    if (episodeKey === undefined) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
    return { stepId, episodeKey }
  }

  private selectMaterials(position: Position, selected: Set<Supplement>) {
    const key = this.selectionKey(locate(this.slots, position).position)
    for (const item of this.supplements) {
      item.selections = item.selections.filter(s => s.stepId !== key.stepId || s.episodeKey !== key.episodeKey)
      if (selected.has(item)) item.selections.push(key)
    }
  }

  private selected(item: Supplement, position: Position) {
    const key = this.selectionKey(position)
    return item.selections.some(s => s.stepId === key.stepId && s.episodeKey === key.episodeKey)
  }

  private characterSelection(position: Position) {
    const { stepId, episodeKey } = this.selectionKey(position)
    return this.cast.selections.find(s => s.stepId === stepId && s.episodeKey === episodeKey)
  }

  private selectedCharacters(position: Position) {
    const selection = this.characterSelection(position)
    return new Set(selection ? selection.ids : this.cast.cards.map(card => card.id))
  }

  /** @param documentId - 只能修改本作品的资料。 */
  supplement(documentId: BasisRef['documentId']): Supplement {
    const item = this.supplements.find(s => s.documentId === documentId)
    if (!item) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    return item
  }

  /**
   * @param change - 已检查修订与活动运行的单次编辑。
   * @param create - 在作品写入事务内创建资料文档。
   */
  update(change: Exclude<ScriptChange, { kind: 'replaceMaterial' }>, create: (title: string, text: string) => BasisRef['documentId']): void {
    const title = 'title' in change ? change.title.trim() : ''
    if ('title' in change && !title) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    switch (change.kind) {
      case 'replaceUnfinished':
        // 未完成正文只由持有运行记录的 runner 提供。
        throw new PlaybookError('HUA_PLY_NOT_FOUND')
      case 'addCharacter':
      case 'editCharacter':
      case 'mergeCharacters':
      case 'deleteCharacter':
        changeCharacter(this.cast, change)
        break
      case 'selectCharacters': {
        const { position } = locate(this.slots, change.position)
        const ids = [...new Set(change.ids.map(id => character(this.cast.cards, id).id))]
        const selection = this.characterSelection(position)
        if (selection) selection.ids = ids
        else this.cast.selections.push({ ...this.selectionKey(position), ids })
        break
      }
      case 'retryCharacters': {
        const job = this.cast.jobs.find(j => j.checkpointId === change.checkpointId)
        const cp = this.slots.map(slot => slot.history.at(-1)).find(c => c?.id === change.checkpointId)
        if (!job || !cp) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        if (job.state !== 'failed') throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
        if (this.cast.jobs.some(item => item.state === 'pending')) throw new PlaybookError('HUA_PLY_BUSY')
        collectCharacters(this.cast, cp, this.docs, this.characterOrigin(), false)
        break
      }
      case 'addMaterial':
        if (!change.text.trim()) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
        this.supplements.push({ documentId: create(title, change.text), title, selections: [] })
        break
      case 'renameMaterial':
        this.supplement(change.documentId).title = title
        break
      case 'removeMaterial':
        this.supplements.splice(this.supplements.indexOf(this.supplement(change.documentId)), 1)
        break
      case 'selectMaterials':
        this.selectMaterials(change.position, new Set(change.documentIds.map(id => this.supplement(id))))
        break
      case 'setCreativeNotes':
        if (typeof change.text !== 'string' || change.text.length > MAX_CREATIVE_NOTES_LENGTH) {
          throw new PlaybookError('HUA_PLY_MISSING_INPUT')
        }
        this.creativeNotes = change.text.trim()
        break
      case 'rename':
        this.input = { ...this.input, title }
        break
      case 'archive':
      case 'unarchive':
        this.archived = change.kind === 'archive'
        break
      case 'setEpisodeCount': {
        const { count, confirmed } = change
        const episodes = [...this.input.episodes]
        if (!Number.isInteger(count) || count < 1 || count > MAX_EPISODES || count === episodes.length
          || (!episodes.length && (!this.pendingStage() || this.inspect().valid.size !== this.slots.length))) {
          throw new PlaybookError('HUA_PLY_INVALID_POSITION')
        }
        if (count < episodes.length) {
          if (!confirmed) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED', { scriptId: this.id })
          episodes.splice(count)
          this.episodeKeys.splice(count)
        }
        while (episodes.length < count) {
          const episode = episodes.length + 1
          episodes.push({ episode, title: this.method.language === 'en' ? `Episode ${episode}` : `第 ${episode} 集` })
          this.episodeKeys.push(++this.lastEpisodeKey)
        }
        this.input = { ...this.input, episodes }
        this.rebuild()
        break
      }
      case 'renameEpisode':
      case 'addEpisode':
      case 'deleteEpisode': {
        if (!this.input.episodes.length) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
        const episodes = [...this.input.episodes]
        if (change.kind === 'addEpisode') {
          if (episodes.length >= MAX_EPISODES) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
          episodes.push({ episode: episodes.length + 1, title })
          this.episodeKeys.push(++this.lastEpisodeKey)
        } else {
          const index = episodes.findIndex(e => e.episode === change.episode)
          if (index < 0) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
          if (change.kind === 'renameEpisode') episodes[index] = { episode: change.episode, title }
          else {
            if (episodes.length === 1) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
            if (!change.confirmed && this.slots.some(s => s.position.episode === change.episode && s.history.length)) {
              throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED', { scriptId: this.id })
            }
            episodes.splice(index, 1)
            this.episodeKeys.splice(index, 1)
          }
        }
        this.input = { ...this.input, episodes: episodes.map((e, i) => ({ title: e.title, episode: i + 1 })) }
        if (change.kind !== 'renameEpisode') this.rebuild(change.kind === 'deleteEpisode' ? change.episode : undefined)
      }
    }
    if (change.kind === 'deleteEpisode' || change.kind === 'setEpisodeCount') {
      const keys = new Set(this.episodeKeys)
      const retained = ({ episodeKey }: Supplement['selections'][number]) => episodeKey === null || keys.has(episodeKey)
      for (const item of this.supplements) item.selections = item.selections.filter(retained)
      this.cast.selections = this.cast.selections.filter(retained)
      const live = new Set(this.slots.map(slot => slot.history.at(-1)?.id))
      this.cast.jobs = this.cast.jobs.filter(job => live.has(job.checkpointId))
    }
    this.revision++
    this.updatedAt = Date.now()
  }

  private rebuild(deleted?: number): void {
    const slots = expand(this.method, this.input.episodes)
    const shift = (p: Position) => deleted && p.episode && p.episode > deleted ? { ...p, episode: p.episode - 1 } : p
    const removed = (episode: number | null) => episode === deleted || (!deleted && episode !== null && episode > this.episodeKeys.length)
    for (const slot of this.slots) {
      if (removed(slot.position.episode) || !slot.history.length) continue
      const target = locate(slots, shift(slot.position))
      for (const cp of slot.history) {
        const inputs = cp.inputs.map((input): Checkpoint['inputs'][number] => {
          if (!input.position) return input
          if (removed(input.position.episode)) return { ...input, position: null, deletedEpisode: true }
          return { ...input, position: shift(input.position) }
        })
        target.history.push({ ...cp, position: target.position, inputs })
      }
    }
    this.slots = slots
  }

  private affectedDrafts({ changes, titles, blocked, versions, completed }: ReturnType<ScriptState['inspect']>): AffectedDraft[] {
    const drafts: AffectedDraft[] = []
    for (const slot of this.slots) {
      const cp = slot.history.at(-1)
      if (!cp || (cp.kind === 'reopen' && cp.mode === 'redo')) continue
      const upstream = changes.get(slot)?.filter(change => change.documentId !== cp.documentId)
      if (!upstream?.length) continue
      drafts.push({
        ...basis(cp), checkpointId: cp.id, position: slot.position, title: titles.get(cp.documentId) ?? slot.definition.title,
        blocked: blocked.has(slot) || versions.get(cp.documentId) !== cp.version || slot.required.some(s => !completed.has(s)),
        changes: upstream.map(change => ({ ...change, title: titles.get(change.documentId) ?? change.documentId })),
      })
    }
    return drafts
  }

  private inspect() {
    return inspectHistory(this.slots, this.docs, this.method.scope, this.input.source, this.basisCache,
      new Set(this.supplements.map(s => s.documentId)))
  }

  /** @returns 当前所有步骤与文档的有效性、变化和阻塞集合。 */
  inspectState() {
    return this.inspect()
  }

  /**
   * @param options - 按方法的交付位置或阶段末步选稿。
   * @returns 按阶段、集号排列的文稿，未采用的候选不会替代定稿。
   */
  exportWork({ format, range }: WorkExportOptions): WorkExport {
    const { valid } = this.inspect()
    const pending = this.active?.view.state === 'awaiting_checkpoint'
      ? locate(this.slots, this.active.view.position) : undefined
    const warnings: WorkExport['warnings'][number][] = []
    const heading = (level: number, text: string) => (format === 'md' ? '#'.repeat(level) + ' ' : '') + text
    const sections: string[] = []
    for (const stage of this.method.stages) {
      const delivery = stage.id === this.method.delivery.stageId
      if (!delivery && range === 'final') continue
      const step = delivery ? this.method.delivery.stepId : stage.steps.at(-1)?.id
      const parts: string[] = []
      for (const slot of this.slots) {
        if (slot.position.stageId !== stage.id || slot.position.stepId !== step) continue
        const number = slot.position.episode
        const episode = number === null ? undefined : this.input.episodes[number - 1]
        const prefix = this.method.language === 'en' ? `Episode ${number}` : `第 ${number} 集`
        const label = episode && (episode.title === prefix ? prefix : prefix + ' · ' + episode.title)
        const title = label ? stage.title + ' / ' + label : stage.title
        const cp = slot.history.at(-1)
        if (pending === slot) warnings.push({ title, reason: 'pending' })
        if (!cp) {
          if (pending !== slot) warnings.push({ title, reason: 'missing' })
          continue
        }
        if (!valid.has(slot)) {
          warnings.push({ title, reason: 'stale' })
          continue
        }
        if (label) parts.push(heading(3, label))
        parts.push(this.docs.read(cp.documentId, { version: cp.version }).content)
      }
      if (parts.length) sections.push(heading(2, stage.title), ...parts)
    }
    return { content: sections.length ? [heading(1, this.input.title), ...sections].join('\n\n') + '\n' : '', warnings }
  }

  private pendingStage() {
    return this.input.episodes.length ? undefined : this.method.stages.find(stage => stage.episodic)
  }

  private suggestion(versions: ReadonlyMap<BasisRef['documentId'], number>, batchSize: number) {
    const outline = this.slots.findLast(slot => {
      const stage = this.method.stages.find(item => item.id === slot.position.stageId)
      return stage && [stage.title, stage.deliverable, slot.definition.title].some(title => title && /大纲|outline/i.test(title))
    })
    if (outline) {
      const { documentId, version } = latest(outline)
      const count = detectEpisodeCount(this.docs.read(documentId, { version }).content, false)
      if (count) return count
    }
    const { documentId } = this.input.source
    const version = versions.get(documentId)
    if (!version) return batchSize
    try {
      return detectEpisodeCount(this.docs.read(documentId, { version }).content, true) ?? batchSize
    } catch (cause) {
      if (cause instanceof DocumentError && (cause.code === 'HUA_DOC_NOT_FOUND' || cause.code === 'HUA_DOC_VERSION_NOT_FOUND')) return batchSize
      throw cause
    }
  }

  private summary(valid: ReadonlySet<Slot>): ScriptSummary {
    return {
      id: this.id, methodId: this.method.id, scope: { ...this.method.scope }, title: this.input.title,
      archived: this.archived, excerpt: this.excerpt,
      episodeCount: this.input.episodes.length || null,
      revision: this.revision, updatedAt: this.updatedAt, progress: { completed: valid.size, total: this.slots.length + Number(!!this.pendingStage()) },
    }
  }

  /** @returns 不含方法指令和稿件正文的列表项。 */
  listItem(): ScriptSummary {
    return this.summary(this.inspect().completed)
  }

  /**
   * @param focus - 选中的位置，默认显示活动运行或下一处未完成的稿件。
   * @returns 按当前 DOC 版本计算的独立视图。
   */
  view(focus?: Position): ScriptView {
    const characters = (position?: Position) => {
      const selected = position && this.selectedCharacters(position)
      return this.cast.cards.map(item => ({
        ...characterProfile(item), edited: item.edited, sources: item.sources, differences: item.differences,
        selected: selected?.has(item.id) ?? false,
      }))
    }
    const status = this.inspect()
    const { valid, completed, changes, versions, blocked, titles } = status
    const gate = this.pendingStage()
    const affectedDrafts = this.affectedDrafts(status)
    const pending = new Set(this.pendingSync)
    const pendingSync = affectedDrafts.filter(item => pending.has(item.checkpointId)).map(item => item.checkpointId)
    const shared = {
      ...(affectedDrafts.length && { affectedDrafts }),
      ...(pendingSync.length && { pendingSync }),
      ...(this.cast.jobs.length && { characterSync: this.cast.jobs.map(({ checkpointId, documentId, version, state, reason }) =>
        ({ checkpointId, documentId, version, state, ...(reason && { reason }) })) }),
      ...this.summary(completed), method: this.method, source: this.input.source, episodes: this.input.episodes, episodeKeys: this.episodeKeys,
      ...(this.creativeNotes && { creativeNotes: this.creativeNotes }),
      activeRun: this.active?.view ?? null,
      ...(this.autoWrite && { autoWrite: this.autoWrite }),
    }
    if (!this.slots.length && gate?.episodic) {
      const first = gate.steps[0]
      if (!first) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
      const position = { stageId: gate.id, stepId: first.id, episode: null }
      if (focus && !samePosition(position, focus)) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
      return structuredClone({
        ...shared, characters: characters(), focus: position, suggestedEpisodeCount: this.suggestion(versions, gate.episodic.batchSize),
        stages: [], checkpoints: [], previousDrafts: [], following: null, waiting: [], changes: [], actions: [], finalDrafts: [],
        supplements: this.supplements.map(item => ({
          documentId: item.documentId, title: item.title, version: versions.get(item.documentId) ?? 0, selected: false,
        })),
      })
    }
    const currentAuto = this.autoWrite
    const autoPosition = currentAuto && this.slots.some(s => samePosition(s.position, currentAuto.position))
      ? currentAuto.position
      : undefined
    const selected = focus ?? this.active?.view.position ?? autoPosition
    const slot = selected ? locate(this.slots, selected) : nextSlot(this.slots, valid)
      ?? (gate ? this.slots.at(-1) : this.slots.find(s => s.position.stepId === this.method.delivery.stepId))
    if (!slot) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
    const edited = ({ history }: Slot) => {
      const last = history.at(-1)
      return last !== undefined && versions.get(last.documentId) !== last.version
    }
    const waiting = slot.required.filter(s => !completed.has(s)).map(s => s.position)
    const actions: PlaybookAction[] = []
    const autoWriting = this.autoWrite?.state === 'running'
    if (!autoWriting && valid.has(slot) && slot.position.stepId === this.method.delivery.stepId) actions.push('handoff')
    let differences = changes.get(slot) ?? []
    if (this.active && locate(this.slots, this.active.view.position) === slot) {
      const { view: { state }, quote } = this.active
      if (state === 'running') actions.push('cancel')
      if (state === 'running' || state === 'unknown') actions.push('reconcile')
      if (!autoWriting && state === 'awaiting_checkpoint') {
        // 重写时，待审候选和上次采纳稿可能使用不同版本的原文。
        if (!blocked.has(slot)) {
          differences = this.quoteChanges(slot, quote, status)
          if (!waiting.length && !differences.length) actions.push('adopt')
        }
        actions.push('reject')
      }
    } else if (!this.active && !autoWriting && !waiting.length && !blocked.has(slot)) {
      actions.push(edited(slot) ? 'amend' : 'estimate')
    }
    const stages = progression(this.slots, valid, changes, slot.position.episode, completed)
    const savedDraft = slot.history.at(-1)
    const canKeep = savedDraft && actions.includes('estimate') && differences.length
      && !(savedDraft.kind === 'reopen' && savedDraft.mode === 'redo')
    const reviewing = actions.includes('reject') && !blocked.has(slot) && !waiting.length
    const missingMaterial = this.supplements.some(item => this.selected(item, slot.position) && !versions.has(item.documentId))
    const preview = !missingMaterial && (actions.includes('estimate') || actions.includes('amend') || reviewing)
      ? this.materials(slot, status).map(ref => ({
        ...ref, title: this.supplements.find(item => item.documentId === ref.documentId)?.title
          ?? titles.get(ref.documentId) ?? ref.documentId,
      })) : undefined
    const referenceKey = preview && this.referenceKey(slot, preview)
    const shown = new Set(stages.flatMap(stage => stage.steps.map(step => step.position)))
    const deliveries = new Set(this.method.stages.map(stage => stage.steps.at(-1)?.id))
    const previousDrafts = []
    for (const { position, history } of this.slots) {
      if (position === slot.position) break
      const saved = history.at(-1)
      if (!saved) continue
      const earlierDelivery = position.episode !== null && slot.position.episode !== null
        && position.episode < slot.position.episode && deliveries.has(position.stepId)
      if (shown.has(position) || earlierDelivery) previousDrafts.push({ position, ...basis(saved) })
    }
    return structuredClone({
      ...shared, characters: characters(slot.position),
      ...(gate?.episodic && !this.active && slot === this.slots.at(-1) && valid.size === this.slots.length
        && { suggestedEpisodeCount: this.suggestion(versions, gate.episodic.batchSize) }),
      supplements: this.supplements.map(item => ({
        documentId: item.documentId, title: item.title, version: versions.get(item.documentId) ?? 0,
        selected: this.selected(item, slot.position),
      })),
      stages, previousDrafts, focus: slot.position,
      ...(canKeep && { keepChanges: canonicalDigest(differences) }),
      ...(preview && referenceKey && { references: preview, referenceKey,
        ...(reviewing && this.active?.notes?.referenceKey && { referencesConfirmed: this.active.notes.referenceKey === referenceKey }),
      }),
      following: followingStep(this.slots, slot, completed, next => !blocked.has(next) && !edited(next)),
      finalDrafts: this.slots.filter(item => valid.has(item) && item.position.stageId === this.method.delivery.stageId
        && item.position.stepId === this.method.delivery.stepId).map(item => ({ ...basis(latest(item)), episode: item.position.episode })),
      checkpoints: slot.history, waiting,
      changes: differences, actions,
    })
  }

  private quoteChanges(slot: Slot, quote: Pick<Quote, 'materials' | 'target'>, { versions, changes }: ReturnType<ScriptState['inspect']>): BasisChange[] {
    const { materials, target } = quote
    const refs: (BasisRef & { position: Position | null })[] = materials.map(ref =>
      ref.position && ref.pendingVersion ? { ...ref, version: ref.pendingVersion } : ref)
    if (target.kind === 'save') {
      refs.push({ documentId: target.documentId, version: target.expectedVersion, position: slot.position })
    }
    const indirect = materials.flatMap(ref => {
      if (!ref.position) return []
      const current = changes.get(locate(this.slots, ref.position)) ?? []
      if (ref.upstreamKey === (current.length ? canonicalDigest(current) : undefined)) return []
      return current.length ? current : [{ ...basis(ref), position: ref.position, currentVersion: ref.version }]
    })
    return indirect.concat(refs.flatMap(ref => {
      const currentVersion = versions.get(ref.documentId) ?? null
      return currentVersion === ref.version ? [] : [{ ...basis(ref), position: ref.position, currentVersion }]
    }))
  }

  /**
   * @param slot - 已占用的位置。
   * @param quote - 本次派发或采纳使用的报价。
   */
  checkQuote(slot: Slot, quote: Pick<Quote, 'materials' | 'target'>): void {
    const status = this.inspect()
    const { completed, blocked } = status
    const changes = this.quoteChanges(slot, quote, status)
    if (blocked.has(slot) || changes.length || slot.required.some(input => !completed.has(input))) {
      throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position], changes })
    }
  }

  /**
   * @param slot - 本次准备生成或手改的位置。
   * @param sync - 是否记录本次批量更新核对的间接依据。
   * @returns 已复核的输入及其上游检查点。
   */
  materials(slot: Slot, { completed, changes, versions } = this.inspect(), sync = false): Material[] {
    const waiting = slot.required.filter(s => !completed.has(s))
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
    for (const item of this.supplements) {
      if (!this.selected(item, slot.position)) continue
      const version = versions.get(item.documentId)
      if (!version) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
      inputs.push({ documentId: item.documentId, version, position: null })
    }
    const upstream: Material[] = []
    const selected = new Set(slot.inputs)
    const episode = slot.position.episode
    // 跨集参考只选择已有的有效成果，不作为进入本步的条件。
    if (episode !== null) {
      for (const ref of slot.definition.context) {
        if (ref.kind !== 'continuity' && ref.kind !== 'follows_delivery') continue
        if (ref.stageId === undefined || (ref.kind === 'follows_delivery' && !ref.after)) continue
        const final = this.method.stages.find(stage => stage.id === ref.stageId)?.steps.at(-1)
        const nearby = this.slots.filter(item => {
          const number = item.position.episode
          if (item.definition !== final || number === null || !completed.has(item)) return false
          if (ref.kind === 'follows_delivery') return number > episode && number <= episode + (ref.after ?? 0)
          return number < episode && (ref.stageId !== slot.position.stageId || number >= episode - ref.count)
        })
        for (const item of ref.kind === 'continuity' ? nearby.slice(-ref.count) : nearby) selected.add(item)
      }
    }
    for (const item of selected) {
      const cp = latest(item)
      const head = versions.get(cp.documentId)
      const upstreamChanges = changes.get(item)
      const reviewed = sync && upstreamChanges?.filter(diff => diff.documentId !== cp.documentId)
      upstream.push({ ...basis(cp), position: item.position, checkpointId: cp.id,
        ...(upstreamChanges?.length && { upstreamKey: canonicalDigest(upstreamChanges) }),
        ...(reviewed && reviewed.length && { reviewed: reviewed.map(({ documentId, currentVersion }) => ({ documentId, version: currentVersion })) }),
        ...(head && head !== cp.version && { pendingVersion: head }) })
    }
    inputs.push(...stableReferenceOrder(upstream))
    return inputs
  }

  private referenceKey(slot: Slot, materials: readonly Material[]) {
    return canonicalDigest([this.id, this.revision, slot.position, materials.map(({ documentId, version, ...ref }) =>
      [documentId, version, ref.position && ref.pendingVersion, ref.position && ref.upstreamKey])])
  }

  private reference({ documentId, position }: Material) {
    if (!position) return { title: this.supplement(documentId).title }
    const index = this.method.stages.findIndex(item => item.id === position.stageId)
    const stage = this.method.stages[index]
    if (!stage) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
    const { definition } = locate(this.slots, position)
    return {
      title: stage.steps.at(-1) === definition ? stage.deliverable ?? definition.title : definition.title,
      stageNumber: index + 1, stage: stage.title,
      ...(position.episode !== null && { episode: position.episode }),
    }
  }

  /** @param position - 实际派发或连写估价的位置。
   * @returns 作者备注和当前步骤选中的最新人物文字。
   */
  writingNotes(position: Position): string {
    const selected = this.selectedCharacters(position)
    const characters = this.cast.cards.filter(item => selected.has(item.id)).map(characterProfile)
    const label = this.method.language === 'en' ? 'Character references' : '人物参考'
    return [this.creativeNotes, characters.length && label + '\n' + JSON.stringify(characters)].filter(Boolean).join('\n\n')
  }

  /**
   * @param slot - 待写作的位置。
   * @param authorRequest - 仅随本次请求发送的要求。
   * @param candidate - 修改时使用待审稿，重写时传 null 跳过已采纳稿。
   * @param opening - 继续写作的断点正文。
   * @param referenceKey - 明确沿用预览中的采用稿，另有工作稿时必传。
   * @param syncDrafts - 按方法顺序勾选的检查点，每次只更新首份。
   * @returns 单步链意图与工作台独立保留的追溯信息。
   */
  prepare(slot: Slot, authorRequest?: string, candidate?: Revision | null, opening?: WrittenOpening, referenceKey?: string, syncDrafts?: Step['syncDrafts']) {
    const status = this.inspect()
    if (status.blocked.has(slot)) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
    const materials = this.materials(slot, status, !!syncDrafts)
    const pending = materials.some(ref => ref.position && ref.pendingVersion)
    if ((pending || referenceKey !== undefined) && referenceKey !== this.referenceKey(slot, materials)) {
      throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position] })
    }
    const saved = slot.history.at(-1)
    if (saved && status.versions.get(saved.documentId) !== saved.version) {
      const currentVersion = status.versions.get(saved.documentId) ?? null
      throw new PlaybookError('HUA_PLY_STALE_INPUT', {
        positions: [slot.position],
        changes: [{ ...basis(saved), position: slot.position, currentVersion }],
      })
    }
    const source = materials.find(ref => ref.documentId === this.input.source.documentId)
    const references = materials.filter(ref => ref !== source)
    const continuity = references.map(basis)
    const stage = this.method.stages.find(item => item.id === slot.position.stageId)
    if (!stage) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
    const { definition, position } = slot
    const guidance = stepGuidance(this.method, stage, definition)
    const current = candidate !== undefined ? candidate : saved
      ? currentRevision(slot.history, ref => this.docs.read(ref.documentId, { version: ref.version }).content, this.adopted, authorRequest)
      : undefined
    let instruction = definition.instruction
    if (syncDrafts) {
      const ids = new Set(syncDrafts)
      const selected = this.affectedDrafts(status).filter(item => ids.has(item.checkpointId))
      const first = selected[0]
      if (!first || first.blocked || saved?.id !== first.checkpointId || selected.length !== syncDrafts.length
        || selected.some((item, i) => item.checkpointId !== syncDrafts[i])) {
        throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [position] })
      }
      instruction = syncInstruction(instruction, first, this.method.language, this.docs)
    }
    const creativeNotes = this.writingNotes(position)
    const intent: ChainRequest<'screenplay'>['intent'] = {
      instruction,
      ...(creativeNotes && { creativeNotes }),
      ...(authorRequest !== undefined && { authorRequest }),
      ...((this.method.formatVersion === 2 || current || opening || pending) && {
        step: {
          ...guidance, episode: position.episode,
          work: {
            title: this.input.title,
            ...(this.input.episodes.length > 0 && { episodeCount: this.input.episodes.length }),
          },
          references: references.map(ref => this.reference(ref)),
          ...(pending && { referenceHeads: references.map(ref => ref.position ? ref.pendingVersion ?? ref.version : ref.version) }),
          ...(current && { current }),
          ...(opening && { written: {
            ...opening, requests: opening.requests.filter(item => !current?.previousRequests.includes(item)),
          } }),
        },
      }),
      target: saved
        ? { kind: 'save', documentId: saved.documentId, expectedVersion: saved.version }
        : { kind: 'create', title: [this.input.title, position.episode, guidance.result].filter(Boolean).join(' ') },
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
   * @param reopen - 从历史稿件继续或重做时记录来源。
   * @returns 已追加的检查点。
   */
  append(slot: Slot, ref: BasisRef, inputs: Checkpoint['inputs'], runId?: RunId, reopen?: ReopenTarget): Checkpoint {
    const cp: Checkpoint = {
      id: brandString<CheckpointId>(uuidv7()), position: slot.position, seq: (slot.history.at(-1)?.seq ?? 0) + 1,
      parentId: slot.history.at(-1)?.id ?? null, ...basis(ref),
      inputs: inputs.map(input => input.position
        ? { ...basis(input), position: input.position, checkpointId: input.checkpointId,
          ...(input.reviewed && { reviewed: input.reviewed }) } : input),
      ...(reopen ? { kind: 'reopen', mode: reopen.mode, sourceId: reopen.checkpointId } as const
        : runId ? { kind: 'adopt', runId } as const : { kind: 'amend' } as const),
    }
    collectCharacters(this.cast, cp, this.docs, this.characterOrigin(), this.autoWrite?.state === 'running')
    return this.record(slot, cp)
  }

  private record(slot: Slot, cp: Checkpoint): Checkpoint {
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
    if (step.keepChanges !== undefined) {
      this.check(step.expectedRevision)
      const changes = status.changes.get(slot)
      if (prior.version !== draft.version || doc.version !== draft.version || !changes?.length
        || (prior.kind === 'reopen' && prior.mode === 'redo') || canonicalDigest(changes) !== step.keepChanges) {
        throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position] })
      }
      // 只记录依据确认，不触发新稿的后续处理。
      return this.record(slot, {
        id: brandString<CheckpointId>(uuidv7()), position: slot.position, seq: prior.seq + 1, parentId: prior.id,
        ...basis(prior), inputs: prior.inputs, kind: 'amend', keptChanges: step.keepChanges,
      })
    }
    // 手改沿用原稿实际读过的依据。作者另行同步时才改用新依据。
    const inputs = sameBasis(doc.basisRefs, prior.inputs) ? prior.inputs : this.materials(slot, status)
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
  handoff(episode: number | null): ScriptHandoff {
    const slot = locate(this.slots, { ...this.method.delivery, episode })
    const cp = latest(slot)
    const { changes, valid } = this.inspect()
    if (!valid.has(slot)) throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position], changes: changes.get(slot) ?? [] })
    return { ...basis(cp), ...(this.cast.cards.length && { characters: this.cast.cards.map(characterProfile) }) }
  }
}
