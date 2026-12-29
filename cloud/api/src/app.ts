import { getCookie, setCookie } from 'hono/cookie'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getConnInfo } from 'hono/bun'
import { z } from 'zod'
import { commerceSchemas, order, orderQuery, type Plan } from './contracts/commerce.ts'
import type { CatalogReader, ClientReader } from './catalog/latest.ts'
import { catalogQuery, clientQuery } from './contracts/platform.ts'
import { GrowthError, type MembershipView } from './growth/entitlement.ts'
import type { EntitlementTokens } from './growth/tokens.ts'
import type { SmsService } from './auth/sms.ts'
import { accountSchemas, clientHeaders, pagination } from './contracts/account.ts'
import { AuthError } from './auth/errors.ts'
import {
  authorizeFormSchema,
  enterDeviceSchema,
  pollDeviceSchema,
  createDeviceAuthorizationSchema,
  exchangeAuthorizationCodeSchema,
  loginFormSchema,
  normalizeUserCode,
  refreshTokenSchema,
  deviceIdSchema,
} from './auth/contracts.ts'
import { hashOpaqueToken } from './auth/crypto.ts'
import { enterDevicePage, pollResultPage, confirmationPage, deniedDevicePage, invalidDevicePage, loginPage, sendScriptPolicy, smsPage, timeScriptPolicy } from './auth/html.ts'
import type { AuthorizationAttempt } from './auth/repository.ts'
import type { AuthService } from './auth/service.ts'
import type { BillingQueries } from './billing/queries.ts'
import { billingSchemas, transactionQuery } from './contracts/billing.ts'
import { OpsError } from './ops/commands.ts'
import type { Orders } from './orders/service.ts'
import type { PaymentSettlement } from './payments/settlement.ts'
import type { PostgresPricing } from './pricing/postgres.ts'
import { PricingError } from './pricing/quote.ts'
import type { RateLimiter } from './rate-limit.ts'

/** Callbacks are small forms (Alipay) or encrypted JSON (WeChat Pay). */
const notificationLimit = bodyLimit({ maxSize: 64 * 1024, onError: context => context.text('Payload Too Large', 413) })

const sendForm = accountSchemas.SendSmsCode.extend({ ...authorizeFormSchema.shape, captcha_id: z.uuid().optional() })
const verifyForm = accountSchemas.VerifySms.extend({
  purpose: accountSchemas.SendSmsCode.shape.purpose,
  confirm_registration: z.literal('true').optional(),
})

function isForm(context: Context) {
  return context.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() === 'application/x-www-form-urlencoded'
}

export interface ApiDependencies {
  readonly auth: AuthService
  readonly listPlans?: (after: string, limit: number) => Promise<Plan[]>
  readonly pricing?: Pick<PostgresPricing, 'estimate'>
  readonly billing?: Pick<BillingQueries, 'overview' | 'transactions'>
  readonly membership?: (accountId: string) => Promise<MembershipView>
  readonly catalog?: CatalogReader
  readonly clientRelease?: ClientReader
  readonly entitlements?: Pick<EntitlementTokens, 'issue'>
  readonly orders?: Pick<Orders, 'create' | 'cancel' | 'get' | 'list'>
  readonly payments?: Pick<PaymentSettlement, 'notify'>
  readonly sms?: Pick<SmsService, 'send' | 'verify'>
  /** Optional image issued by the same provider that verifies the answer for this IP. */
  readonly smsCaptchaPng?: (ip: string, id: string) => Promise<Uint8Array>
  readonly clientIp?: (context: Context) => string | undefined
  readonly rateLimiter: RateLimiter
  readonly publicBaseUrl: string
  readonly secureCookies: boolean
}

/** Builds the Cloud API and same-origin browser authorization routes. */
export function createApiApp(dependencies: ApiDependencies): Hono {
  const app = new Hono()
  const expectedOrigin = new URL(dependencies.publicBaseUrl).origin

  const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"

  app.use('*', async (context, next) => {
    context.header('X-Content-Type-Options', 'nosniff')
    context.header('X-Frame-Options', 'DENY')
    // Native form posts need a same-origin Origin header. A no-referrer page sends "null".
    const browser = context.req.path.startsWith('/auth/')
    context.header('Referrer-Policy', browser ? 'same-origin' : 'no-referrer')
    if (browser || context.req.path.startsWith('/v1/auth/')) context.header('Cache-Control', 'no-store')
    context.header('Content-Security-Policy', policy)
    await next()
  })

  app.onError((error, context) => {
    if (error instanceof PricingError) {
      const status = error.code === 'HUA_PRICING_MISSING' ? 422 : error.code === 'HUA_PRICING_CHANGED' ? 409 : 400
      return context.json({ code: error.code, message: error.message, retryable: false }, status)
    }
    if (error instanceof OpsError) {
      return context.json({
        code: error.code, message: 'Request rejected', retryable: error.status === 503,
        ...(error.field && { details: { field: error.field } }),
      }, error.status)
    }
    if (error instanceof AuthError || error instanceof GrowthError) {
      if (error instanceof AuthError && error.retryAfterSeconds) {
        context.header('Retry-After', String(error.retryAfterSeconds))
      }
      return context.json({
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      }, error.status)
    }
    console.error('Cloud API request failed')
    return context.json({ code: 'HUA_API_INTERNAL', message: 'The request could not be completed', retryable: true }, 500)
  })

  app.post('/v1/auth/device', async (context) => {
    const client = getClientMetadata(context)
    await takeRateLimit(dependencies.rateLimiter, `device:${client.deviceId}`, 12, 60)
    const parsed = createDeviceAuthorizationSchema.safeParse(await jsonBody(context))
    if (!parsed.success) throw badRequest()
    if (parsed.data.flow) {
      await takeRateLimit(dependencies.rateLimiter, 'poll-device:' + client.deviceId, 3, 60)
      await takeRateLimit(dependencies.rateLimiter, 'poll-ip:' + hashOpaqueToken(clientIp(context)), 10, 60)
    }
    const result = await dependencies.auth.createDeviceAuthorization({
      flow: parsed.data.flow,
      pkceChallenge: parsed.data.pkce_challenge,
      client,
    })
    return context.json(result, 201)
  })

  app.post('/v1/auth/device/token', async context => {
    const client = getClientMetadata(context)
    const parsed = pollDeviceSchema.safeParse(await jsonBody(context))
    if (!parsed.success) throw badRequest()
    const { device_code, pkce_verifier, device_info } = parsed.data
    await takeRateLimit(dependencies.rateLimiter, 'poll-token:' + hashOpaqueToken(device_code), 1, 5)
    const tokens = await dependencies.auth.pollDevice({ deviceCode: device_code, verifier: pkce_verifier, device: device_info, client })
    return tokens ? context.json(tokens) : context.json({ interval: 5 }, 202)
  })

  app.post('/v1/auth/token', async (context) => {
    const client = getClientMetadata(context)
    await takeRateLimit(dependencies.rateLimiter, `token:${client.deviceId}`, 12, 60)
    const parsed = exchangeAuthorizationCodeSchema.safeParse(await jsonBody(context))
    if (!parsed.success) throw badRequest()
    const result = await dependencies.auth.exchangeAuthorizationCode({
      code: parsed.data.code,
      verifier: parsed.data.pkce_verifier,
      device: parsed.data.device_info,
      client,
    })
    return context.json(result)
  })

  app.post('/v1/auth/refresh', async (context) => {
    const client = getClientMetadata(context)
    await takeRateLimit(dependencies.rateLimiter, `refresh:${client.deviceId}`, 30, 60)
    const parsed = refreshTokenSchema.safeParse(await jsonBody(context))
    if (!parsed.success) throw badRequest()
    const result = await dependencies.auth.rotateRefreshToken(parsed.data.refresh_token, client)
    return context.json(result)
  })

  app.post('/v1/auth/logout', async (context) => {
    const parsed = refreshTokenSchema.safeParse(await jsonBody(context))
    if (!parsed.success) throw badRequest()
    await dependencies.auth.revokeRefreshToken(parsed.data.refresh_token)
    return context.body(null, 204)
  })

  function currentAccount(context: Context) {
    const { deviceId } = getClientMetadata(context)
    const authorization = context.req.header('Authorization')
    if (!authorization?.startsWith('Bearer ')) throw new AuthError('HUA_AUTH_TOKEN_INVALID', 401, 'A bearer access token is required')
    return dependencies.auth.currentAccount(authorization.slice('Bearer '.length), deviceId)
  }

  const { listPlans, membership, entitlements } = dependencies
  if (membership) app.get('/v1/membership', async context => {
    const profile = await currentAccount(context)
    return context.json(await membership(profile.accountId))
  })

  if (entitlements) app.get('/v1/entitlements', async context => {
    const profile = await currentAccount(context)
    await takeRateLimit(dependencies.rateLimiter, `entitlements:${profile.accountId}`, 60, 60)
    context.header('Cache-Control', 'no-store')
    return context.json({ token: await entitlements.issue(profile) })
  })

  if (listPlans) app.get('/v1/membership/plans', async context => {
    context.header('Cache-Control', 'no-store')
    await takeRateLimit(dependencies.rateLimiter, 'plans:' + clientIp(context), 60, 60)
    const { deviceId } = getClientMetadata(context)
    const query = pagination.safeParse(context.req.query())
    if (!query.success) return context.json({ code: 'HUA_API_BAD_REQUEST', message: 'Invalid pagination', retryable: false }, 400)
    const { cursor, limit } = query.data
    const after = cursor ? Buffer.from(cursor, 'base64url').toString() : ''
    if (cursor && (!after || after.includes('\0') || Buffer.from(after).toString('base64url') !== cursor)) {
      return context.json({ code: 'HUA_API_BAD_REQUEST', message: 'Invalid cursor', retryable: false }, 400)
    }
    const size = Math.min(Number(limit ?? 20), 100)
    const token = context.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1]
    let tier: string | undefined
    if (token) {
      try {
        const profile = await dependencies.auth.currentAccount(token, deviceId)
        tier = membership ? (await membership(profile.accountId)).tier : profile.membershipTier
      } catch (error) {
        if (!(error instanceof AuthError && error.status === 401)) throw error
      }
    }
    const rows = await listPlans(after, size + 1)
    const items = rows.slice(0, size)
    const last = items.at(-1)
    return context.json({
      ...(tier !== undefined && {
        current_tier: tier,
        renewable_product_ids: items.filter(item => item.kind === 'membership' && item.tier === tier)
          .map(item => item.product_id),
      }),
      items, next_cursor: rows.length > size && last ? Buffer.from(last.product_id).toString('base64url') : null,
    })
  })

  const clientRelease = dependencies.clientRelease
  if (clientRelease) app.get('/v1/client/latest', async context => {
    context.header('Cache-Control', 'no-store')
    await takeRateLimit(dependencies.rateLimiter, 'client:' + clientIp(context), 60, 60)
    getClientMetadata(context)
    const query = clientQuery.safeParse(context.req.query())
    if (!query.success) throw new OpsError('HUA_API_BAD_REQUEST')
    const release = await clientRelease(query.data)
    if (!release) throw new OpsError('HUA_CLIENT_NOT_FOUND')
    return context.json(release)
  })

  const catalog = dependencies.catalog
  if (catalog) app.get('/v1/catalog/latest', async context => {
    context.header('Cache-Control', 'no-store')
    await takeRateLimit(dependencies.rateLimiter, 'catalog:' + clientIp(context), 60, 60)
    getClientMetadata(context)
    const input = context.req.query()
    const query = catalogQuery.safeParse({ ...input, kinds: input.kinds?.split(',') })
    if (!query.success) throw new OpsError('HUA_API_BAD_REQUEST')
    return context.json({ items: await catalog(query.data) })
  })

  const pricing = dependencies.pricing
  if (pricing) {
    app.post('/v1/pricing/estimate', async context => {
      const profile = await currentAccount(context)
      await takeRateLimit(dependencies.rateLimiter, `estimate:${profile.accountId}`, 60, 60)
      const input = billingSchemas.EstimateRequest.safeParse(await context.req.json().catch(() => null))
      if (!input.success) throw new PricingError('HUA_API_BAD_REQUEST', 'Invalid estimate request')
      const tier = membership ? (await membership(profile.accountId)).tier : profile.membershipTier
      return context.json(await pricing.estimate(input.data, tier))
    })
  }

  const billing = dependencies.billing
  if (billing) {
    app.get('/v1/billing/overview', async context => {
      const { accountId } = await currentAccount(context)
      context.header('Cache-Control', 'no-store')
      return context.json(await billing.overview(accountId))
    })

    app.get('/v1/billing/transactions', async context => {
      const { accountId } = await currentAccount(context)
      const query = transactionQuery.safeParse(context.req.query())
      if (!query.success) throw new OpsError('HUA_API_BAD_REQUEST')
      context.header('Cache-Control', 'no-store')
      return context.json(await billing.transactions(accountId, query.data))
    })
  }

  const orders = dependencies.orders
  if (orders) {
    app.post('/v1/orders', async context => {
      const { accountId } = await currentAccount(context)
      await takeRateLimit(dependencies.rateLimiter, `order:${accountId}`, 30, 60)
      const input = commerceSchemas.CreateOrder.safeParse(await context.req.json().catch(() => null))
      if (!input.success) throw new OpsError('HUA_API_BAD_REQUEST')
      const result = await orders.create(accountId, context.req.header('Idempotency-Key'), input.data)
      context.header('Cache-Control', 'no-store')
      return context.json(result, 'status' in result ? 201 : 202)
    })

    app.get('/v1/orders', async context => {
      const { accountId } = await currentAccount(context)
      const query = orderQuery.safeParse(context.req.query())
      if (!query.success) throw new OpsError('HUA_API_BAD_REQUEST')
      context.header('Cache-Control', 'no-store')
      return context.json(await orders.list(accountId, query.data))
    })

    app.get('/v1/orders/:id', async context => {
      const { accountId } = await currentAccount(context)
      const id = z.uuid().safeParse(context.req.param('id'))
      if (!id.success) throw new OpsError('HUA_API_BAD_REQUEST', 'id')
      context.header('Cache-Control', 'no-store')
      return context.json(await orders.get(accountId, id.data))
    })

    app.post('/v1/orders/:id/cancel', async context => {
      const { accountId } = await currentAccount(context)
      await takeRateLimit(dependencies.rateLimiter, `order-cancel:${accountId}`, 30, 60)
      const id = z.uuid().safeParse(context.req.param('id'))
      if (!id.success) throw new OpsError('HUA_API_BAD_REQUEST', 'id')
      context.header('Cache-Control', 'no-store')
      return context.json(await orders.cancel(accountId, context.req.header('Idempotency-Key'), id.data))
    })
  }

  const payments = dependencies.payments
  // The provider's signature authenticates the request, so no session or client headers are expected.
  if (payments) app.post('/v1/payments/notify/:provider', notificationLimit, async context => {
    const provider = order.shape.method_id.safeParse(context.req.param('provider'))
    if (!provider.success) return context.notFound()
    const reply = await payments.notify(provider.data, await context.req.text(), context.req.header())
    return new Response(reply.body, { status: reply.status, headers: { 'Content-Type': reply.contentType } })
  })

  app.get('/v1/devices', async context => {
    const profile = await currentAccount(context)
    const query = pagination.safeParse(context.req.query())
    if (!query.success) throw badRequest()
    return context.json(await dependencies.auth.listDevices(profile, query.data))
  })

  app.post('/v1/devices/:id/revoke', async context => {
    const profile = await currentAccount(context)
    const id = deviceIdSchema.safeParse(context.req.param('id'))
    if (!id.success) throw badRequest()
    await dependencies.auth.revokeDevice(profile, id.data)
    return context.body(null, 204)
  })

  app.get('/v1/me', async (context) => {
    const profile = await currentAccount(context)
    const tier = membership ? (await membership(profile.accountId)).tier : profile.membershipTier
    return context.json({
      user: { id: profile.userId, display_name: profile.displayName, avatar_url: profile.avatarUrl },
      account: { id: profile.accountId },
      membership: { tier },
    })
  })

  function clientIp(context: Context) {
    const ip = dependencies.clientIp ? dependencies.clientIp(context) : getConnInfo(context).remote.address
    if (!ip) throw new AuthError('HUA_AUTH_RATE_LIMIT_UNAVAILABLE', 503, 'Authentication is temporarily unavailable', true)
    return ip
  }

  async function renderLogin(context: Context, userCode: string, failure?: 'password' | AuthError, poll = false) {
    const language = context.req.header('Accept-Language')
    if (!dependencies.sms) return loginPage(userCode, language, { poll, sms: false, failure })
    const loginPolicy = policy + '; ' + sendScriptPolicy
    if (!dependencies.smsCaptchaPng) {
      context.header('Content-Security-Policy', loginPolicy)
      return loginPage(userCode, language, { poll, sms: true, failure })
    }
    const captchaId = crypto.randomUUID()
    let image: Uint8Array
    try {
      const ip = clientIp(context)
      await takeRateLimit(dependencies.rateLimiter, 'sms:image:' + hashOpaqueToken(ip), 30, 60)
      image = await dependencies.smsCaptchaPng(ip, captchaId)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      return loginPage(userCode, language, { poll, sms: false, failure: failure ?? 'unavailable' })
    }
    context.header('Content-Security-Policy', loginPolicy + '; img-src data:')
    return loginPage(userCode, language, { poll, sms: true, failure, captchaId, captchaPng: Buffer.from(image).toString('base64') })
  }

  function pending(context: Context, userCode: string) {
    return dependencies.auth.pendingDevice(userCode, getCookie(context, 'hua_poll'))
  }

  async function confirmPoll(context: Context, attempt: AuthorizationAttempt, userId: string) {
    const details = await dependencies.auth.pollConfirmation(attempt, userId)
    context.header('Content-Security-Policy', policy + '; ' + timeScriptPolicy)
    return context.html(confirmationPage(attempt.userCode, context.req.header('Accept-Language'), details))
  }

  app.get('/auth/device', context => context.html(enterDevicePage(context.req.header('Accept-Language'))))

  app.post('/auth/device', async context => {
    assertSameOrigin(context.req.header('Origin'), expectedOrigin)
    const language = context.req.header('Accept-Language')
    const key = 'poll-entry:' + hashOpaqueToken(clientIp(context))
    const limit = await dependencies.rateLimiter.consume(key, 20, 600, 'check')
    const form = enterDeviceSchema.safeParse(await context.req.parseBody())
    const code = form.success ? normalizeUserCode(form.data.user_code).replace(/^(.{4})-?(.{4})$/, '$1-$2') : null
    const bound = limit.allowed && code ? await dependencies.auth.bindPoll(code) : null
    if (!bound) {
      const failure = limit.allowed ? await dependencies.rateLimiter.consume(key, 20, 600) : limit
      if (failure.allowed) return context.html(enterDevicePage(language, 'invalid'), 410)
      context.header('Retry-After', String(failure.retryAfterSeconds))
      return context.html(enterDevicePage(language, failure.retryAfterSeconds), 429)
    }
    setCookie(context, 'hua_poll', bound.proof, {
      httpOnly: true, sameSite: 'Strict', secure: dependencies.secureCookies, path: '/auth', maxAge: 600,
    })
    const { attempt } = bound
    const token = getCookie(context, 'hua_browser_auth')
    const session = token ? await dependencies.auth.readBrowserSession(token) : null
    if (!session) return context.html(await renderLogin(context, attempt.userCode, undefined, true))
    return confirmPoll(context, attempt, session.userId)
  })

  app.get('/auth/authorize', async (context) => {
    const rawCode = context.req.query('user_code') ?? ''
    const userCode = normalizeUserCode(rawCode)
    try {
      await dependencies.auth.pendingDevice(userCode)
    } catch (error) {
      if (error instanceof AuthError) return context.html(invalidDevicePage(context.req.header('Accept-Language')), error.status)
      throw error
    }
    const sessionToken = getCookie(context, 'hua_browser_auth')
    const session = sessionToken ? await dependencies.auth.readBrowserSession(sessionToken) : null
    // Browsers also check form-action on the redirect to the desktop app.
    if (session) context.header('Content-Security-Policy', policy + ' hua:')
    return context.html(session
      ? confirmationPage(userCode, context.req.header('Accept-Language'))
      : await renderLogin(context, userCode))
  })

  async function setBrowserSession(context: Context, session: { userId: string }) {
    const token = await dependencies.auth.createBrowserSession(session)
    setCookie(context, 'hua_browser_auth', token, {
      httpOnly: true, sameSite: 'Lax', secure: dependencies.secureCookies, path: '/auth', maxAge: 900,
    })
  }

  function smsRequest(context: Context) {
    assertSameOrigin(context.req.header('Origin'), expectedOrigin)
    const { sms } = dependencies
    if (!sms) throw new AuthError('HUA_AUTH_SMS_UNAVAILABLE', 503, 'SMS verification is not configured')
    return { sms, ip: clientIp(context) }
  }

  async function formFailure(context: Context, error: unknown, render: (error: AuthError) => string | Promise<string>) {
    if (!(error instanceof AuthError)) throw error
    if (error.retryAfterSeconds) context.header('Retry-After', String(error.retryAfterSeconds))
    const page = error.code === 'HUA_AUTH_DEVICE_EXPIRED'
      ? invalidDevicePage(context.req.header('Accept-Language'))
      : await render(error)
    return context.html(page, error.status)
  }

  app.post('/auth/sms/code', async context => {
    const { sms, ip } = smsRequest(context)
    if (isForm(context)) {
      const form = sendForm.safeParse(await context.req.parseBody())
      if (!form.success) throw badRequest()
      const { user_code, captcha_id, ...request } = form.data
      const language = context.req.header('Accept-Language')
      let poll = false
      try {
        poll = (await pending(context, user_code)).flow === 'poll'
        if (captcha_id) request.captcha = captcha_id + '.' + request.captcha
        const challenge = await sms.send(request, ip)
        return context.html(smsPage(user_code, language, challenge.challenge_id, request.purpose, undefined, poll))
      } catch (error) {
        return formFailure(context, error, failure => renderLogin(context, user_code, failure, poll))
      }
    }
    const input = accountSchemas.SendSmsCode.safeParse(await jsonBody(context))
    if (!input.success) throw badRequest()
    return context.json(await sms.send(input.data, ip))
  })

  async function confirmDevice(context: Context, userCode: string, userId: string) {
    const attempt = await pending(context, userCode)
    if (attempt.flow === 'poll') return confirmPoll(context, attempt, userId)
    return context.redirect(`/auth/authorize?user_code=${encodeURIComponent(userCode)}`, 303)
  }

  app.post('/auth/sms/verify', async context => {
    const { sms, ip } = smsRequest(context)
    let poll = false
    const verify = async (input: z.infer<typeof accountSchemas.VerifySms>) => {
      const { user_code, ...verification } = input
      const { deviceId, flow } = await pending(context, user_code)
      poll = flow === 'poll'
      await takeRateLimit(dependencies.rateLimiter, 'sms:device:' + deviceId, 20, 600)
      const session = await sms.verify(verification, ip)
      await setBrowserSession(context, session)
      return session
    }
    if (isForm(context)) {
      const form = verifyForm.safeParse(await context.req.parseBody())
      if (!form.success) throw badRequest()
      const { user_code, purpose, challenge_id, code, confirm_registration } = form.data
      try {
        const session = await verify({ user_code, challenge_id, code, confirm_registration: purpose === 'register' && confirm_registration === 'true' })
        return confirmDevice(context, user_code, session.userId)
      } catch (error) {
        return formFailure(context, error, failure => smsPage(user_code, context.req.header('Accept-Language'), challenge_id, purpose, failure, poll))
      }
    }
    const input = accountSchemas.VerifySms.safeParse(await jsonBody(context))
    if (!input.success) throw badRequest()
    const session = await verify(input.data)
    return context.json({ user_id: session.userId })
  })

  app.post('/auth/login', async (context) => {
    assertSameOrigin(context.req.header('Origin'), expectedOrigin)
    const parsed = loginFormSchema.safeParse(await context.req.parseBody())
    if (!parsed.success) throw badRequest()
    const userCode = normalizeUserCode(parsed.data.user_code)
    const attempt = await pending(context, userCode)
    const usernameKey = hashOpaqueToken(parsed.data.username.trim().toLowerCase())
    await takeRateLimit(dependencies.rateLimiter, `login:${usernameKey}`, 5, 900)
    try {
      const browserSession = await dependencies.auth.authenticateUser(parsed.data.username, parsed.data.password)
      await setBrowserSession(context, browserSession)
      return confirmDevice(context, userCode, browserSession.userId)
    } catch (error) {
      if (error instanceof AuthError && error.code === 'HUA_AUTH_CREDENTIALS_INVALID') {
        return context.html(await renderLogin(context, userCode, 'password', attempt.flow === 'poll'), 401)
      }
      throw error
    }
  })

  async function deviceConsent(context: Context) {
    assertSameOrigin(context.req.header('Origin'), expectedOrigin)
    const parsed = authorizeFormSchema.safeParse(await context.req.parseBody())
    if (!parsed.success) throw badRequest()
    const sessionToken = getCookie(context, 'hua_browser_auth')
    if (!sessionToken) throw new AuthError('HUA_AUTH_CREDENTIALS_INVALID', 401, 'Sign in before authorizing a device')
    const session = await dependencies.auth.readBrowserSession(sessionToken)
    if (!session) throw new AuthError('HUA_AUTH_CREDENTIALS_INVALID', 401, 'Sign in before authorizing a device')
    const userCode = normalizeUserCode(parsed.data.user_code)
    return { userCode, userId: session.userId, attempt: await pending(context, userCode), consent: parsed.data.consent }
  }

  app.post('/auth/deny', async context => {
    const { userCode, userId, attempt, consent } = await deviceConsent(context)
    const language = context.req.header('Accept-Language')
    if (attempt.flow === 'poll') {
      await dependencies.auth.decidePoll(attempt, userId, consent, false)
      return context.html(pollResultPage(language, false))
    }
    if (!await dependencies.auth.denyDevice(userCode)) return context.html(invalidDevicePage(language), 410)
    return context.html(deniedDevicePage(language))
  })

  app.post('/auth/authorize', async (context) => {
    const { userCode, userId, attempt, consent } = await deviceConsent(context)
    if (attempt.flow === 'poll') {
      await dependencies.auth.decidePoll(attempt, userId, consent, true)
      return context.html(pollResultPage(context.req.header('Accept-Language'), true))
    }
    const callbackCode = await dependencies.auth.approveDevice(userCode, userId)
    const callbackUrl = new URL('hua://auth/callback')
    callbackUrl.searchParams.set('code', callbackCode)
    return context.redirect(callbackUrl.toString(), 303)
  })

  return app
}

function getClientMetadata(context: Context) {
  const parsed = clientHeaders.safeParse({
    'X-Hua-Device-Id': context.req.header('X-Hua-Device-Id'),
    'X-Client-Platform': context.req.header('X-Client-Platform'),
    'X-Client-Version': context.req.header('X-Client-Version'),
  })
  if (!parsed.success) throw badRequest()
  return {
    deviceId: parsed.data['X-Hua-Device-Id'],
    platform: parsed.data['X-Client-Platform'],
    clientVersion: parsed.data['X-Client-Version'],
  }
}

async function jsonBody(context: Context): Promise<unknown> {
  try {
    return await context.req.json()
  } catch (error) {
    if (error instanceof Error) throw badRequest()
    throw badRequest()
  }
}

async function takeRateLimit(rateLimiter: RateLimiter, key: string, limit: number, windowSeconds: number): Promise<void> {
  const result = await rateLimiter.consume(key, limit, windowSeconds)
  if (!result.allowed) {
    throw new AuthError('HUA_AUTH_RATE_LIMITED', 429, 'Too many requests', true, result.retryAfterSeconds)
  }
}

function assertSameOrigin(origin: string | undefined, expectedOrigin: string): void {
  if (origin !== expectedOrigin) throw new AuthError('HUA_AUTH_BAD_REQUEST', 403, 'The request origin is not allowed')
}

function badRequest(): AuthError {
  return new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'The request fields are invalid')
}
