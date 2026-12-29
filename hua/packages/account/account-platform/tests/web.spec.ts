/** Exercise Web authorization through the real grant store, including the on-disk pending marker. */
import { accessSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaAccountService } from '@hua/account'
import * as credentials from '@hua/credentials-keychain'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as platform from '../src/index.ts'

vi.mock('node:fs', { spy: true })
vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(),
  setTimeout: async () => {},
}))
vi.mock('node:child_process', async importOriginal => {
  let key = ''
  let refused = true
  return {
    ...await importOriginal<typeof import('node:child_process')>(),
    execFile(file: string, args: string[], _options: object, done: (error: Error | null, value: string) => void) {
      return { stdin: {
        on() {},
        end(input: string) {
          if (file === '/usr/bin/busctl') {
            done(null, '{"type":"as","data":[["org.freedesktop.secrets"]]}')
            return
          }
          if (file !== '/usr/bin/secret-tool') throw new Error('Unexpected command')
          if (args[0] === 'store' && refused) {
            refused = false
            done(new Error('denied'), '')
            return
          }
          if (args[0] === 'store') key = input
          done(null, key)
        },
      } }
    },
  }
})

it.runIf(process.platform === 'linux')('retries a refused first keychain save through Web login', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hua-web-login-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.mocked(accessSync).mockReset()
    await rm(home, { recursive: true, force: true })
  })
  vi.stubEnv('HOME', home)
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/session/bus')
  vi.mocked(accessSync).mockReturnValue(undefined).mockImplementationOnce(() => { throw new Error('ENOENT') })
  await ctx.plugin(credentials, { runtime: 'web', huaHome: home }).await()
  await ctx.plugin(platform, { runtime: 'web' }).await()
  const origin = 'https://auth.example.test'
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: URL) => {
    calls.push(url.pathname)
    switch (url.pathname) {
      case '/v1/auth/device': return Response.json({
        device_code: 'd'.repeat(43), user_code: 'ABCD-EFGH', verify_url: origin + '/auth/device', interval: 5, expires_in: 600,
      })
      case '/v1/auth/device/token': return Response.json({
        token_type: 'Bearer', access_token: 'a'.repeat(48), expires_in: 3600,
        refresh_token: 'r'.repeat(64), refresh_expires_in: 7_776_000,
      })
      case '/v1/auth/logout': return new Response(null, { status: 204 })
      case '/v1/me': return Response.json({ user: { id: 'user-1', display_name: 'Owner' }, account: { id: 'account-1' }, membership: { tier: 'pro' } })
      default: throw new Error('Unexpected account request')
    }
  })
  const account = new HuaAccountService(ctx, Config({ apiBaseUrl: origin, gatewayBaseUrl: origin }),
    ctx.huaAccountPlatform, '019b0000-0000-7000-8000-000000000003')
  expect((await account.startSignIn()).error).toBe('keychain')
  expect(calls).toEqual([])
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.state().error).toBe('keychain') })
  expect(await readFile(join(home, 'credentials.source'), 'utf8')).toBe('v1:keychain:pending')
  await expect(ctx.huaCredentialStorage.enableFile()).rejects.toMatchObject({ code: 'HUA_KEYCHAIN_RECOVERY_REQUIRED' })
  await account.startSignIn()
  await vi.waitFor(() => { expect(account.current()).not.toBeNull() })
  expect(calls).toEqual(['/v1/auth/device', '/v1/auth/device/token', '/v1/auth/logout', '/v1/auth/device', '/v1/auth/device/token', '/v1/me'])
  expect(await ctx.huaCredentialStorage.status()).toBe('keychain')
})
