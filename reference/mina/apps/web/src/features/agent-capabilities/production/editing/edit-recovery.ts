import { z } from 'zod'
import { EditSchema, type Edit } from '@mina/contracts/modules/production/edit-protocol'

export const RecoverySchema = z.object({
  edit: EditSchema,
  baseVersion: z.number().int().nonnegative(),
  baseHash: z.string(),
  baseEdit: EditSchema,
})

const StoredRecoverySchema = z.union([RecoverySchema, EditSchema])

export type EditRecovery = z.infer<typeof RecoverySchema>

/**
 * Read both the current recovery envelope and the bare Edit saved by the first
 * editor build. A stale local draft must never make the workbench unopenable.
 * Bare drafts have no trustworthy server base, so the caller merges them
 * against the current revision instead of silently overwriting it.
 */
export function parseEditRecovery(stored: string | null): EditRecovery | null {
  if (!stored) return null
  try {
    const parsed = StoredRecoverySchema.safeParse(JSON.parse(stored))
    if (!parsed.success) return null
    if ('edit' in parsed.data) return parsed.data
    const edit = parsed.data as Edit
    return { edit, baseVersion: 0, baseHash: '', baseEdit: { mode: 'storyboard', clips: [] } }
  } catch {
    return null
  }
}
