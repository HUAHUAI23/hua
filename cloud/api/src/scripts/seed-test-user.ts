import { uuidv7 } from '@hua/ids'
import { createDatabase } from '../db/client.ts'
import { accounts, passwordCredentials, users } from '../db/schema.ts'
import { hashPassword } from '../auth/passwords.ts'

const databaseUrl = process.env.HUA_CLOUD_DATABASE_URL
const username = process.env.HUA_CLOUD_TEST_USERNAME?.trim().toLowerCase()
const password = process.env.HUA_CLOUD_TEST_PASSWORD
if (!databaseUrl || !username || !password) {
  throw new Error('HUA_CLOUD_DATABASE_URL, HUA_CLOUD_TEST_USERNAME, and HUA_CLOUD_TEST_PASSWORD are required')
}

const now = new Date()
const userId = uuidv7(now.getTime())
const accountId = uuidv7(now.getTime())
const displayName = process.env.HUA_CLOUD_TEST_DISPLAY_NAME?.trim() || 'Hua test account'
const passwordHash = await hashPassword(password)
const { db, close } = createDatabase(databaseUrl)

try {
  await db.transaction(async (tx) => {
    await tx.insert(users).values({ id: userId, email: username, displayName })
    await tx.insert(accounts).values({ id: accountId, ownerUserId: userId, kind: 'personal', membershipTier: 'free' })
    await tx.insert(passwordCredentials).values({ userId, passwordHash })
  })
  console.info('Development test account created')
} finally {
  await close()
}
