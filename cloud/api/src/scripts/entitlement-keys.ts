import { loadEntitlementKeys } from '../config.ts'
import { createDatabase } from '../db/client.ts'
import { SigningKeys } from '../growth/signing-keys.ts'
import { SecretBox } from '../payments/secret-box.ts'

const [command, kid] = process.argv.slice(2)
const valid = command === 'activate' ? kid !== undefined : (command === 'stage' || command === 'list') && kid === undefined
if (!valid) throw new Error('Usage: db:entitlement-keys <stage | activate <kid> | list>')
const databaseUrl = process.env.HUA_CLOUD_DATABASE_URL
if (!databaseUrl) throw new Error('HUA_CLOUD_DATABASE_URL is required')

const { active, keys } = loadEntitlementKeys()
const signing = new SigningKeys(new SecretBox(active, keys))
const { db, close } = createDatabase(databaseUrl)
try {
  if (command === 'stage') await signing.stage(db)
  if (command === 'activate' && kid) await signing.activate(db, kid)
  console.info(JSON.stringify(await signing.list(db), null, 2))
} finally {
  await close()
}
