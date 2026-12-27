import { sql } from 'drizzle-orm'
import { createClient } from 'redis'
import { createApiApp, type ApiDependencies } from './app.ts'
import { BillingQueries } from './billing/queries.ts'
import { aliyunSms } from './auth/aliyun-sms.ts'
import { smsCaptcha } from './auth/sms-captcha.ts'
import { SmsService } from './auth/sms.ts'
import { AuthService } from './auth/service.ts'
import { bunPasswordHasher } from './auth/passwords.ts'
import { PostgresAuthRepository } from './auth/postgres-repository.ts'
import { latestCatalog, latestClient } from './catalog/latest.ts'
import { clientIpResolver } from './client-ip.ts'
import { loadConfig } from './config.ts'
import { createDatabase, type CloudDatabase } from './db/client.ts'
import { readMembership } from './growth/periods.ts'
import { saleProducts } from './growth/products.ts'
import { SigningKeys } from './growth/signing-keys.ts'
import { EntitlementTokens } from './growth/tokens.ts'
import { createAlertChannel, createOperatorAlerts } from './ops/alerts.ts'
import { createPayments } from './orders/payments.ts'
import { Orders } from './orders/service.ts'
import { SecretBox } from './payments/secret-box.ts'
import { PostgresPricing } from './pricing/postgres.ts'
import { RedisRateLimiter } from './rate-limit.ts'
import { loadListen, serve } from './serve.ts'

/**
 * Connect the public Cloud API to PostgreSQL and Redis and listen until a stop signal.
 * @param options Local simulations can inject a delivery service without cloud credentials.
 */
export async function startApi(options: { sms?: (db: CloudDatabase) => NonNullable<ApiDependencies['sms']> } = {}): Promise<void> {
  const config = loadConfig()
  const listen = loadListen('API', 3100)
  const database = createDatabase(config.databaseUrl)
  const redis = createClient({ url: config.redisUrl })
  redis.on('error', () => console.error('Cloud API Redis connection error'))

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
    const alerts = createOperatorAlerts(createAlertChannel(config.alerts))
    const { paymentKeys } = config
    const payments = paymentKeys && createPayments(database.db, { ...config, paymentKeys }, {
      alert: alerts.payment,
    })
    const entitlements = config.entitlementKeys && new EntitlementTokens(
      database.db, new SigningKeys(new SecretBox(config.entitlementKeys.active, config.entitlementKeys.keys)),
    )
    let smsOptions: Pick<ApiDependencies, 'sms' | 'smsCaptchaPng'> = {}
    if (options.sms) {
      smsOptions = { sms: options.sms(database.db) }
    } else if (config.sms) {
      const captcha = smsCaptcha(redis, config.sms.secret)
      smsOptions = {
        sms: new SmsService(database.db, aliyunSms(config.sms, captcha.verify), config.sms.secret),
        smsCaptchaPng: captcha.issue,
      }
    }
    const app = createApiApp({
      auth,
      listPlans: (after, limit) => saleProducts(database.db, { after, limit }),
      pricing: new PostgresPricing(database.db),
      billing: new BillingQueries(database.db),
      membership: accountId => readMembership(database.db, accountId),
      clientRelease: query => latestClient(database.db, query),
      catalog: query => latestCatalog(database.db, query),
      ...smsOptions,
      ...(entitlements && { entitlements }),
      ...(payments && {
        orders: new Orders(database.db, payments.methods, payments.settlement), payments: payments.settlement,
      }),
      rateLimiter: new RedisRateLimiter(redis),
      publicBaseUrl: config.publicBaseUrl,
      secureCookies: config.cookieSecure,
      clientIp: clientIpResolver(config.trustedProxies),
    })
    serve({
      name: 'Cloud API',
      listen,
      ready: () => Promise.all([database.db.execute(sql`SELECT 1`), redis.ping()]),
      fetch: app.fetch,
      close: () => Promise.all([redis.quit(), database.close()]),
    })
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
}
