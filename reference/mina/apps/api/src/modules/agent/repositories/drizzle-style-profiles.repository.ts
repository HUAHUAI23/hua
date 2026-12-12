import { and, eq, desc, sql } from 'drizzle-orm'
import { StyleProfileSchema, StyleRevisionSchema, type StyleProfile } from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { DrizzleSeriesRepository } from '../../series/series.drizzle-repository'
import { HttpError } from '../../../lib/http/http-error'
import { styleProfiles, styleProfileRevisions } from '../../../db/schema'
import type {
  StyleProfilesRepository,
  UpsertStyleProfileRecordInput,
} from './style-profiles.repository'

import { styleRevision, styleBaseline } from './style-revision'

type StyleProfileRow = typeof styleProfiles.$inferSelect

const fromRow = (row: StyleProfileRow): StyleProfile =>
  StyleProfileSchema.parse({
    id: row.id,
    version: row.version,
    accountId: row.accountId,
    scope: { id: row.scopeId, type: row.scopeType },
    summary: row.summary,
    image: row.imageProfile,
    video: row.videoProfile,
    referenceNotes: row.referenceNotes,
    ...(row.sourceText ? { sourceText: row.sourceText } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  })

export class DrizzleStyleProfilesRepository implements StyleProfilesRepository {
  constructor(private readonly db: MinaDbClient | MinaDbTransaction, private readonly scoped = false) {}

  async history(input: { accountId: string; scope: AssetScope }) {
    return (await this.db.select().from(styleProfileRevisions).where(and(eq(styleProfileRevisions.accountId, input.accountId),
      eq(styleProfileRevisions.scopeType, input.scope.type), eq(styleProfileRevisions.scopeId, input.scope.id)))
      .orderBy(desc(styleProfileRevisions.version))).map(row => StyleRevisionSchema.parse(row.payload))
  }

  async deleteByScope(input: { accountId: string; scope: AssetScope }): Promise<boolean> {
    if (!this.scoped) return this.db.transaction(async tx => new DrizzleSeriesRepository(tx).withStudioWrite({ accountId: input.accountId,
      ...(input.scope.type === 'project' ? { projectId: input.scope.id } : {}),
    }, async () => new DrizzleStyleProfilesRepository(tx, true).deleteByScope(input)))
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${input.accountId}:style:${input.scope.type}:${input.scope.id}`}))`)
    const rows = await this.db.delete(styleProfiles)
      .where(and(
        eq(styleProfiles.accountId, input.accountId),
        eq(styleProfiles.scopeType, input.scope.type),
        eq(styleProfiles.scopeId, input.scope.id),
      ))
      .returning({ id: styleProfiles.id })
    return rows.length > 0
  }

  async findByScope(input: { accountId: string; scope: AssetScope }): Promise<StyleProfile | undefined> {
    const [row] = await this.db.select()
      .from(styleProfiles)
      .where(and(
        eq(styleProfiles.accountId, input.accountId),
        eq(styleProfiles.scopeType, input.scope.type),
        eq(styleProfiles.scopeId, input.scope.id),
      ))
      .limit(1)
    return row ? fromRow(row) : undefined
  }

  async upsertByScope(input: UpsertStyleProfileRecordInput): Promise<StyleProfile> {
    if (!this.scoped) return this.db.transaction(async tx => {
      const series = new DrizzleSeriesRepository(tx)
      return series.withStudioWrite({ accountId: input.accountId,
        ...(input.scope.type === 'project' ? { projectId: input.scope.id } : {}),
        ...(input.ownership ? { ownership: input.ownership } : {}),
      }, async locked => {
        if (input.scope.type === 'project' && (await locked.listScriptBatches(input.accountId, input.scope.id)).length
          && !(await locked.listEpisodesWithFacts(input.accountId, input.scope.id)).some(episode => episode.hasScript)) {
          throw new HttpError(409, 'STUDIO_EPISODES_REQUIRED', { fallbackMessage: 'Create an episode from the normalized script before binding a style.' })
        }
        return new DrizzleStyleProfilesRepository(tx, true).upsertByScope(input)
      })
    })
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${input.accountId}:style:${input.scope.type}:${input.scope.id}`}))`)
    const current = await this.findByScope(input)
    let history = await this.history(input)
    const receipt = input.sourceMessageId ? history.find(revision => revision.sourceMessageId === input.sourceMessageId) : undefined
    if (receipt && current) return StyleProfileSchema.parse({ ...current, ...receipt.after, version: receipt.version, updatedAt: receipt.createdAt })
    if (input.expectedVersion !== undefined && input.expectedVersion !== (current?.version ?? (current ? 1 : 0))) {
      throw new HttpError(409, 'STYLE_PROFILE_VERSION_CONFLICT', { fallbackMessage: 'The project style changed while you were editing. Review the latest version and retry.' })
    }
    const persistRevision = async (revision: ReturnType<typeof styleRevision>) => {
      await this.db.insert(styleProfileRevisions).values({ id: revision.id, accountId: input.accountId,
        scopeType: input.scope.type, scopeId: input.scope.id, version: revision.version, payload: revision, createdAt: new Date(revision.createdAt) })
    }
    if (!history.length && current) {
      const initial = styleBaseline(current)
      await persistRevision(initial); history = [initial]
    }
    const version = Math.max(current?.version ?? 0, history[0]?.version ?? 0) + 1
    const revision = styleRevision(input, current?.id ?? input.id, version, current)
    if (!revision.changed.length && current) return current
    const timestamp = new Date(input.timestamp)
    const [row] = await this.db.insert(styleProfiles)
      .values({
        accountId: input.accountId,
        version,
        createdAt: timestamp,
        id: input.id,
        imageProfile: input.image,
        referenceNotes: input.referenceNotes,
        scopeId: input.scope.id,
        scopeType: input.scope.type,
        sourceText: input.sourceText ?? null,
        summary: input.summary,
        updatedAt: timestamp,
        videoProfile: input.video,
      })
      .onConflictDoUpdate({
        set: {
          version,
          imageProfile: input.image,
          referenceNotes: input.referenceNotes,
          sourceText: input.sourceText ?? null,
          summary: input.summary,
          updatedAt: timestamp,
          videoProfile: input.video,
        },
        target: [styleProfiles.accountId, styleProfiles.scopeType, styleProfiles.scopeId],
      })
      .returning()
    if (!row) {
      throw new Error('Style profile was not persisted.')
    }
    await persistRevision(revision)
    return fromRow(row)
  }
}
