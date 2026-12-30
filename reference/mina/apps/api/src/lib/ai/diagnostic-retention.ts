import { sql, type SQLWrapper } from 'drizzle-orm'

/** Only observations expire. New fields survive by default: hashes, budget,
 * routing, usage certainty and failure evidence must remain authoritative. */
const observations = [
  'requestCharacters', 'receivedCharacters', 'totalTimeoutMs', 'firstChunkTimeoutMs', 'idleTimeoutMs',
  'queueWaitMs', 'activeAtAdmission', 'admissionCapacity', 'outputMs', 'firstChunkMs', 'lastChunkMs', 'firstTextMs', 'firstReasoningMs', 'maxProgressGapMs',
  'progressEvents', 'reasoningEvents', 'textEvents', 'responseHeadersMs', 'transportEvents', 'lastTransportMs',
  'formatFallbacks', 'requestComposition',
]

export const retainedCallDiagnostics = (value: SQLWrapper) =>
  sql`(${value} - array[${sql.join(observations.map(key => sql`${key}`), sql`, `)}]::text[])`
