import {
  COMPACTION_DETAIL_RATIO, COMPACTION_DETAIL_TOKENS, estimateTokens, FREE_CHAT_LIMITS,
  type AutoCompaction, type CarryCompression, type CarryPreview, type FreeChatLane, type LaneCarry, type LaneCompaction,
} from '@mina/contracts/modules/free-chat'
import type { MinaLocale } from '@mina/i18n'

import type { CompactionRecord, FreeChatRepository, LaneRecord, NewLane, ReferenceRecord } from '../free-chat.repository'
import {
  carryInvalid, compactionNotFound, conversationNotFound, laneNotFound, limitReached, nothingToCompact, presetNotFound, runInProgress, summaryFrozen,
} from '../free-chat-errors'
import { laneLabel, type ContextWindowResolver } from '../context/assemble'
import type { FreeChatCaches } from '../context/caches'
import { planCarry, rangesFor, referenceGroups, type CarryPlan } from '../context/carry-plan'
import { renderReferenceSummary, renderReferenceTranscript, type RenderedTurn } from '../context/render'
import { effectiveAutoCompaction } from '../context/settings'
import { isContextTurn, lastOrderOf, sumTokens, turnsFromMetas, type Turn } from '../context/turns'
import type { FreeChatNotifier } from './notifier'
import type { FreeChatRuntime } from './ports'
import type { FreeChatPresetsService } from './presets.service'
import { isSystemPresetId } from '../system-prompt-pack'
import { laneView } from './views'

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const META_LIMIT = 4_000
const RESERVED_OUTPUT_TOKENS = 16_000


export interface LaneRequest {
  presetId: string | null
  name?: string | undefined
  carry: LaneCarry
  compress?: CarryCompression | undefined
  fromMessageId?: string | undefined
}

/** A lane ready to insert plus what still has to happen once it exists. */
export interface ComposedLane {
  lane: NewLane
  /** Turns waiting for an AI summary, oldest first; empty when none was asked for. */
  compressed: Turn[]
  compressLabel: string
}

/**
 * Lanes (docs/design/free-chat/01 §3): composing their frozen carry, the AI summary they may
 * start with, switching, settings and compaction checkpoints.
 */
export class FreeChatLanesService {
  constructor(
    private readonly repository: FreeChatRepository,
    private readonly runtime: FreeChatRuntime,
    private readonly caches: FreeChatCaches,
    private readonly windows: ContextWindowResolver,
    private readonly notifier: FreeChatNotifier,
    private readonly accountSettings: (accountId: string) => Promise<AutoCompaction | undefined>,
    private readonly presets?: FreeChatPresetsService,
  ) {}

  /** Resolve a lane request against the conversation's current history. `threadId` is absent for a new conversation. */
  async compose(accountId: string, threadId: string | undefined, request: LaneRequest, locale: MinaLocale): Promise<ComposedLane> {
    const preset = request.presetId ? await (this.presets ? this.presets.findPreset(accountId, request.presetId) : this.repository.findPreset(accountId, request.presetId)) : undefined
    if (request.presetId && !preset) throw presetNotFound()
    // A lane without a preset stays unnamed; pages show it by its number in the reader's language.
    const name = (request.name ?? preset?.name ?? '').slice(0, FREE_CHAT_LIMITS.laneNameChars)
    const base = { id: createId('free_chat_lane'), name, carry: request.carry, ...(request.compress ? { compress: request.compress } : {}),
      ...(preset ? { presetId: preset.id, presetRevision: preset.revision,
        ...(isSystemPresetId(preset.id) ? { systemPreset: { presetId: preset.id, revision: preset.revision, name: preset.name, systemPrompt: preset.systemPrompt } } : {}) } : {}),
      ...(request.fromMessageId ? { createdFromMessageId: request.fromMessageId } : {}) }
    if (!threadId || request.carry.mode === 'none') {
      return { lane: { ...base, seed: [], seedTokenEstimate: 0, status: 'ready', references: [] }, compressed: [], compressLabel: '' }
    }
    const { plan, lanes, turnsByLane } = await this.plan(threadId, request.carry, request.compress, preset?.id)
    const seed = rangesFor(plan.items.filter(item => item.form === 'turns').map(item => item.turn), turnsByLane)
    const groups = referenceGroups(plan.items)
    const bodies = new Map((await this.repository.loadMessages(threadId, groups.flatMap(group => group.turns)
      .flatMap(turn => [turn.user.id, ...(turn.assistant ? [turn.assistant.id] : [])]))).map(body => [body.id, body]))
    const references: Omit<ReferenceRecord, 'laneId'>[] = plan.copiedReferences.map((reference, index) => ({ ...reference, position: index }))
    for (const group of groups) {
      const label = laneLabel(lanes.get(group.laneId)!)
      const turns: RenderedTurn[] = group.turns.flatMap(turn => {
        const user = bodies.get(turn.user.id)
        const assistant = turn.assistant ? bodies.get(turn.assistant.id) : undefined
        return user ? [{ user, ...(assistant ? { assistant } : {}) }] : []
      })
      const content = renderReferenceTranscript(label, turns, group.content, locale)
      references.push({ position: references.length, kind: 'transcript', sourceLaneId: group.laneId, sourceLabel: label, content,
        contentMode: group.content, turnCount: turns.length, omittedTurns: 0, sourceUserOrders: group.turns.map(turn => turn.userOrder),
        tokenEstimate: estimateTokens(content) })
    }
    const compressed = plan.compressed
    if (compressed.length > FREE_CHAT_LIMITS.compactionInputTurns) throw limitReached('compaction_turns', FREE_CHAT_LIMITS.compactionInputTurns)
    const seedTokens = sumTokens(plan.items.filter(item => item.form === 'turns').map(item => item.turn))
      + references.reduce((total, reference) => total + reference.tokenEstimate, 0)
    const originLabels = [...new Set(compressed.map(turn => turn.laneId))].map(id => laneLabel(lanes.get(id)!))
    return {
      lane: { ...base, seed, seedTokenEstimate: seedTokens, references, status: compressed.length ? 'preparing' : 'ready',
        ...(compressed.length ? { compressSource: rangesFor(compressed, turnsByLane) } : {}) },
      compressed,
      compressLabel: originLabels.join(locale === 'zh-Hans' ? '、' : ', ').slice(0, 300),
    }
  }

  /** Starts the AI summary a freshly created lane waits for. */
  async startSummary(accountId: string, userId: string, threadId: string, composed: ComposedLane, locale: MinaLocale): Promise<void> {
    const compress = composed.lane.compress
    if (!composed.compressed.length || !compress) return
    await this.runtime.startConversationRun(accountId, userId, threadId, {
      laneId: composed.lane.id, chainKey: 'conversation.compact', locale,
      userParts: [{ type: 'compress_request', purpose: 'lane_summary', sourceLabel: composed.compressLabel || composed.lane.name,
        turns: composed.compressed.length, detail: compress.detail, ...(compress.focus ? { focus: compress.focus } : {}) }],
      assistantParts: [{ type: 'reference_summary', text: '' }],
      ...(compress.model ? { model: compress.model } : {}),
    })
  }

  async create(accountId: string, userId: string, threadId: string, request: LaneRequest, locale: MinaLocale): Promise<FreeChatLane> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    if (conversation.laneCount >= FREE_CHAT_LIMITS.lanesPerConversation) throw limitReached('lanes', FREE_CHAT_LIMITS.lanesPerConversation)
    if (request.compress && conversation.running) throw runInProgress()
    const composed = await this.compose(accountId, threadId, request, locale)
    const record = await this.repository.createLane({ accountId, threadId, userId, lane: composed.lane, activate: true })
    await this.startSummary(accountId, userId, threadId, composed, locale)
    const view = await this.view(accountId, record)
    this.notifier.lane(accountId, threadId, view)
    this.notifier.activated(accountId, threadId, record.id)
    return view
  }

  async preview(accountId: string, threadId: string, request: Omit<LaneRequest, 'name' | 'fromMessageId'>): Promise<CarryPreview> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    const preset = request.presetId ? await (this.presets ? this.presets.findPreset(accountId, request.presetId) : this.repository.findPreset(accountId, request.presetId)) : undefined
    const window = await this.windows.windowTokens(conversation.model, { accountId })
    if (request.carry.mode === 'none') return { sources: [], turnTurns: 0, turnTokens: 0, referenceTurns: 0, referenceTokens: 0, totalTokens: 0,
      ...(window !== undefined ? { windowTokens: window } : {}) }
    const { plan, lanes } = await this.plan(threadId, request.carry, request.compress, preset?.id)
    const bySource = new Map<string, CarryPreview['sources'][number]>()
    for (const item of plan.items) {
      const lane = lanes.get(item.turn.laneId)!
      const defaultForm = (lane.presetId ?? null) === (preset?.id ?? null) ? 'turns' : 'reference'
      const entry = bySource.get(lane.id) ?? { laneId: lane.id, label: laneLabel(lane), form: item.form, defaultForm, turns: 0, tokens: 0 }
      entry.turns += 1; entry.tokens += item.turn.tokens
      bySource.set(lane.id, entry)
    }
    const turnItems = plan.items.filter(item => item.form === 'turns').map(item => item.turn)
    const referenceItems = plan.items.filter(item => item.form === 'reference').map(item => item.turn)
    const copied = plan.copiedReferences.reduce((total, reference) => total + reference.tokenEstimate, 0)
    const compressTokens = sumTokens(plan.compressed)
    const detail = request.compress?.detail ?? 'standard'
    const summaryTokens = plan.compressed.length
      ? Math.max(200, Math.min(COMPACTION_DETAIL_TOKENS[detail], Math.round(compressTokens * COMPACTION_DETAIL_RATIO[detail]))) : 0
    const turnTokens = sumTokens(turnItems)
    const referenceTokens = sumTokens(referenceItems) + copied
    return {
      sources: [...bySource.values()],
      turnTurns: turnItems.length, turnTokens,
      referenceTurns: referenceItems.length, referenceTokens,
      ...(request.compress ? { compress: { inputTurns: plan.compressed.length, inputTokens: compressTokens, keptTurns: plan.items.length, summaryTokens } } : {}),
      totalTokens: turnTokens + referenceTokens + summaryTokens,
      ...(window !== undefined ? { windowTokens: Math.max(1, window - RESERVED_OUTPUT_TOKENS) } : {}),
    }
  }

  async activate(accountId: string, threadId: string, laneId: string): Promise<void> {
    if (!await this.repository.findLane(threadId, laneId)) throw laneNotFound()
    if (!await this.repository.updateConversation(accountId, threadId, { activeLaneId: laneId })) throw conversationNotFound()
    this.notifier.activated(accountId, threadId, laneId)
  }

  async update(accountId: string, threadId: string, laneId: string, input: { name?: string | undefined; autoCompaction?: AutoCompaction | null | undefined }): Promise<FreeChatLane> {
    await this.assertConversation(accountId, threadId)
    const lane = await this.repository.updateLane(threadId, laneId, input)
    if (!lane) throw laneNotFound()
    const view = await this.view(accountId, lane)
    this.notifier.lane(accountId, threadId, view)
    return view
  }

  async carryDetail(accountId: string, threadId: string, laneId: string) {
    await this.assertConversation(accountId, threadId)
    if (!await this.repository.findLane(threadId, laneId)) throw laneNotFound()
    const references = await this.repository.listReferences([laneId])
    return { references: references.map(({ laneId: _lane, summaryMessageId: _message, contentMode: _mode, ...reference }) => reference) }
  }

  // ── The lane's starting AI summary ───────────────────────────────────

  async regenerateSummary(accountId: string, userId: string, threadId: string, laneId: string, input: { detail?: CarryCompression['detail'] | undefined; focus?: string | undefined; model?: string | undefined }, locale: MinaLocale) {
    const { lane, summary, request } = await this.summaryMessages(accountId, threadId, laneId)
    const requestPart = request.parts[0]
    if (requestPart?.type !== 'compress_request') throw nothingToCompact()
    const nextRequest = { ...requestPart, ...(input.detail ? { detail: input.detail } : {}), ...(input.focus !== undefined ? { focus: input.focus } : {}) }
    if (input.focus === '') delete nextRequest.focus
    await this.repository.setLaneStatus(threadId, lane.id, 'preparing')
    try {
      await this.runtime.requeueAssistantVersion(accountId, userId, threadId, {
        assistantMessageId: summary.id, locale, ...(input.model ? { model: input.model } : {}),
        editUser: { messageId: request.id, parts: [], appendParts: [nextRequest] },
      })
    } catch (error) {
      await this.repository.setLaneStatus(threadId, lane.id, lane.status)
      throw error
    }
    this.caches.forgetLaneReferences(lane.id)
    this.notifier.lane(accountId, threadId, await this.view(accountId, { ...lane, status: 'preparing' }))
  }

  async editSummary(accountId: string, threadId: string, laneId: string, text: string, locale: MinaLocale) {
    const { lane, summary, request } = await this.summaryMessages(accountId, threadId, laneId)
    if (lane.status === 'preparing') throw runInProgress()
    const requestPart = request.parts[0]
    const label = requestPart?.type === 'compress_request' ? requestPart.sourceLabel : lane.name
    await this.runtime.editMessageParts(accountId, threadId, summary.id, [{ type: 'reference_summary', text, edited: true }])
    const content = renderReferenceSummary(label, text, locale)
    const [existing] = (await this.repository.listReferences([lane.id])).filter(reference => reference.kind === 'summary')
    await this.repository.upsertSummaryReference({ laneId: lane.id, accountId, kind: 'summary', sourceLabel: label, summaryMessageId: summary.id,
      content, contentMode: 'both', turnCount: existing?.turnCount ?? (requestPart?.type === 'compress_request' ? requestPart.turns : 0),
      omittedTurns: 0, sourceUserOrders: existing?.sourceUserOrders ?? [], tokenEstimate: estimateTokens(content) })
    await this.repository.setLaneStatus(threadId, lane.id, 'ready')
    this.caches.forgetLaneReferences(lane.id)
    const view = await this.view(accountId, { ...lane, status: 'ready' })
    this.notifier.lane(accountId, threadId, view)
    return view
  }

  /** Give up on the summary: the turns it would have covered travel verbatim instead. */
  async skipSummary(accountId: string, threadId: string, laneId: string, locale: MinaLocale) {
    const { lane, summary } = await this.summaryMessages(accountId, threadId, laneId)
    if (lane.status === 'preparing') await this.runtime.cancelAssistantMessage(accountId, threadId, summary.id).catch(() => undefined)
    const lanes = new Map((await this.repository.listLanes(threadId)).map(item => [item.id, item]))
    const ranges = lane.compressSource ?? []
    const metas = await this.repository.listMessageMetas({ threadId, limit: META_LIMIT, lanes: ranges.map(range => ({ laneId: range.laneId, fromOrder: range.fromOrder, toOrder: range.toOrder })) })
    const turns = turnsFromMetas(metas).filter(isContextTurn)
    const turnsByLane = groupByLane(turns)
    const same = (turn: Turn) => (lanes.get(turn.laneId)?.presetId ?? null) === (lane.presetId ?? null)
    const seed = rangesFor(turns.filter(same), turnsByLane)
    const groups = referenceGroups(turns.filter(turn => !same(turn)).map(turn => ({ turn, form: 'reference' as const, content: 'both' as const })))
    const bodies = new Map((await this.repository.loadMessages(threadId, groups.flatMap(group => group.turns)
      .flatMap(turn => [turn.user.id, ...(turn.assistant ? [turn.assistant.id] : [])]))).map(body => [body.id, body]))
    const references = groups.map((group, index) => {
      const label = laneLabel(lanes.get(group.laneId)!)
      const rendered: RenderedTurn[] = group.turns.flatMap(turn => {
        const user = bodies.get(turn.user.id); const assistant = turn.assistant ? bodies.get(turn.assistant.id) : undefined
        return user ? [{ user, ...(assistant ? { assistant } : {}) }] : []
      })
      const content = renderReferenceTranscript(label, rendered, 'both', locale)
      return { position: index, kind: 'transcript' as const, sourceLaneId: group.laneId, sourceLabel: label, content, contentMode: 'both' as const,
        turnCount: rendered.length, omittedTurns: 0, sourceUserOrders: group.turns.map(turn => turn.userOrder), tokenEstimate: estimateTokens(content) }
    })
    await this.repository.replaceLaneReferences(threadId, lane.id, { references, seed, status: 'ready' })
    this.caches.forgetLaneReferences(lane.id)
    const updated = await this.repository.findLane(threadId, lane.id)
    const view = await this.view(accountId, updated ?? lane)
    this.notifier.lane(accountId, threadId, view)
    return view
  }

  // ── Rolling compaction checkpoints ───────────────────────────────────

  async listCompactions(accountId: string, threadId: string, laneId: string): Promise<LaneCompaction[]> {
    await this.assertConversation(accountId, threadId)
    return (await this.repository.listCompactions(laneId)).map(({ laneId: _lane, runId: _run, summary: _summary, ...item }) => item)
  }

  async getCompaction(accountId: string, threadId: string, laneId: string, seq: number): Promise<LaneCompaction> {
    await this.assertConversation(accountId, threadId)
    const item = await this.repository.findCompaction(laneId, seq)
    if (!item) throw compactionNotFound()
    const { laneId: _lane, runId: _run, ...rest } = item
    return rest
  }

  async editLatestCompaction(accountId: string, userId: string, threadId: string, laneId: string, summary: string): Promise<LaneCompaction> {
    await this.assertConversation(accountId, threadId)
    const [latest] = await this.repository.latestCompactions([laneId])
    if (!latest) throw compactionNotFound()
    const created = await this.repository.insertCompaction({ laneId, accountId, userId, upToOrder: latest.upToOrder, foldedTurns: latest.foldedTurns,
      summary, tokenEstimate: estimateTokens(summary), trigger: 'edit', keep: FREE_CHAT_LIMITS.compactionCheckpoints })
    await this.notifyLane(accountId, threadId, laneId)
    const { laneId: _lane, runId: _run, ...rest } = created
    return rest
  }

  async revertLatestCompaction(accountId: string, threadId: string, laneId: string): Promise<void> {
    await this.assertConversation(accountId, threadId)
    if (!await this.repository.revertLatestCompaction(laneId)) throw compactionNotFound()
    await this.notifyLane(accountId, threadId, laneId)
  }

  /** “Compress now”: fold the lane's uncompacted turns except its most recent ones, as a visible run. */
  async compactNow(accountId: string, userId: string, threadId: string, laneId: string, locale: MinaLocale): Promise<void> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    if (conversation.running) throw runInProgress()
    const lane = await this.repository.findLane(threadId, laneId)
    if (!lane) throw laneNotFound()
    const settings = effectiveAutoCompaction(lane.autoCompaction, conversation.autoCompaction, await this.accountSettings(accountId))
    const [checkpoint] = await this.repository.latestCompactions([lane.id])
    const metas = await this.repository.listMessageMetas({ threadId, limit: META_LIMIT,
      lanes: [{ laneId: lane.id }, ...lane.seed.map(range => ({ laneId: range.laneId, fromOrder: range.fromOrder, toOrder: range.toOrder }))] })
    const turns = turnsFromMetas(metas).filter(isContextTurn).filter(turn => !checkpoint || lastOrderOf(turn) > checkpoint.upToOrder)
    const fold = turns.slice(0, Math.max(0, turns.length - settings.keepRecentTurns))
    if (!fold.length) throw nothingToCompact()
    await this.runtime.startConversationRun(accountId, userId, threadId, {
      laneId, chainKey: 'conversation.compact', locale,
      userParts: [{ type: 'compress_request', purpose: 'manual', sourceLabel: laneLabel(lane), turns: fold.length, detail: settings.detail,
        upToOrder: lastOrderOf(fold.at(-1)!) }],
      assistantParts: [{ type: 'reference_summary', text: '' }],
      ...(settings.model ? { model: settings.model } : {}),
    })
  }

  // ── Views ────────────────────────────────────────────────────────────

  async views(accountId: string, lanes: readonly LaneRecord[]): Promise<FreeChatLane[]> {
    const ids = lanes.map(lane => lane.id)
    const [references, compactions] = await Promise.all([this.repository.listReferences(ids), this.repository.latestCompactions(ids)])
    return Promise.all(lanes.map(lane => this.view(accountId, lane, references.filter(reference => reference.laneId === lane.id),
      compactions.find(compaction => compaction.laneId === lane.id))))
  }

  async view(accountId: string, lane: LaneRecord, references?: ReferenceRecord[], compaction?: CompactionRecord): Promise<FreeChatLane> {
    const [preset, revision, refs, latest] = await Promise.all([
      lane.presetId ? (isSystemPresetId(lane.presetId) && this.presets ? this.presets.findPreset(accountId, lane.presetId) : this.repository.findPreset(accountId, lane.presetId, { includeDeleted: true })) : undefined,
      lane.systemPreset ?? (lane.presetId && lane.presetRevision ? this.caches.presetRevision(lane.presetId, lane.presetRevision) : undefined),
      references ? references : this.repository.listReferences([lane.id]),
      compaction !== undefined || references ? compaction : this.repository.latestCompactions([lane.id]).then(items => items[0]),
    ])
    return laneView(lane, { references: refs, ...(preset ? { preset } : {}), ...(revision ? { revision } : {}), ...(latest ? { compaction: latest } : {}) })
  }

  private async plan(threadId: string, carry: LaneCarry, compress: CarryCompression | undefined, presetId: string | undefined) {
    const lanes = new Map((await this.repository.listLanes(threadId)).map(lane => [lane.id, lane]))
    const involved = new Set<string>()
    if (carry.mode === 'inherit' || carry.mode === 'recent') {
      const source = lanes.get(carry.sourceLaneId)
      if (!source) throw carryInvalid()
      involved.add(source.id)
      for (const range of source.seed) involved.add(range.laneId)
    } else if (carry.mode === 'custom') {
      for (const source of carry.sources) {
        if (!lanes.has(source.laneId)) throw carryInvalid()
        involved.add(source.laneId)
      }
    }
    const metas = involved.size ? await this.repository.listMessageMetas({ threadId, limit: META_LIMIT, lanes: [...involved].map(laneId => ({ laneId })) }) : []
    const turnsByLane = groupByLane(turnsFromMetas(metas).filter(isContextTurn))
    const referencesByLane = new Map<string, ReferenceRecord[]>()
    if (carry.mode === 'inherit') referencesByLane.set(carry.sourceLaneId, await this.repository.listReferences([carry.sourceLaneId]))
    const plan: CarryPlan = planCarry({ carry, ...(compress ? { compress } : {}), ...(presetId ? { presetId } : {}), lanes, turnsByLane, referencesByLane })
    return { plan, lanes, turnsByLane }
  }

  private async summaryMessages(accountId: string, threadId: string, laneId: string) {
    await this.assertConversation(accountId, threadId)
    const lane = await this.repository.findLane(threadId, laneId)
    if (!lane) throw laneNotFound()
    const [summaryReference] = (await this.repository.listReferences([laneId])).filter(reference => reference.kind === 'summary')
    const own = await this.repository.listMessageMetas({ threadId, limit: 4, lanes: [{ laneId }] })
    const ordered = [...own].sort((left, right) => left.orderIndex - right.orderIndex)
    const request = ordered.find(meta => meta.firstPartType === 'compress_request')
    const summaryMeta = summaryReference?.summaryMessageId ? ordered.find(meta => meta.id === summaryReference.summaryMessageId)
      : ordered.find(meta => meta.firstPartType === 'reference_summary')
    // The summary is part of the lane's frozen start: once the lane has spoken it stays.
    if (ordered.some(meta => meta.role === 'user' && meta.firstPartType !== 'compress_request')) throw summaryFrozen()
    if (!request || !summaryMeta || !lane.compress) throw nothingToCompact()
    const [requestBody] = await this.repository.loadMessages(threadId, [request.id])
    return { lane, summary: summaryMeta, request: requestBody! }
  }

  /** Tells open pages a lane changed (a checkpoint landed, a summary settled). */
  async notifyLane(accountId: string, threadId: string, laneId: string) {
    const lane = await this.repository.findLane(threadId, laneId)
    if (lane) this.notifier.lane(accountId, threadId, await this.view(accountId, lane))
  }

  private async assertConversation(accountId: string, threadId: string) {
    if (!await this.repository.findConversation(accountId, threadId)) throw conversationNotFound()
  }
}

export const groupByLane = (turns: readonly Turn[]): Map<string, Turn[]> => {
  const byLane = new Map<string, Turn[]>()
  for (const turn of turns) byLane.set(turn.laneId, [...byLane.get(turn.laneId) ?? [], turn])
  return byLane
}
