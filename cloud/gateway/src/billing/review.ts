/** Server-only actions for unresolved gateway outcomes. No credentials or provider payloads in argv. */
import { z } from 'zod'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { readClockTimestamp } from '../../../api/src/growth/periods.ts'
import { meterChat } from '../llm/usage.ts'
import { auditGateway } from './audit.ts'
import type { GatewaySettlements } from './settle.ts'

const count = z.string().regex(/^(0|[1-9][0-9]*)$/).transform(Number).pipe(z.int().nonnegative())
const command = z.union([
  z.tuple([z.literal('list')]),
  z.tuple([z.literal('release'), z.enum(['llm', 'media']), z.uuid(), z.uuid(), z.uuid()]),
  z.tuple([z.literal('settle'), z.literal('llm'), z.uuid(), z.uuid(), z.uuid(), count, count, count]),
])

/**
 * Run a single review action. A lost race never retries with a different outcome.
 * @param db - Server database, with gateway and CLD-API migrations.
 * @param settlements - Terminal writer for this database.
 * @param args - Arguments after the worker's `review` subcommand.
 * @returns Safe locators or whether the requested change committed.
 */
export async function runReview(db: CloudDatabase, settlements: GatewaySettlements, args: string[]) {
  const input = command.parse(args)
  if (input[0] === 'list') return auditGateway(db, await readClockTimestamp(db))
  const [action, kind, id, holdId, actorId] = input
  if (action === 'release') {
    return { changed: await settlements.resolveUnverified({ kind, id }, { action, holdId, actorId }) }
  }
  const [, , , , , prompt_tokens, cached_tokens, completion_tokens] = input
  const usage = meterChat({ prompt_tokens, cached_tokens, completion_tokens }, completion_tokens > 0)
  if (!usage) throw new Error('Inconsistent token counts')
  return { changed: await settlements.resolveUnverified({ kind, id }, { action, holdId, actorId, usage }) }
}
