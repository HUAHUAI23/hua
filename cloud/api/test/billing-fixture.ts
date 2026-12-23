import { uuidv7 } from '@hua/ids'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'

export async function createAccount(db: CloudDatabase) {
  const ownerUserId = uuidv7()
  const id = uuidv7()
  await db.insert(users).values({ id: ownerUserId, email: ownerUserId + '@example.test', displayName: 'Billing' })
  await db.insert(accounts).values({ id, ownerUserId })
  return id
}
