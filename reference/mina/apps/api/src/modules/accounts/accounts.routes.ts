import { RedeemImpersonationLinkSchema } from '@mina/contracts/modules/admin'
import { SendPasswordSetupCodeSchema, SetInitialPasswordSchema, ChangePasswordResponseSchema } from '@mina/contracts/modules/accounts'
import { AccountAuthMethodsSchema, AccountProfileResponseSchema, BindPhoneSchema, SendPhoneBindingCodeSchema, AuthConfigSchema, AuthResponseSchema, LoginSchema, LogoutResponseSchema, RegisterSchema, SendSmsCodeSchema, SendSmsCodeResponseSchema, SmsLoginSchema, SmsRegisterSchema } from '@mina/contracts/modules/accounts'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import { apiValidator } from '../../lib/http/validation'
import { getRequestClientContext } from '../../lib/http/request-client'
import { clearSessionTokenCookie, setSessionTokenCookie } from './auth-cookie'
import { readAuthTokenFromRequest, requireAuthActor } from './auth-middleware'
import type { AccountsService } from './accounts.service'

export const createAccountsRoutes = (accountsService: AccountsService): Hono =>
  new Hono()
    .use('*', bodyLimit({ maxSize: 24 * 1024 }))
    .use('*', async (c, next) => {
      c.header('Cache-Control', 'no-store')
      if (c.req.method === 'POST') await accountsService.assertAuthRequestAllowed(getRequestClientContext(c))
      await next()
    })
    .get('/config', async (c) => {
      c.header('Cache-Control', 'no-store')
      return c.json(AuthConfigSchema.parse(await accountsService.getAuthConfig()))
    })
    .get('/captcha/challenge', async (c) => c.json(await accountsService.createCaptchaChallenge(getRequestClientContext(c))))
    .post('/register', apiValidator('json', RegisterSchema), async (c) => {
      const payload = c.req.valid('json')
      const auth = AuthResponseSchema.parse(await accountsService.register(payload, getRequestClientContext(c)))
      setSessionTokenCookie(c, auth.session)
      return c.json(auth, 201)
    })
    .post('/login', apiValidator('json', LoginSchema), async (c) => {
      const payload = c.req.valid('json')
      const auth = AuthResponseSchema.parse(await accountsService.login(payload, getRequestClientContext(c)))
      setSessionTokenCookie(c, auth.session)
      return c.json(auth)
    })
    .post('/sms/code', apiValidator('json', SendSmsCodeSchema), async (c) => {
      return c.json(SendSmsCodeResponseSchema.parse(await accountsService.sendSmsCode(c.req.valid('json'), getRequestClientContext(c))))
    })
    .post('/sms/login', apiValidator('json', SmsLoginSchema), async (c) => {
      const auth = AuthResponseSchema.parse(await accountsService.loginWithSms(c.req.valid('json'), getRequestClientContext(c)))
      setSessionTokenCookie(c, auth.session)
      return c.json(auth)
    })
    .post('/sms/register', apiValidator('json', SmsRegisterSchema), async (c) => {
      const auth = AuthResponseSchema.parse(await accountsService.registerWithSms(c.req.valid('json'), getRequestClientContext(c)))
      setSessionTokenCookie(c, auth.session)
      return c.json(auth, 201)
    })
    // Public on purpose: the one-time link in the URL is the whole credential,
    // and the holder is by definition not signed in as the target yet.
    .post('/impersonate', apiValidator('json', RedeemImpersonationLinkSchema), async (c) => {
      const auth = AuthResponseSchema.parse(
        await accountsService.redeemImpersonationLink(c.req.valid('json').token, getRequestClientContext(c)),
      )
      setSessionTokenCookie(c, auth.session)
      return c.json(auth)
    })
    .get('/methods', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AccountAuthMethodsSchema.parse(await accountsService.getAccountAuthMethods(actor)))
    })
    .post('/password/code', apiValidator('json', SendPasswordSetupCodeSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(SendSmsCodeResponseSchema.parse(await accountsService.sendPasswordSetupCode(actor, c.req.valid('json'), getRequestClientContext(c))))
    })
    .post('/password/setup', apiValidator('json', SetInitialPasswordSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(ChangePasswordResponseSchema.parse(await accountsService.setInitialPassword(actor, c.req.valid('json'), getRequestClientContext(c))))
    })
    .post('/phone/code', apiValidator('json', SendPhoneBindingCodeSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(SendSmsCodeResponseSchema.parse(await accountsService.sendPhoneBindingCode(actor, c.req.valid('json'), getRequestClientContext(c))))
    })
    .post('/phone/bind', apiValidator('json', BindPhoneSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AccountProfileResponseSchema.parse(await accountsService.bindPhone(actor, c.req.valid('json'), getRequestClientContext(c))))
    })
    .get('/session', async (c) => {
      const token = readAuthTokenFromRequest(c, { sources: ['authorization', 'cookie'] })
      const auth = AuthResponseSchema.parse(await accountsService.getCurrentSession(token))
      setSessionTokenCookie(c, auth.session)
      return c.json(auth)
    })
    .post('/logout', async (c) => {
      await accountsService.logout(readAuthTokenFromRequest(c, { sources: ['authorization', 'cookie'] }))
      clearSessionTokenCookie(c)
      return c.json(LogoutResponseSchema.parse({ success: true }))
    })
