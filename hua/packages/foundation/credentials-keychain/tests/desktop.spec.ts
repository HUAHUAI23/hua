import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { CredentialsController } from '@deepseek-ai/dsh-api-settings-controller'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as account from '@hua/account'
import { DesktopAccountPlatform } from '@hua/account-platform'
import * as connections from '@hua/connections'
import { TaskOriginSchema } from '@hua/contracts'
import * as db from '@hua/db'
import * as tasks from '@hua/gen-tasks'
import type { ConnectionRoute } from '@hua/generation'
import { createGenerationRouteResolver } from '@hua/generation-route'
import * as media from '@hua/media-store'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { startHuaMockLlmServer } from '../../../../../apps/desktop/scripts/hua-mock-llm.ts'
import { DesktopAccountPlatformChannel } from '../../../../../apps/desktop/src/account-platform-channel.ts'
import { createSafeStorageChannel } from '../../../../../apps/desktop/src/safe-storage-channel.ts'
import type { DesktopHostChild } from '../../../../../apps/desktop/src/host-process.ts'
import { assemble } from '../../../../../packages/llm/llm-pi-ai/tests/assemble.ts'
import { binding, model, origin, validate } from '../../../generation/gen-tasks/tests/fixture.ts'
import { DesktopSafeStorageClient, KeychainCredentialProvider } from '../src/index.ts'

// Only Electron's native methods are replaced. Opaque handles keep the test keyring in memory.
const { safeStorage, keyring, electron } = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module')
  const electron = createRequire(new URL('../../../../../apps/desktop/package.json', import.meta.url)).resolve('electron')
  const keyring = new Map<string, string>()
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'kwallet5' as const,
    encryptString(value: string) {
      const handle = randomUUID()
      keyring.set(handle, value)
      return Buffer.from(handle)
    },
    decryptString(bytes: Buffer) {
      const value = keyring.get(bytes.toString())
      if (value === undefined) throw new Error('Missing test keyring entry')
      return value
    },
    // Main's credential channel uses the asynchronous API; the account channel still uses the synchronous one.
    async isAsyncEncryptionAvailable(): Promise<boolean> { return this.isEncryptionAvailable() },
    async encryptStringAsync(value: string): Promise<Buffer> { return this.encryptString(value) },
    async decryptStringAsync(bytes: Buffer): Promise<{ result: string, shouldReEncrypt: boolean }> {
      return { result: this.decryptString(bytes), shouldReEncrypt: false }
    },
  }
  return { safeStorage, keyring, electron }
})
vi.mock(electron, () => ({ safeStorage }))

afterEach(() => {
  keyring.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function desktop() {
  const home = await mkdtemp(join(tmpdir(), 'hua-keychain-desktop-'))
  vi.stubEnv('HUA_HOME', home)
  const ctx = new Context()
  const main = new DesktopAccountPlatformChannel(home)
  const events = new EventEmitter()
  const child: DesktopHostChild = {
    connected: true,
    send(message, callback) {
      events.emit('message', message)
      callback?.(null)
      return true
    },
    kill: () => { throw new Error('Unexpected Host shutdown') },
  }
  const host = { fail(error: Error) { throw error }, stopping: () => false }
  const credentials = createSafeStorageChannel(safeStorage, 'linux').attach(child, host)
  const tokens = main.attach(child, host)
  const channel = Object.assign(events, {
    connected: true,
    send(message: object, callback: (error: Error | null) => void) {
      callback(null)
      return credentials(message) || tokens(message)
    },
  })
  const storage = new DesktopSafeStorageClient(channel)
  const platform = new DesktopAccountPlatform(channel as NodeJS.Process)
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally {
      platform.dispose()
      storage.dispose()
      main.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })
  const logs: unknown[] = []
  ctx.logger.exporter({ levels: { default: 3 }, export: message => { logs.push(message) } })
  ctx.on('credentials/reference-updated', ref => { ctx.logger.info('Credential updated', { ref }) })
  await ctx.plugin(db)
  new KeychainCredentialProvider(ctx, {}, storage)
  ctx.provide('huaAccountPlatform', platform)
  return { ctx, home, logs, platform, remote: new CredentialsController(ctx) }
}

function assertRedacted(surface: string, value: unknown, secrets: string[]) {
  const text = Buffer.isBuffer(value) ? value : Buffer.from(inspect(value, { depth: null, maxArrayLength: null, maxStringLength: null }))
  for (const secret of secrets) expect(text.includes(secret), surface).toBe(false)
}

async function checkFiles(home: string, secrets: string[]) {
  const files = await readdir(home, { recursive: true, withFileTypes: true })
  for (const file of files.filter(entry => entry.isFile())) {
    const bytes = await readFile(join(file.parentPath, file.name))
    assertRedacted(file.name, bytes, secrets)
    if (file.name.endsWith('.jsonl')) expect(bytes.toString()).toContain('job/settled')
  }
  return files.map(file => file.name)
}

async function runGeneration(ctx: Context, home: string, ref: string, key: string) {
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(jsonl, { root: join(home, 'sessions'), compression: 'none' })
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('keychain') })
  await ctx.sessionPersistence.create(session.header)
  const agent = { id: session.id, ctx, session }
  ctx.provide('agents', { get: (id: string) => id === session.id ? agent : undefined })
  await ctx.plugin(LocalJobRegistry, {})
  ctx.jobs.attachController('generation-test')
  await ctx.plugin(media)
  await ctx.plugin(connections)
  ctx.connections.selector.register({ ...binding, models: [...binding.models], secretRef: ref })
  let authenticated = false
  const resolver = createGenerationRouteResolver(ctx.connections, ctx.credentials, {
    async request(input) {
      const authorization = new Request(input).headers.get('authorization')
      authenticated = authorization === `Bearer ${key}`
      // A transport exception can include the request headers.
      throw new Error(`Rejected ${authorization}`)
    },
  }, new AbortController().signal)
  ctx.provide('generationRouteResolver', resolver)
  ctx.provide('generation', {
    listModels: () => [{ key: model, kind: binding.kind }],
    validate, estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }),
    submit: async (_task: unknown, route: ConnectionRoute) => route.transport.request(binding.baseUrl),
  })
  await ctx.plugin(tasks)
  const task = ctx.genTasks.create({
    draft: { model }, source: 'byok', idempotencyKey: 'security-test',
    origin: TaskOriginSchema.parse({ ...origin, initiator: { author: 'agent', sessionId: session.id, callId: 'call' } }),
  })
  const job = ctx.genTasks.attachJob(task.id, session.id)
  await expect(ctx.jobs.wait(job, 3000, session.id)).resolves.toMatchObject({ status: 'failed' })
  expect(authenticated).toBe(true)
  await ctx.sessions.flush(session)
  expect(session.snapshotEvents().map(event => event.type)).toContain('job/settled')
  const rows = ctx.huaDb.read(sql => sql.all('SELECT * FROM gen_tasks'))
  expect(rows).toMatchObject([{ connection_id: binding.id, error_code: 'HUA_TASK_SUBMISSION_UNKNOWN' }])
  return { rows, events: session.snapshotEvents(), connections: ctx.connections.list() }
}

it('keeps BYOK and rotated desktop tokens out of files, SQLite, Session events, logs and Remote results', async () => {
  const { ctx, home, logs, platform, remote } = await desktop()
  const ref = 'HUA_IMAGE_KEY'
  const key = 'sk-' + randomUUID()
  const oldRefresh = randomUUID()
  const refresh = randomUUID()
  const access = randomUUID()
  const secrets = [key, oldRefresh, refresh, access]
  await platform.writeRefreshToken(oldRefresh)
  await expect(remote.set(ref, key)).resolves.toBeUndefined()
  const preview = await remote.describe([ref])
  expect(preview[ref]).toMatchObject({ source: 'keychain', configured: true })
  expect(preview[ref]?.masked).toContain('•')
  const replies: unknown[] = [preview]
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    requests.push(new Request(url, init))
    switch (url.pathname) {
      case '/v1/auth/refresh': return Response.json({
        token_type: 'Bearer', access_token: access, expires_in: 3600, refresh_token: refresh, refresh_expires_in: 86400,
      })
      case '/v1/me': return Response.json({
        user: { id: 'user', display_name: 'Test' }, account: { id: 'account' }, membership: { tier: 'free' },
      })
      case '/v1/auth/logout': return new Response(null, { status: 204 })
      default: throw new Error('Unexpected account request')
    }
  })
  await ctx.plugin(account, { apiBaseUrl: 'https://account.test' })
  await vi.waitFor(() => { expect(ctx.huaAccount.state().phase).toBe('signed-in') })
  expect(await requests[0]?.json()).toEqual({ refresh_token: oldRefresh })
  expect(requests[1]?.headers.get('authorization')).toBe(`Bearer ${access}`)
  const saved = await platform.readRefreshToken()
  if (!saved) throw new Error('Expected an encrypted account record')
  expect(JSON.parse(saved)).toEqual({
    version: 1, environment: 'https://account.test', refreshToken: refresh, identity: { userId: 'user', accountId: 'account' },
  })
  replies.push(ctx.huaAccount.state())
  const generation = await runGeneration(ctx, home, ref, key)
  assertRedacted('Generation', generation, secrets)
  expect(await checkFiles(home, secrets)).toEqual(expect.arrayContaining([
    'credentials.enc', 'account-refresh-token.enc', 'hua.db', expect.stringMatching(/\.jsonl$/u),
  ]))
  replies.push(await ctx.huaAccount.signOut())
  await expect(remote.unset(ref)).resolves.toBeUndefined()
  const cleared = await remote.describe([ref])
  replies.push(cleared)
  expect(cleared[ref]?.configured).toBe(false)
  expect(await requests[2]?.json()).toEqual({ refresh_token: refresh })
  expect(await platform.readRefreshToken()).toBeNull()
  expect(logs.length).toBeGreaterThan(0)
  assertRedacted('Structured logs', logs, secrets)
  assertRedacted('Renderer Remote', replies, secrets)
  await checkFiles(home, secrets)
})

it('saves the first API key through Desktop safeStorage and reads it back', async () => {
  const { ctx, remote } = await desktop()
  const ref = 'HUA_FIRST_SAVE_KEY'
  const value = `sk-${randomUUID()}`

  await remote.set(ref, value)

  expect(await ctx.credentials.resolve(credentialRef(ref))).toEqual({ value, source: 'keychain' })
})

it('lists and calls hua-mock with an empty desktop keychain', async () => {
  const { ctx } = await desktop()
  const apiKey = randomUUID()
  const server = await startHuaMockLlmServer({ apiKey, defaultReply: 'Hua mock reply' })
  onTestFinished(() => server.close())
  vi.stubEnv('HUA_MOCK_LLM_URL', server.baseURL)
  vi.stubEnv('HUA_MOCK_API_KEY', apiKey)
  vi.stubEnv('ANTHROPIC_API_KEY', randomUUID())
  const layers = ['packages/bundle/base/cordis.patch.yml', 'hua/profiles/hua/mock.patch.yml'].map(path =>
    loadOverlayPatches('hua-mock-test', fileURLToPath(new URL(`../../../../../${path}`, import.meta.url))),
  )
  const config: unknown = composeEntries(layers).find(entry => entry.id === 'llm-pi-ai')?.config
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, interpolate({ process }, config) as LlmPiAi.Options)
  expect((await ctx.llm.listModels('hua-mock')).map(model => model.id)).toEqual(['mock-model'])
  const reply = await assemble(ctx, {
    provider: 'hua-mock', model: 'mock-model',
    messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
  })
  expect(reply.message.content).toEqual([{ type: 'text', text: 'Hua mock reply' }])
})

it('rejects writes without a keyring and never substitutes an environment key or plaintext file', async () => {
  const { ctx, home, logs, platform, remote } = await desktop()
  const ref = 'HUA_IMAGE_KEY'
  const key = randomUUID()
  const token = randomUUID()
  const ambient = randomUUID()
  vi.stubEnv(ref, ambient)
  vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false)
  const write = remote.set(ref, key)
  await expect(write).rejects.toMatchObject({ code: 'credential/rejected' })
  await expect(platform.writeRefreshToken(token)).rejects.toThrow('secure storage is unavailable')
  vi.mocked(safeStorage.isEncryptionAvailable).mockClear()
  await ctx.plugin(account, { apiBaseUrl: 'https://account.test' })
  await vi.waitFor(() => { expect(ctx.huaAccount.state()).toMatchObject({ phase: 'signed-out', error: null }) })
  expect(safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
  const preview = await remote.describe([ref])
  expect(preview[ref]?.configured).toBe(false)
  expect(await ctx.credentials.resolve(credentialRef(ref))).toBeUndefined()
  const secrets = [key, token, ambient]
  assertRedacted('Keyring failure', [await write.catch((error: unknown) => error), preview, ctx.huaAccount.state(), logs], secrets)
  const files = await checkFiles(home, secrets)
  expect(files).not.toContain('credentials.enc')
  expect(files).not.toContain('account-refresh-token.enc')
})
