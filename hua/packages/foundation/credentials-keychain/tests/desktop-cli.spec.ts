/** 随包命令行用真实父子进程 IPC 验证锁、退出与敏感数据的处理。 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as keychain from '../src/index.ts'

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn() }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

const key = credentialRef('TEST')
const denied = { code: 'HUA_KEYCHAIN_DESKTOP_CLI_UNAVAILABLE' }
const secret = 'disposable-model-key'

async function setup() {
  const home = await mkdtemp(join(tmpdir(), 'hua-cli-keychain-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  })
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('HUA_RUN_PREPARED_PID', String(process.pid))
  vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
  vi.stubEnv('OTHER_API_KEY', secret)
  vi.stubGlobal('process', {
    ...process, versions: { ...process.versions, electron: '44' },
    argv: [process.execPath, join(home, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')],
  })
  await ctx.plugin(keychain, { runtime: 'desktop-cli' })
  const file = join(home, 'credentials.enc')
  const grant = join(home, 'cli-credentials.grant')
  await writeFile(file, 'sealed')
  return { ctx, file, grant }
}

it('refuses unprepared, unauthorized and write requests without starting Electron', async () => {
  const { ctx, grant, file } = await setup()
  await expect(ctx.credentials.resolve(key)).rejects.toMatchObject(denied)
  await writeFile(grant, 'permit')
  await expect(ctx.credentials.set(key, secret)).rejects.toMatchObject(denied)
  await expect(ctx.credentials.unset(key)).rejects.toMatchObject(denied)
  for (const invalid of ['', 'relative/path']) {
    vi.stubEnv('DSH_DESKTOP_USER_DATA_DIR', invalid)
    await expect(ctx.credentials.resolve(key)).rejects.toMatchObject(denied)
  }
  vi.stubEnv('DSH_DESKTOP_USER_DATA_DIR', undefined)
  vi.stubEnv('HUA_RUN_PREPARED_PID', 'other')
  await expect(ctx.credentials.resolve(key)).rejects.toMatchObject(denied)
  expect(spawn).not.toHaveBeenCalled()
  expect(await readFile(file, 'utf8')).toBe('sealed')
})

it.each([
  { status: 0, isolated: false }, { status: 0, isolated: true }, { status: 1, isolated: false },
])('serializes one-shot IPC and requires exit status zero ($status, isolated=$isolated)', async ({ status, isolated }) => {
  const userData = isolated ? join(tmpdir(), 'isolated electron') : undefined
  vi.stubEnv('DSH_DESKTOP_USER_DATA_DIR', userData)
  const { ctx, grant } = await setup()
  await writeFile(grant, 'permit')
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  let active = 0
  let peak = 0
  const fixture = `${grant}.mjs`
  await writeFile(fixture, `
    process.once('message', ({ type, requestId, request }) => {
      if (type !== 'hua-safe-storage' || request.op !== 'decrypt' || request.ciphertext !== 'c2VhbGVk') process.exit(2)
      const plaintext = JSON.stringify({ version: 1, refs: { TEST: '${secret}' }, records: {} })
      process.send({ type, requestId, result: { op: 'decrypt', plaintext } }, () => process.exit(${String(status)}))
    })
  `)
  vi.mocked(spawn).mockImplementation((_command, _args, options) => {
    const child = actual.spawn(process.execPath, [fixture], options)
    peak = Math.max(peak, ++active)
    child.once('close', () => { active -= 1 })
    return child
  })
  const results = await Promise.allSettled([ctx.credentials.resolve(key), ctx.credentials.resolve(key)])
  expect(active).toBe(0)
  expect(peak).toBe(1)
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toContain(secret)
  const args = ['--hua-cli-credentials']
  if (userData) args.push(`--user-data-dir=${userData}`)
  expect(spawn).toHaveBeenCalledWith(process.execPath, args, expect.objectContaining({
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  }))
  expect(vi.mocked(spawn).mock.calls[0]?.[2]?.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
  for (const result of results) {
    if (status === 0) expect(result).toMatchObject({ status: 'fulfilled', value: { value: secret, source: 'keychain' } })
    else {
      expect(result).toMatchObject({ status: 'rejected', reason: denied })
      expect(JSON.stringify(result).includes(secret)).toBe(false)
      expect(inspect(result, { depth: null, showHidden: true }).includes(secret)).toBe(false)
    }
  }
})

it('waits for the active helper to exit and rejects queued reads when the provider stops', async () => {
  const { ctx, grant } = await setup()
  await writeFile(grant, 'permit')
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  const started = Promise.withResolvers<unknown>()
  let closed = false
  vi.mocked(spawn).mockImplementation((_command, _args, options) => {
    const child = actual.spawn(process.execPath, ['-e', "process.on('message', () => process.send({ ready: true }))"], options)
    child.once('message', started.resolve)
    child.once('close', () => { closed = true })
    return child
  })
  const results = Promise.allSettled([ctx.credentials.resolve(key), ctx.credentials.resolve(key)])
  await started.promise
  await ctx.fiber.dispose()
  expect(closed).toBe(true)
  expect(spawn).toHaveBeenCalledOnce()
  for (const result of await results) expect(result).toMatchObject({ status: 'rejected', reason: denied })
})
