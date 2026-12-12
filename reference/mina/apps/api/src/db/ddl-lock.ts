import type { Sql } from 'postgres'

/**
 * Runs one structural statement on a live database without queueing others behind it. A statement
 * that needs a table lock (adding a column, a foreign key) waits at most `lockTimeout`; while it
 * waits every later query on that table waits too, so giving up and trying again shortly is kinder
 * than waiting. 55P03 is `lock_not_available`.
 */
export const runDdl = async (client: Sql, statement: string, options: { lockTimeout?: string; pauseMs?: number; attempts?: number } = {}): Promise<void> => {
  const attempts = options.attempts ?? 5
  for (let attempt = 1; ; attempt += 1) {
    try {
      await client.begin(async tx => {
        await tx.unsafe(`SET LOCAL lock_timeout = '${options.lockTimeout ?? '3s'}'`)
        await tx.unsafe(statement)
      })
      return
    } catch (error) {
      if ((error as { code?: string }).code !== '55P03' || attempt >= attempts) throw error
      await new Promise(resolve => setTimeout(resolve, options.pauseMs ?? 2_000))
    }
  }
}
