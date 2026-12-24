import { z } from 'zod'
import { OpsError } from '../ops/commands.ts'

// The timestamp keeps microseconds, so rows created in the same millisecond are never skipped.
const cursorSchema = z.tuple([
  // PostgreSQL has no year 0 and rejects impossible dates.
  z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith('0000')),
  z.uuid(),
])

/** Opaque position after the last returned row of a list ordered by time, then ID. */
export function encodeCursor(time: string, id: string) {
  return Buffer.from(time + '/' + id).toString('base64url')
}

/**
 * Read back a position written by {@link encodeCursor}.
 * @param cursor - Client-supplied cursor.
 * @returns The UTC time with microseconds and the row ID.
 * @throws OpsError `HUA_API_BAD_REQUEST` when the server did not write this text.
 */
export function parseCursor(cursor: string) {
  const parsed = cursorSchema.safeParse(Buffer.from(cursor, 'base64url').toString().split('/'))
  if (!parsed.success || encodeCursor(...parsed.data) !== cursor) throw new OpsError('HUA_API_BAD_REQUEST', 'cursor')
  return { createdAt: parsed.data[0], id: parsed.data[1] }
}
