/** Platform-wide defaults for prompt and method packs, layered over their compiled sources. */
import type {
  PlatformPackKind,
  PlatformPackStatus,
} from '@mina/contracts/modules/admin'

import { FreeChatPackExportSchema, type FreeChatPackExport } from '@mina/contracts/modules/free-chat'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin, assertOperator } from '../accounts/authorization'
import type { PlatformDefaultPackRecord, PlatformPacksRepository } from './platform-packs.repository'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/** One prompt module as a promoted default stores it. */
export interface StoredPromptModule {
  content: string
  isEnabled: boolean
  name: string
}

/** Promoted agent modules, by locale then by chain. */
export type AgentPromptOverrides = Record<string, Record<string, StoredPromptModule[]>>

export interface AgentPackSnapshot {
  /** Modules keyed by locale, then by chain, in the order they apply. */
  byLocale: Record<string, Record<string, StoredPromptModule[]>>
  name: string
}

export interface ScriptPackSnapshot {
  byLocale: Record<string, { modules: unknown[]; stageOrder: number[]; stages: unknown[] }>
  name: string
}

/** Reads one of the admin's own packages as a promotable snapshot. */
export interface PlatformPackSources {
  freeChat?: { snapshot(accountId: string, packId: string): Promise<FreeChatPackExport | undefined> }
  agent?: { snapshot(accountId: string, packageId: string): Promise<AgentPackSnapshot | undefined> }
  script?: { snapshot(accountId: string, playbookId: string): Promise<ScriptPackSnapshot | undefined> }
}

const countModules = (snapshot: AgentPackSnapshot | ScriptPackSnapshot): number =>
  Object.values(snapshot.byLocale).reduce((total, entry) => {
    if (Array.isArray((entry as { modules?: unknown[] }).modules)) {
      return total + ((entry as { modules: unknown[] }).modules.length)
    }
    return total + Object.values(entry as Record<string, StoredPromptModule[]>)
      .reduce((sum, modules) => sum + modules.length, 0)
  }, 0)

/**
 * The platform's editable default, sitting between the compiled pack
 * sources and everyone's runs.
 *
 * Both packs resolve their system content from compiled code rather
 * than from stored rows, which is what makes this safe to add: a
 * promotion writes one platform row and changes nobody's data, and a
 * reset deletes that row to land back on the code that shipped. There
 * is no per-account system content to migrate or to overwrite.
 *
 * Runs already in flight keep what they captured — the agent freezes
 * its package for the whole run, and a script stage keeps its frozen
 * execution snapshot — so a promotion lands on work started after it.
 */
export class PlatformPacksService {
  #sources: PlatformPackSources

  constructor(
    private readonly repository: PlatformPacksRepository,
    sources: PlatformPackSources = {},
  ) {
    this.#sources = sources
  }

  /**
   * Wires the packages this can promote. Set after construction because
   * the pack services read the platform default, so they cannot all be
   * built in one pass.
   */
  useSources(sources: PlatformPackSources): void {
    this.#sources = sources
  }

  async list(actor: AuthActor): Promise<PlatformPackStatus[]> {
    assertOperator(actor)
    const stored = await this.repository.list()
    return (['agent_prompt', 'script_method', 'free_chat'] as const).map((kind) =>
      this.toStatus(kind, stored.find((record) => record.kind === kind)))
  }

  async promote(actor: AuthActor, kind: PlatformPackKind, sourcePackageId: string): Promise<PlatformPackStatus> {
    assertOperator(actor)
    if (kind === 'free_chat') {
      assertAdmin(actor)
      const data = await this.#sources.freeChat?.snapshot(actor.accountId, sourcePackageId)
      if (!data) throw new HttpError(404, 'PLATFORM_PACK_SOURCE_NOT_FOUND', 'Prompt pack not found.')
      const snapshot = FreeChatPackExportSchema.parse(data)
      if (!snapshot.presets.length || snapshot.presets.some(preset => !preset.systemPrompt.trim())) {
        throw new HttpError(422, 'PLATFORM_PACK_EMPTY', 'Every system preset needs content.')
      }
      if (new Set(snapshot.presets.map(preset => preset.name)).size !== snapshot.presets.length) {
        throw new HttpError(422, 'PLATFORM_PACK_DUPLICATE_NAMES', 'System preset names must be unique.')
      }
      return this.toStatus(kind, await this.repository.upsert({
        id: createId('platform_pack'), kind, content: { freeChat: snapshot }, moduleCount: snapshot.presets.length,
        sourcePackageId, sourceName: snapshot.pack.name, promotedByUserId: actor.userId, timestamp: nowIso(),
      }))
    }
    const snapshot = await this.readSnapshot(actor.accountId, kind, sourcePackageId)
    const moduleCount = countModules(snapshot)
    if (moduleCount === 0) {
      // An empty promotion would read as "the platform has no prompts"
      // rather than "the platform ships its compiled ones", which is a
      // very different product and never what the admin meant.
      throw new HttpError(422, 'PLATFORM_PACK_EMPTY', {
        fallbackMessage: 'This package has no content to promote. Reset instead to return to the shipped defaults.',
      })
    }
    const record = await this.repository.upsert({
      content: { byLocale: snapshot.byLocale },
      id: createId('platform_pack'),
      kind,
      moduleCount,
      promotedByUserId: actor.userId,
      sourceName: snapshot.name,
      sourcePackageId,
      timestamp: nowIso(),
    })
    return this.toStatus(kind, record)
  }

  async reset(actor: AuthActor, kind: PlatformPackKind): Promise<PlatformPackStatus> {
    assertOperator(actor)
    if (kind === 'free_chat') assertAdmin(actor)
    await this.repository.clear(kind, nowIso())
    return this.toStatus(kind, undefined)
  }

  /**
   * The promoted agent modules as one map, read once and indexed after.
   * A run captures its package for its whole length, and the lookup it
   * hands back is synchronous, so this cannot be a query per chain.
   */
  async freeChatOverride(): Promise<FreeChatPackExport | undefined> {
    const record = await this.repository.find('free_chat')
    if (!record) return undefined
    return FreeChatPackExportSchema.parse(record.content.freeChat)
  }

  async agentOverrides(): Promise<AgentPromptOverrides | undefined> {
    const record = await this.repository.find('agent_prompt')
    const byLocale = (record?.content as { byLocale?: AgentPromptOverrides } | undefined)?.byLocale
    return byLocale && Object.keys(byLocale).length > 0 ? byLocale : undefined
  }

  /** The promoted script method for one locale, in resolver override shape. */
  async scriptOverride(locale: string): Promise<
    { modules: unknown[]; stageOrder: number[]; stages: unknown[] } | undefined
  > {
    const record = await this.repository.find('script_method')
    const entry = this.byLocale<{ modules: unknown[]; stageOrder: number[]; stages: unknown[] }>(record, locale)
    return entry && entry.stages.length > 0 ? entry : undefined
  }

  /** A small invalidation token for screenwriting's runtime method cache. */
  scriptOverrideRevision(): Promise<string | undefined> {
    return this.repository.version('script_method')
  }

  private byLocale<T>(record: PlatformDefaultPackRecord | undefined, locale: string): T | undefined {
    const byLocale = (record?.content as { byLocale?: Record<string, T> } | undefined)?.byLocale
    return byLocale?.[locale]
  }

  private async readSnapshot(
    accountId: string,
    kind: PlatformPackKind,
    sourcePackageId: string,
  ): Promise<AgentPackSnapshot | ScriptPackSnapshot> {
    const source = kind === 'agent_prompt' ? this.#sources.agent : this.#sources.script
    if (!source) {
      throw new HttpError(503, 'PLATFORM_PACK_SOURCE_UNAVAILABLE', {
        fallbackMessage: 'This pack cannot be promoted on this instance.',
      })
    }
    const snapshot = await source.snapshot(accountId, sourcePackageId)
    if (!snapshot) {
      throw new HttpError(404, 'PLATFORM_PACK_SOURCE_NOT_FOUND', {
        fallbackMessage: 'The package to promote was not found.',
      })
    }
    return snapshot
  }

  private toStatus(kind: PlatformPackKind, record: PlatformDefaultPackRecord | undefined): PlatformPackStatus {
    if (!record) {
      return { isOverridden: false, kind, locales: [], moduleCount: 0 }
    }
    const byLocale = (record.content as { byLocale?: Record<string, unknown> }).byLocale ?? {}
    return {
      isOverridden: true,
      kind,
      locales: Object.keys(byLocale).sort(),
      moduleCount: record.moduleCount,
      promotedAt: record.updatedAt,
      ...(record.promotedByUserId ? { promotedByUserId: record.promotedByUserId } : {}),
      ...(record.sourceName ? { sourceName: record.sourceName } : {}),
      ...(record.sourcePackageId ? { sourcePackageId: record.sourcePackageId } : {}),
    }
  }
}
