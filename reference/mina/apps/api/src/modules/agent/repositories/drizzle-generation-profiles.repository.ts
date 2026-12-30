import { and, eq, isNull, sql } from 'drizzle-orm'
import {
  GenerationProfileLayerSchema,
  GenerationProfileSchema,
  getDefaultGenerationProfile,
  type GenerationProfile,
  type GenerationProfileLayer,
  type GenerationProfileScope,
} from '@mina/contracts/modules/agent/generation-profile'

import type { MinaDbClient } from '../../../db/client'
import { generationProfiles } from '../../../db/schema'
import type {
  GenerationProfilesRepository,
  UpsertGenerationProfileLayerRecordInput,
  UpsertGenerationProfileRecordInput,
} from './generation-profiles.repository'

type GenerationProfileRow = typeof generationProfiles.$inferSelect

const toDate = (value: string): Date => new Date(value)
const toIso = (value: Date): string => value.toISOString()

const profileFromRow = (row: GenerationProfileRow): GenerationProfile => {
  // The account row always stores both kinds; the platform default only
  // guards a row written before that was enforced.
  const fallback = getDefaultGenerationProfile()
  return GenerationProfileSchema.parse({
    id: row.id,
    accountId: row.accountId,
    imageDefaults: row.imageDefaults ?? fallback.imageDefaults,
    videoDefaults: row.videoDefaults ?? fallback.videoDefaults,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })
}

const layerFromRow = (row: GenerationProfileRow, scope: GenerationProfileScope): GenerationProfileLayer =>
  GenerationProfileLayerSchema.parse({
    scope,
    imageDefaults: row.imageDefaults ?? null,
    videoDefaults: row.videoDefaults ?? null,
    realPersonMode: row.realPersonMode ?? null,
    shotContinuity: row.shotContinuity ?? null,
    qualityReview: row.qualityReview ?? null,
    updatedAt: toIso(row.updatedAt),
  })

const scopeColumn = (scope: GenerationProfileScope) =>
  scope.type === 'project' ? generationProfiles.projectId : generationProfiles.workflowId

export class DrizzleGenerationProfilesRepository implements GenerationProfilesRepository {
  constructor(private readonly db: MinaDbClient) {}

  async findAccountProfile(accountId: string) {
    const [row] = await this.db.select()
      .from(generationProfiles)
      .where(and(
        eq(generationProfiles.accountId, accountId),
        isNull(generationProfiles.projectId),
        isNull(generationProfiles.workflowId),
      ))
      .limit(1)
    return row ? profileFromRow(row) : undefined
  }

  async findLayer(input: { accountId: string; scope: GenerationProfileScope }) {
    const [row] = await this.db.select()
      .from(generationProfiles)
      .where(and(eq(generationProfiles.accountId, input.accountId), eq(scopeColumn(input.scope), input.scope.id)))
      .limit(1)
    return row ? layerFromRow(row, input.scope) : undefined
  }

  async upsertLayer(input: UpsertGenerationProfileLayerRecordInput, tx?: import('../../../db/client').MinaDbTransaction) {
    const timestamp = toDate(input.timestamp)
    const column = scopeColumn(input.scope)
    const [row] = await (tx ?? this.db).insert(generationProfiles)
      .values({
        accountId: input.accountId,
        createdAt: timestamp,
        id: input.id,
        imageDefaults: input.imageDefaults,
        projectId: input.scope.type === 'project' ? input.scope.id : null,
        updatedAt: timestamp,
        videoDefaults: input.videoDefaults,
        realPersonMode: input.realPersonMode ?? null,
        shotContinuity: input.shotContinuity ?? null,
        qualityReview: input.qualityReview ?? null,
        workflowId: input.scope.type === 'workflow' ? input.scope.id : null,
      })
      .onConflictDoUpdate({
        set: input.onlyRealPersonMode ? { realPersonMode: input.realPersonMode ?? null, updatedAt: timestamp } : {
          imageDefaults: input.imageDefaults,
          updatedAt: timestamp,
          videoDefaults: input.videoDefaults,
          realPersonMode: input.realPersonMode ?? null,
          shotContinuity: input.shotContinuity ?? null,
          qualityReview: input.qualityReview ?? null,
        },
        target: [generationProfiles.accountId, column],
        targetWhere: sql`${column} is not null`,
      })
      .returning()
    if (!row) {
      throw new Error('Generation profile layer was not persisted.')
    }
    return layerFromRow(row, input.scope)
  }

  async upsertProfile(input: UpsertGenerationProfileRecordInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(generationProfiles)
      .values({
        accountId: input.accountId,
        createdAt: timestamp,
        id: input.id,
        imageDefaults: input.imageDefaults,
        updatedAt: timestamp,
        videoDefaults: input.videoDefaults,
      })
      .onConflictDoUpdate({
        set: {
          ...(!input.updateKinds || input.updateKinds.includes('imageDefaults') ? { imageDefaults: input.imageDefaults } : {}),
          updatedAt: timestamp,
          ...(!input.updateKinds || input.updateKinds.includes('videoDefaults') ? { videoDefaults: input.videoDefaults } : {}),
        },
        target: generationProfiles.accountId,
        targetWhere: sql`${generationProfiles.projectId} is null and ${generationProfiles.workflowId} is null`,
      })
      .returning()
    if (!row) {
      throw new Error('Generation profile was not persisted.')
    }
    return profileFromRow(row)
  }
}
