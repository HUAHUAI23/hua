/**
 * Structure-only upgrade for the agent protocol work (docs/design/agent-plaza/20): a clock per
 * learned answer on `ai_model_capabilities`, and the per-route protocol counters. Repeatable;
 * the columns accept null and the table starts empty, so no row is rewritten, and the running
 * code never names them, so it is safe before the deploy (and required before it: the new code
 * reads the columns when it loads what routes learned). Table locks are waited for briefly and
 * tried again (see {@link runDdl}).
 */
import type { Sql } from 'postgres'

import { runDdl } from './ddl-lock'

const present = async (client: Sql, table: string): Promise<boolean> =>
  Boolean((await client`SELECT to_regclass(${table}) IS NOT NULL AS present`)[0]?.present)

export const upgradeAgentProtocol = async (client: Sql, options: { lockTimeout?: string; pauseMs?: number } = {}): Promise<void> => {
  if (await present(client, 'ai_model_capabilities')) {
    for (const column of ['tool_calling_at', 'video_input_at', 'audio_input_at']) {
      await runDdl(client, `ALTER TABLE "ai_model_capabilities" ADD COLUMN IF NOT EXISTS "${column}" timestamp with time zone`, options)
    }
  }
  await runDdl(client, `CREATE TABLE IF NOT EXISTS "ai_route_protocol_stats" (
    "route_id" text NOT NULL,
    "model" text NOT NULL,
    "day" date NOT NULL,
    "protocol" text NOT NULL,
    "steps" integer DEFAULT 0 NOT NULL,
    "asked" integer DEFAULT 0 NOT NULL,
    "completed" integer DEFAULT 0 NOT NULL,
    "declined" integer DEFAULT 0 NOT NULL,
    "repaired" integer DEFAULT 0 NOT NULL,
    "problems" integer DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "ai_route_protocol_stats_route_id_model_day_protocol_pk" PRIMARY KEY ("route_id", "model", "day", "protocol")
  )`, options)
}
