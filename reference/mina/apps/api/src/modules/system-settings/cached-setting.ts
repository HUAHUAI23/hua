import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'

import type { MinaDbClient } from '../../db/client'
import { authEvents, systemSettings } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { StoredSettingRow } from './system-settings.repository'

interface Stored<T> { config: T | null; revision: number; updatedAt: string }

export interface CachedSettingView<T> {
  config: T
  defaults: T
  source: 'database' | 'default'
  revision: number
  updatedAt?: string
}

const conflict = () => new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', {
  fallbackMessage: 'Configuration changed. Reload before saving again.',
  messageKey: 'api_error_system_settings_conflict',
})

/**
 * One `system_settings` row served from memory, the way the growth switches are: request paths
 * read it without a query, the runtime-tuning refresh hands fresh rows over through `applyRows`,
 * and a save applies at once on the saving replica and is announced to the others.
 * A stored row that no longer parses (written by an older build) reads as "no override".
 */
export class CachedSetting<T> {
  #stored: Stored<T> | undefined
  #stopChanges: (() => void) | undefined

  constructor(
    private readonly db: MinaDbClient,
    readonly key: string,
    private readonly schema: z.ZodType<T>,
    private readonly defaults: () => T,
    private readonly options: { bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>; logger?: Pick<AppLogger, 'warn'> } = {},
  ) {}

  current(): T { return this.#stored?.config ?? this.defaults() }

  start(): void {
    if (this.#stopChanges) return
    this.#stopChanges = this.options.bridge?.subscribe(`setting:${this.key}`, () => void this.refresh())
  }

  stop(): void {
    this.#stopChanges?.()
    this.#stopChanges = undefined
  }

  applyRows(rows: readonly StoredSettingRow[]): void {
    for (const row of rows) {
      if (row.key !== this.key) continue
      const parsed = row.config === null ? null : this.schema.safeParse(row.config)
      this.#apply({ revision: row.revision, updatedAt: row.updatedAt, config: parsed?.success ? parsed.data : null })
    }
  }

  async refresh(): Promise<void> {
    try {
      const rows = await this.db.select().from(systemSettings).where(eq(systemSettings.key, this.key))
      this.applyRows(rows.map(row => ({ key: row.key, config: row.config, revision: row.revision, updatedAt: row.updatedAt.toISOString() })))
    } catch (error) {
      (this.options.logger ?? appLogger).warn({ error, key: this.key }, 'Setting refresh failed.')
    }
  }

  async view(): Promise<CachedSettingView<T>> {
    await this.refresh()
    return {
      config: structuredClone(this.current()),
      defaults: this.defaults(),
      source: this.#stored?.config ? 'database' : 'default',
      revision: this.#stored?.revision ?? 0,
      ...(this.#stored ? { updatedAt: this.#stored.updatedAt } : {}),
    }
  }

  /** Compare-and-set on the revision, audited like the other administrator settings. */
  async save(actorUserId: string, config: T, expectedRevision: number, action: string): Promise<CachedSettingView<T>> {
    const next: Stored<T> = { config, revision: expectedRevision + 1, updatedAt: new Date().toISOString() }
    const saved = await this.db.transaction(async tx => {
      const values = { config: config as never, secret: null, revision: next.revision, updatedAt: new Date(next.updatedAt), updatedByUserId: actorUserId }
      const changed = expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key: this.key, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values)
          .where(and(eq(systemSettings.key, this.key), eq(systemSettings.revision, expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actorUserId,
        metadata: { action, revision: next.revision, config } })
      return true
    })
    if (!saved) throw conflict()
    this.#apply(next)
    this.options.bridge?.publish(`setting:${this.key}`, { key: this.key, revision: next.revision })
    return this.view()
  }

  #apply(stored: Stored<T>): void {
    // Never step back to an older revision a slow read returned after a newer save.
    if (this.#stored && stored.revision < this.#stored.revision) return
    this.#stored = stored
  }
}
