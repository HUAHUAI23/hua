import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTestDatabase } from '@hua/db'
import type { TestEnvironment } from './index.ts'

/** Creates a temporary test home and removes it if database startup fails. */
export async function createEnvironment(
  openDatabase: (home: string) => ReturnType<typeof openTestDatabase> = () => openTestDatabase(),
): Promise<TestEnvironment> {
  const home = await mkdtemp(join(tmpdir(), 'hua-test-'))
  let database: ReturnType<typeof openTestDatabase>
  try {
    database = openDatabase(home)
  } catch (error) {
    await rm(home, { recursive: true, force: true })
    throw error
  }

  let cleaned = false
  return {
    home,
    databasePath: database.path,
    database: database.database,
    async cleanup() {
      if (cleaned) return
      cleaned = true
      try {
        database.cleanup()
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    },
  }
}
