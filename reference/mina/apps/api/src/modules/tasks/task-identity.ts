import { createHash } from 'node:crypto'

/** The workflow can durably register output intent before a task becomes runnable. */
export const taskIdForCreateInput = (accountId: string, idempotencyKey: string | undefined): string =>
  idempotencyKey
    ? `task_${createHash('sha256').update(JSON.stringify([accountId, idempotencyKey])).digest('hex').slice(0, 32)}`
    : `task_${crypto.randomUUID()}`
