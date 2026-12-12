import type { Sql } from 'postgres'

type JsonValue = null | string | number | boolean | JsonValue[] | JsonRecord
type JsonRecord = { [key: string]: JsonValue | undefined }

const SETTING_KEY = 'workspace.promotions'

/** Converts an older single-image setting into the explicit theme pair. */
export const workspacePromotionImagesWithThemes = (value: JsonValue): { config: JsonValue; changed: boolean } => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { config: value, changed: false }
  const config = value as JsonRecord
  const modal = config.modal
  if (!modal || typeof modal !== 'object' || Array.isArray(modal)) return { config: value, changed: false }
  const modalRecord = modal as JsonRecord
  if ('images' in modalRecord) return { config: value, changed: false }
  const next: JsonRecord = {
    ...config,
    modal: {
      ...modalRecord,
      images: { light: modalRecord.image ?? null, dark: null },
    },
  }
  delete (next.modal as JsonRecord).image
  return { config: next, changed: true }
}

/** Previews by default; pass execute=true only after reviewing the target database. */
export async function upgradeWorkspacePromotionImages(client: Sql, execute = false): Promise<{ changed: boolean; applied: boolean }> {
  const [row] = await client`SELECT config FROM system_settings WHERE key = ${SETTING_KEY}` as Array<{ config: JsonValue }>
  if (!row?.config) return { changed: false, applied: false }
  const conversion = workspacePromotionImagesWithThemes(row.config)
  if (!conversion.changed) return { changed: false, applied: false }
  if (!execute) return { changed: true, applied: false }
  await client`
    UPDATE system_settings
    SET config = ${client.json(conversion.config)}, revision = revision + 1, updated_at = now()
    WHERE key = ${SETTING_KEY}
  `
  return { changed: true, applied: true }
}
