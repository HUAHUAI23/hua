/**
 * Structure-only upgrade for reference remakes (docs/design/agent-plaza/19): the speech model role
 * and what routes proved about audio. Repeatable; every added column accepts null, so adding it
 * rewrites no row, and the running code never names them, so it is safe before the deploy. Tables
 * that are absent (a database that never had the feature) are left alone. Table locks are waited
 * for briefly and tried again (see {@link runDdl}).
 */
import type { Sql } from 'postgres'

import { runDdl } from './ddl-lock'

const present = async (client: Sql, table: string): Promise<boolean> =>
  Boolean((await client`SELECT to_regclass(${table}) IS NOT NULL AS present`)[0]?.present)

export const upgradeReferenceRemake = async (client: Sql, options: { lockTimeout?: string; pauseMs?: number } = {}): Promise<void> => {
  if (await present(client, 'language_models')) await runDdl(client, 'ALTER TABLE "language_models" ADD COLUMN IF NOT EXISTS "audio" boolean', options)
  if (await present(client, 'language_model_preferences')) await runDdl(client, 'ALTER TABLE "language_model_preferences" ADD COLUMN IF NOT EXISTS "audio_model" text', options)
  if (await present(client, 'ai_model_capabilities')) {
    await runDdl(client, 'ALTER TABLE "ai_model_capabilities" ADD COLUMN IF NOT EXISTS "audio_input" boolean', options)
    await runDdl(client, 'ALTER TABLE "ai_model_capabilities" ADD COLUMN IF NOT EXISTS "audio_transport" text', options)
  }
}
