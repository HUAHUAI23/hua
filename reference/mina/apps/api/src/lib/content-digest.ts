import { createHash } from 'node:crypto'

/** Canonical JSON for identities, preserving the order of media slots and action arrays. */
export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value, (_, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item) ?? 'null').digest('hex')
