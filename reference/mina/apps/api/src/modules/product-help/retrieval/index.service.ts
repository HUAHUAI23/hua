/**
 * The vector side of help search: one active embedding space, a pending one
 * while a new model's index is built, and per-release index builds. Building
 * is the platform's own cost and runs in the background; until a build is
 * ready, search for that release is lexical.
 */
import type { AdminHelpVectorView, HelpIndexBuild, SaveHelpVectorSettings } from '@mina/contracts/modules/product-help'

import type { AuthActor } from '../../accounts/auth-context'
import { assertAdmin, assertOperator } from '../../accounts/authorization'
import { helpErrors } from '../help-errors'
import type { BuildRow, HelpRepository } from '../help.repository'
import { HelpEmbeddingRefusedError, type HelpEmbedding } from '../ports'
import type { HelpContentStore, SnapshotSection } from '../content/snapshot'

const BATCH = 16
const LEASE_MS = 10 * 60_000
const MAX_ATTEMPTS = 8
/** An embedding input this long is embedded in windows whose vectors are averaged: nothing is cut off. */
const WINDOW_CHARS = 6000

export const sectionEmbeddingText = (section: Pick<SnapshotSection, 'title' | 'headingPath' | 'body'>): string =>
  [section.title, section.headingPath.join(' › '), section.body].filter(Boolean).join('\n\n')

const windows = (text: string): string[] => {
  if (text.length <= WINDOW_CHARS) return [text]
  const parts: string[] = []
  let rest = text
  while (rest.length > WINDOW_CHARS) {
    // Break at a paragraph or line end near the window's edge when there is one.
    const cut = Math.max(rest.lastIndexOf('\n\n', WINDOW_CHARS), rest.lastIndexOf('\n', WINDOW_CHARS), Math.floor(WINDOW_CHARS * 0.6))
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim()) parts.push(rest)
  return parts
}

const mean = (vectors: readonly number[][]): number[] => {
  const result = new Array<number>(vectors[0]!.length).fill(0)
  for (const vector of vectors) vector.forEach((value, i) => { result[i]! += value / vectors.length })
  return result
}

const valid = (vector: readonly number[], dimensions: number) => vector.length === dimensions && vector.every(Number.isFinite) && vector.some(value => value !== 0)

export class HelpIndexService {
  constructor(
    private readonly repository: HelpRepository,
    private readonly store: HelpContentStore,
    private readonly embedding: HelpEmbedding,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** A release became active: its index is built for the active space, and for the pending one. */
  async releaseActivated(releaseId: string): Promise<void> {
    const settings = await this.repository.vectorSettings()
    const sections = await this.repository.sectionCount(releaseId)
    for (const spaceId of [settings?.activeSpaceId, settings?.pendingSpaceId]) {
      if (spaceId) await this.repository.queueBuild(releaseId, spaceId, sections)
    }
  }

  async view(actor: AuthActor): Promise<AdminHelpVectorView> {
    assertOperator(actor)
    const [settings, active, platformEnabled] = await Promise.all([
      this.repository.vectorSettings(), this.repository.active(), this.embedding.platformEnabled().catch(() => false),
    ])
    const spaces = await this.repository.spaces([settings?.activeSpaceId, settings?.pendingSpaceId].filter((id): id is string => Boolean(id)))
    const space = (id: string | null | undefined) => {
      const row = spaces.find(entry => entry.id === id)
      return row ? { id: row.id, model: row.model, dimensions: row.dimensions } : undefined
    }
    const builds = active ? await this.repository.builds([active.releaseId]) : []
    const activeSpace = space(settings?.activeSpaceId), pendingSpace = space(settings?.pendingSpaceId)
    return {
      ...(settings?.embeddingModel ? { embeddingModel: settings.embeddingModel } : {}),
      ...(settings?.dimensions ? { dimensions: settings.dimensions } : {}),
      revision: settings?.revision ?? 0,
      ...(activeSpace ? { activeSpace } : {}),
      ...(pendingSpace ? { pendingSpace } : {}),
      builds: builds.map(build => this.buildView(build, spaces)),
      platformEnabled,
    }
  }

  async embeddingModels(actor: AuthActor): Promise<string[]> {
    assertAdmin(actor)
    return this.embedding.models()
  }

  /**
   * A new model or size gets a new space, built before it takes over; clearing the model turns
   * vector search off at once (the indexes stay for when it comes back).
   */
  async save(actor: AuthActor, input: SaveHelpVectorSettings): Promise<AdminHelpVectorView> {
    assertAdmin(actor)
    const current = await this.repository.vectorSettings()
    if ((current?.revision ?? 0) !== input.expectedRevision) throw helpErrors.staleEdit()
    if (!input.embeddingModel || !input.dimensions) {
      if (!await this.repository.saveVectorSettings({ embeddingModel: null, dimensions: null, pendingSpaceId: null, activeSpaceId: null, expectedRevision: input.expectedRevision })) throw helpErrors.staleEdit()
      return this.view(actor)
    }
    if (!await this.embedding.serves(input.embeddingModel)) throw helpErrors.embeddingModelUnavailable()
    const space = await this.repository.ensureSpace(`help_space_${crypto.randomUUID().replaceAll('-', '')}`, input.embeddingModel, input.dimensions)
    const activeSpaceId = current?.activeSpaceId ?? null
    const pendingSpaceId = space.id === activeSpaceId ? null : space.id
    if (!await this.repository.saveVectorSettings({
      embeddingModel: input.embeddingModel, dimensions: input.dimensions, pendingSpaceId, expectedRevision: input.expectedRevision,
    })) throw helpErrors.staleEdit()
    const active = await this.repository.active()
    if (pendingSpaceId && active) {
      await this.repository.queueBuild(active.releaseId, pendingSpaceId, await this.repository.sectionCount(active.releaseId))
      await this.promoteIfReady(active.releaseId, pendingSpaceId)
    }
    return this.view(actor)
  }

  async retry(actor: AuthActor, releaseId: string, spaceId: string): Promise<AdminHelpVectorView> {
    assertOperator(actor)
    const build = await this.repository.build(releaseId, spaceId)
    if (!build) throw helpErrors.notFound()
    if (build.status === 'failed') await this.repository.updateBuild(releaseId, spaceId, { status: 'queued', attempts: 0, nextRetryAt: null, lastErrorCode: null })
    return this.view(actor)
  }

  /** One scheduler step: builds at most one due index. Returns whether there was work. */
  async advance(signal: AbortSignal = new AbortController().signal): Promise<boolean> {
    const build = await this.repository.claimBuild(this.now(), LEASE_MS, MAX_ATTEMPTS)
    if (!build) return false
    try {
      await this.run(build, signal)
    } catch (error) {
      const code = error instanceof HelpEmbeddingRefusedError ? `HELP_EMBEDDING_${error.reason.toUpperCase()}` : 'HELP_INDEX_BUILD_FAILED'
      const backoffMs = Math.min(6 * 3_600_000, 60_000 * 2 ** Math.max(0, build.attempts))
      await this.repository.updateBuild(build.releaseId, build.spaceId, {
        status: 'failed', lastErrorCode: code, leaseUntil: null, nextRetryAt: new Date(this.now().getTime() + backoffMs),
      })
    }
    return true
  }

  private async run(build: BuildRow, signal: AbortSignal): Promise<void> {
    const [space] = await this.repository.spaces([build.spaceId])
    if (!space) throw new Error('The embedding space is gone.')
    const content = await this.store.release(build.releaseId)
    const sections = [...content.sections.values()]
    const hashes = [...new Set(sections.map(section => section.contentHash))]
    const existing = await this.repository.embeddings(space.id, hashes)
    const missing = sections.filter((section, index) => !existing.has(section.contentHash)
      && sections.findIndex(other => other.contentHash === section.contentHash) === index)
    let embedded = hashes.length - missing.length
    await this.repository.updateBuild(build.releaseId, build.spaceId, { sections: hashes.length, embedded })
    // Each section's windows are embedded together; a batch holds whole sections only.
    let batch: { hash: string; texts: string[] }[] = []
    const flush = async () => {
      if (!batch.length) return
      const texts = batch.flatMap(entry => entry.texts)
      const { vectors } = await this.embedding.embed({ texts, model: space.model, dimensions: space.dimensions, signal })
      if (vectors.length !== texts.length || !vectors.every(vector => valid(vector, space.dimensions))) throw new HelpEmbeddingRefusedError('embedding_failed')
      let offset = 0
      const rows = batch.map(entry => {
        const own = vectors.slice(offset, offset + entry.texts.length)
        offset += entry.texts.length
        return { hash: entry.hash, vector: own.length === 1 ? own[0]! : mean(own) }
      })
      await this.repository.insertEmbeddings(space.id, rows)
      embedded += rows.length
      await this.repository.updateBuild(build.releaseId, build.spaceId, { embedded, leaseUntil: new Date(this.now().getTime() + LEASE_MS) })
      batch = []
    }
    for (const section of missing) {
      signal.throwIfAborted()
      const texts = windows(sectionEmbeddingText(section))
      if (batch.reduce((n, entry) => n + entry.texts.length, 0) + texts.length > BATCH) await flush()
      batch.push({ hash: section.contentHash, texts })
    }
    await flush()
    await this.repository.updateBuild(build.releaseId, build.spaceId, { status: 'ready', embedded, leaseUntil: null, nextRetryAt: null, lastErrorCode: null })
    await this.promoteIfReady(build.releaseId, build.spaceId)
  }

  private async promoteIfReady(releaseId: string, spaceId: string): Promise<void> {
    const [settings, active, build] = await Promise.all([this.repository.vectorSettings(), this.repository.active(), this.repository.build(releaseId, spaceId)])
    if (settings?.pendingSpaceId === spaceId && active?.releaseId === releaseId && build?.status === 'ready') {
      await this.repository.promotePendingSpace(spaceId)
    }
  }

  private buildView(build: BuildRow, spaces: ReadonlyArray<{ id: string; model: string; dimensions: number }>): HelpIndexBuild {
    const space = spaces.find(entry => entry.id === build.spaceId)
    return {
      releaseId: build.releaseId, spaceId: build.spaceId, model: space?.model ?? '', dimensions: space?.dimensions ?? 0,
      status: build.status, attempts: build.attempts, sections: build.sections, embedded: build.embedded,
      ...(build.nextRetryAt ? { nextRetryAt: build.nextRetryAt.toISOString() } : {}),
      ...(build.lastErrorCode ? { lastErrorCode: build.lastErrorCode } : {}),
      updatedAt: build.updatedAt.toISOString(),
    }
  }
}
