import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../db/client.ts'

const prefix = 'products/'

export function productSettingKey(id: string) {
  return prefix + id
}

/** Resolve the latest version before testing availability so delisting never revives an older price. */
export async function saleSettings(
  db: Pick<CloudDatabase, 'execute'>,
  query: { id: string } | { after: string; limit: number },
) {
  const filter = 'id' in query
    ? sql`setting_key = ${productSettingKey(query.id)}`
    : sql`starts_with(setting_key, ${prefix}) AND setting_key > ${productSettingKey(query.after)}`
  return db.execute<{ product_id: string; version: string; value: unknown }>(sql`
    SELECT substr(setting_key, ${prefix.length + 1}) AS product_id, version::text, value
    FROM (
      SELECT DISTINCT ON (setting_key) setting_key, version, value
      FROM ops.platform_settings
      WHERE ${filter}
      ORDER BY setting_key, version DESC
    ) latest
    WHERE value->'enabled' = 'true'::jsonb
    ORDER BY setting_key LIMIT ${'id' in query ? 1 : query.limit}`)
}
