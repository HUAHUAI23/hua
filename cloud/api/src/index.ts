import { createClient } from 'redis'
import { createApiApp } from './app.ts'
import { BillingQueries } from './billing/queries.ts'
import { AuthService } from './auth/service.ts'
import { bunPasswordHasher } from './auth/passwords.ts'
import { PostgresAuthRepository } from './auth/postgres-repository.ts'
import { latestCatalog } from './catalog/latest.ts'
import { loadConfig } from './config.ts'
import { createDatabase } from './db/client.ts'
import { readMembership } from './growth/periods.ts'
import { saleProducts } from './growth/products.ts'
import { SigningKeys } from './growth/signing-keys.ts'
import { EntitlementTokens } from './growth/tokens.ts'
import { Orders } from './orders/service.ts'
import { orderSubjects } from './orders/subjects.ts'
import { AlipayGateway } from './payments/alipay/gateway.ts'
import { PaymentMethods } from './payments/methods.ts'
import { SecretBox } from './payments/secret-box.ts'
import { PaymentSettlement } from './payments/settlement.ts'
import { WechatGateway } from './payments/wechat/gateway.ts'
import { PostgresPricing } from './pricing/postgres.ts'
import { RedisRateLimiter } from './rate-limit.ts'

const config = loadConfig()
const port = Number(process.env.HUA_CLOUD_API_PORT ?? '3100')
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('HUA_CLOUD_API_PORT must be a valid TCP port')

const database = createDatabase(config.databaseUrl)
const redis = createClient({ url: config.redisUrl })
redis.on('error', () => console.error('Cloud API Redis connection error'))

let server: ReturnType<typeof Bun.serve> | undefined
let closing = false

try {
  await redis.connect()
  const auth = new AuthService(
    new PostgresAuthRepository(database.db),
    bunPasswordHasher,
    {
      publicBaseUrl: config.publicBaseUrl,
      issuer: config.issuer,
      audience: config.audience,
      jwtSecret: config.jwtSecret,
    },
  )
  // Channels are configured on the private listener, so this process needs no provider credentials.
  const methods = config.paymentKeys && new PaymentMethods({
    gateways: { alipay: new AlipayGateway(), wechat: new WechatGateway() },
    credentials: new Map(),
    secrets: new SecretBox(config.paymentKeys.active, config.paymentKeys.keys),
    publicBaseUrl: config.publicBaseUrl,
  })
  const payments = methods && new PaymentSettlement(database.db, methods, orderSubjects)
  const entitlements = config.entitlementKeys && new EntitlementTokens(
    database.db, new SigningKeys(new SecretBox(config.entitlementKeys.active, config.entitlementKeys.keys)),
  )
  const app = createApiApp({
    auth,
    listPlans: (after, limit) => saleProducts(database.db, { after, limit }),
    pricing: new PostgresPricing(database.db),
    billing: new BillingQueries(database.db),
    membership: accountId => readMembership(database.db, accountId),
    catalog: query => latestCatalog(database.db, query),
    ...(entitlements && { entitlements }),
    ...(methods && payments && { orders: new Orders(database.db, methods, payments), payments }),
    rateLimiter: new RedisRateLimiter(redis),
    publicBaseUrl: config.publicBaseUrl,
    secureCookies: config.cookieSecure,
  })
  server = Bun.serve({
    hostname: process.env.HUA_CLOUD_API_HOST ?? '0.0.0.0',
    port,
    fetch: app.fetch,
  })
  console.info(`Cloud API listening on ${server.hostname}:${server.port}`)
} catch (error) {
  if (error instanceof Error) console.error('Cloud API startup failed')
  await redis.disconnect().catch((closeError: unknown) => {
    if (closeError instanceof Error) console.error('Could not close Redis connection after startup failure')
  })
  await database.close().catch((closeError: unknown) => {
    if (closeError instanceof Error) console.error('Could not close PostgreSQL pool after startup failure')
  })
  throw error
}

async function shutdown(): Promise<void> {
  if (closing) return
  closing = true
  server?.stop(true)
  await redis.quit()
  await database.close()
  console.info('Cloud API stopped')
}

process.once('SIGINT', () => {
  void shutdown().catch((error: unknown) => {
    if (error instanceof Error) console.error('Cloud API shutdown failed')
  })
})
process.once('SIGTERM', () => {
  void shutdown().catch((error: unknown) => {
    if (error instanceof Error) console.error('Cloud API shutdown failed')
  })
})
