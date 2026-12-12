import type { LanguageModelPreferences, LanguageModelPreferenceScope } from '@mina/contracts/modules/language-models'
import { and, eq } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { languageModelPreferences } from '../../db/schema'

export interface ModelPreferencesRepository {
  find(accountId: string, scope?: LanguageModelPreferenceScope): Promise<LanguageModelPreferences | undefined>
  save(accountId: string, values: Partial<LanguageModelPreferences>, scope?: LanguageModelPreferenceScope): Promise<void>
}

export class DrizzleModelPreferencesRepository implements ModelPreferencesRepository {
  constructor(private readonly db: MinaDbClient) {}
  async find(accountId: string, scope?: LanguageModelPreferenceScope) {
    const [row] = await this.db.select().from(languageModelPreferences).where(and(
      eq(languageModelPreferences.accountId, accountId),
      eq(languageModelPreferences.scopeType, scope?.type ?? 'account'),
      eq(languageModelPreferences.scopeId, scope?.id ?? accountId),
    )).limit(1)
    return row ? { assistant: row.assistant, script: row.script, fast: row.fast, review: row.review, video: row.video, audio: row.audio } : undefined
  }
  async save(accountId: string, values: Partial<LanguageModelPreferences>, scope?: LanguageModelPreferenceScope) {
    const timestamp = new Date()
    await this.db.insert(languageModelPreferences).values({
      id: `model_preferences_${crypto.randomUUID()}`, accountId,
      scopeType: scope?.type ?? 'account', scopeId: scope?.id ?? accountId,
      ...values, createdAt: timestamp, updatedAt: timestamp,
    }).onConflictDoUpdate({
      target: [languageModelPreferences.accountId, languageModelPreferences.scopeType, languageModelPreferences.scopeId],
      set: { ...values, updatedAt: timestamp },
    })
  }
}
