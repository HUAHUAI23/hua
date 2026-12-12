/**
 * Search over one content snapshot. Lexical search always works; vector
 * search joins in when the platform's embedding is available, paid for and
 * indexed. When it is not, the turn is lexical and says why — that reason is
 * a fact the agent is told, never an error the person sees.
 */
import type { HelpArea, HelpLocale, HelpRetrieval } from '@mina/contracts/modules/product-help'

import { cosine, fuse, rankWithArea, type RankableSection } from '../domain/ranking'
import type { HelpRepository } from '../help.repository'
import { HelpEmbeddingRefusedError, type HelpEmbedding } from '../ports'
import type { HelpContentSnapshot, SnapshotSection } from '../content/snapshot'

export interface HelpSearchRequest {
  query: string
  locale: HelpLocale
  area?: HelpArea | undefined
  limit?: number
  /** Who pays for the query's embedding, in credits. */
  payer?: { accountId: string; callId: () => string } | undefined
  signal: AbortSignal
}

export interface HelpSearchResult {
  sections: SnapshotSection[]
  retrieval: HelpRetrieval
  /** Credits the query embedding cost, when there was one. */
  chargedCredits?: number
}

/** Query embeddings get a short leash: a slow vector service must not hold up the answer. */
const QUERY_TIMEOUT_MS = 8_000
const BACKOFF_START_MS = 60_000
const BACKOFF_MAX_MS = 10 * 60_000

type VectorIndex = { spaceId: string; model: string; dimensions: number; vectors: Map<string, number[]> }

export class HelpRetriever {
  readonly #indexes = new Map<string, Promise<VectorIndex | undefined>>()
  readonly #backoff = new Map<string, { until: number; delay: number }>()

  constructor(
    private readonly repository: HelpRepository,
    private readonly embedding: HelpEmbedding,
    private readonly recordCall?: (call: { id: string; accountId: string; model: string; inputTokens?: number | undefined; chargedCredits?: number | undefined; errorCode?: string; startedAt: Date }) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  async search(content: HelpContentSnapshot, request: HelpSearchRequest): Promise<HelpSearchResult> {
    const limit = request.limit ?? 6
    const lexical = content.lexical.score(request.query, request.locale)
    const vector = await this.vectorScores(content, request)
    const scores = vector.scores ? fuse([lexical, vector.scores]) : lexical
    const rankable = new Map<string, RankableSection>([...content.sections].map(([id, section]) => [id, { ...section, id }]))
    const ids = rankWithArea(scores, rankable, request.area).slice(0, limit)
    return {
      sections: ids.map(id => content.sections.get(id)!),
      retrieval: vector.scores ? { mode: 'hybrid' } : { mode: 'lexical', ...(vector.reason ? { reason: vector.reason } : {}) },
      ...(vector.chargedCredits !== undefined ? { chargedCredits: vector.chargedCredits } : {}),
    }
  }

  /** How this snapshot would be searched right now, without spending anything. */
  async health(content: HelpContentSnapshot): Promise<HelpRetrieval> {
    const index = content.releaseId ? await this.index(content.releaseId).catch(() => undefined) : undefined
    const reason = await this.unavailable(content, index)
    return reason ? { mode: 'lexical', reason } : { mode: 'hybrid' }
  }

  private async unavailable(content: HelpContentSnapshot, index: VectorIndex | undefined): Promise<HelpRetrieval['reason'] | undefined> {
    if (!await this.embedding.platformEnabled().catch(() => false)) return 'platform_off'
    const settings = await this.repository.vectorSettings()
    if (!settings?.activeSpaceId || !settings.embeddingModel) return 'not_configured'
    if (!content.releaseId || !index || index.spaceId !== settings.activeSpaceId) return 'index_building'
    const backoff = this.#backoff.get(index.spaceId)
    if (backoff && backoff.until > this.now()) return 'backing_off'
    return undefined
  }

  private async vectorScores(content: HelpContentSnapshot, request: HelpSearchRequest): Promise<{ scores?: Map<string, number>; reason?: HelpRetrieval['reason']; chargedCredits?: number }> {
    const index = content.releaseId ? await this.index(content.releaseId).catch(() => undefined) : undefined
    const reason = await this.unavailable(content, index)
    if (reason) return { reason }
    if (!request.payer) return { reason: 'insufficient_credits' }
    const callId = request.payer.callId()
    const startedAt = new Date(this.now())
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(QUERY_TIMEOUT_MS)])
      const result = await this.embedding.embed({
        texts: [request.query], model: index!.model, dimensions: index!.dimensions, signal,
        payer: { accountId: request.payer.accountId, callId },
      })
      const query = result.vectors[0]
      await this.recordCall?.({ id: callId, accountId: request.payer.accountId, model: index!.model, inputTokens: result.inputTokens, chargedCredits: result.chargedCredits, startedAt }).catch(() => undefined)
      if (!query || query.length !== index!.dimensions) throw new HelpEmbeddingRefusedError('embedding_failed')
      this.#backoff.delete(index!.spaceId)
      const scores = new Map<string, number>()
      for (const [id, section] of content.sections) {
        if (section.locale !== request.locale) continue
        const vector = index!.vectors.get(section.contentHash)
        if (vector) scores.set(id, cosine(query, vector))
      }
      return { scores, ...(result.chargedCredits !== undefined ? { chargedCredits: result.chargedCredits } : {}) }
    } catch (error) {
      request.signal.throwIfAborted()
      const refusal = error instanceof HelpEmbeddingRefusedError ? error.reason : 'embedding_failed'
      // Refusals about the person (credits) or configuration are not the vector service failing.
      if (refusal === 'embedding_failed') {
        const previous = this.#backoff.get(index!.spaceId)
        const delay = previous ? Math.min(BACKOFF_MAX_MS, previous.delay * 2) : BACKOFF_START_MS
        this.#backoff.set(index!.spaceId, { until: this.now() + delay, delay })
      }
      await this.recordCall?.({ id: callId, accountId: request.payer.accountId, model: index!.model, errorCode: `HELP_EMBEDDING_${refusal.toUpperCase()}`, startedAt }).catch(() => undefined)
      return { reason: refusal }
    }
  }

  /** The vectors of one release in the active space, once its build is ready; cached per release and space. */
  private async index(releaseId: string): Promise<VectorIndex | undefined> {
    const settings = await this.repository.vectorSettings()
    const spaceId = settings?.activeSpaceId
    if (!spaceId) return undefined
    const key = `${releaseId}\u0000${spaceId}`
    let loading = this.#indexes.get(key)
    if (!loading) {
      loading = (async () => {
        const build = await this.repository.build(releaseId, spaceId)
        if (build?.status !== 'ready') return undefined
        const [space] = await this.repository.spaces([spaceId])
        if (!space) return undefined
        const sections = await this.repository.sections(releaseId)
        const vectors = await this.repository.embeddings(spaceId, [...new Set(sections.map(section => section.contentHash))])
        return { spaceId, model: space.model, dimensions: space.dimensions, vectors }
      })()
      // Not ready yet is not cached: the next turn looks again.
      void loading.then(index => { if (!index) this.#indexes.delete(key) }, () => this.#indexes.delete(key))
      if (this.#indexes.size >= 8) this.#indexes.delete(this.#indexes.keys().next().value!)
      this.#indexes.set(key, loading)
    }
    return loading
  }
}
