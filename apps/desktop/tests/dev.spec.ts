import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { startHuaMockLlmServer } from '../scripts/hua-mock-llm.ts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prepareDevelopmentApp } from '../scripts/development-app.ts'

const state = vi.hoisted(() => ({ nativeStatus: 0, closeMock: vi.fn(async () => {}) }))
vi.mock('../scripts/hua-mock-llm.ts', () => ({
  startHuaMockLlmServer: vi.fn(async () => ({ baseURL: 'http://127.0.0.1:40123', port: 40123, close: state.closeMock })),
}))

vi.mock('node:child_process', async (importOriginal) => {
  const { EventEmitter } = await import('node:events')
  return {
    ...await importOriginal<typeof import('node:child_process')>(),
    execFileSync: vi.fn(() => '24.17.0'),
    spawn: vi.fn((_command: string, args: readonly string[]) => {
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('exit', args.includes('build:native') ? state.nativeStatus : 0, null))
      return child
    }),
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    existsSync: vi.fn(() => true),
    readdirSync: vi.fn(() => []),
    readFileSync: vi.fn((path: string) => path.endsWith('brand.json')
      ? fs.readFileSync(path, 'utf8') : JSON.stringify({ version: '1.0.0' })),
  }
})
vi.mock('node:module', () => ({ createRequire: () => () => 'fixture-electron' }))
vi.mock('../scripts/development-app.ts', () => ({ prepareDevelopmentApp: vi.fn(() => 'fixture-macos-launcher') }))
vi.mock('../scripts/development-project.ts', () => ({ prepareDevelopmentProject: vi.fn() }))
vi.mock('../scripts/prepare-primary-runtime.ts', () => ({ prepareDevelopmentPrimaryRuntime: vi.fn(async () => '/fixture/runtime') }))
vi.mock('../scripts/native-package-builds.mjs', () => ({
  buildNativePackage: vi.fn(), nativeBuildEnvironment: vi.fn(), nativePackageBuildAt: vi.fn(),
}))

beforeEach(() => {
  vi.stubEnv('HUA_HOME', undefined)
  vi.stubEnv('HUA_DESKTOP_PROFILE_DIR', undefined)
  vi.stubEnv('HUA_MODEL_MODE', undefined)
  vi.stubEnv('HUA_PORT_BASE', undefined)
  vi.stubEnv('HUA_MOCK_LLM_PORT', undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  state.nativeStatus = 0
})

async function develop(platform: 'darwin' | 'win32' | 'linux', skipBuild = false) {
  const host = process
  const argv = host.argv
  // Node's parseArgs reads the native process object, not the stubbed global.
  host.argv = ['node', 'dev.ts', ...(skipBuild ? ['--skip-build'] : [])]
  vi.stubGlobal('process', {
    ...host, platform, arch: 'x64', exitCode: undefined,
    env: { ...process.env, npm_execpath: 'fixture-pnpm.cjs' },
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    vi.resetModules()
    await import('../scripts/dev.ts')
    expect(error).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
    return { calls: vi.mocked(spawn).mock.calls, warnings: [...warning.mock.calls] }
  } finally {
    vi.unstubAllGlobals()
    host.argv = argv
    log.mockRestore(); warning.mockRestore(); error.mockRestore()
  }
}

it.each(['darwin', 'win32'] as const)('builds the native addons before launching the %s development runtime', async (platform) => {
  const { calls } = await develop(platform)
  expect(calls.slice(0, -1).map(call => call[1])).toEqual([
    ['fixture-pnpm.cjs', 'run', 'build:artifacts'],
    ['fixture-pnpm.cjs', 'run', 'build'],
    ['fixture-pnpm.cjs', 'run', 'build:native'],
  ])
  expect(calls.at(-1)![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron')
  expect(prepareDevelopmentApp).toHaveBeenCalledTimes(platform === 'darwin' ? 1 : 0)
})

it.each(['darwin', 'win32'] as const)('keeps --skip-build from compiling native addons on %s', async (platform) => {
  const { calls } = await develop(platform, true)
  expect(calls).toHaveLength(1)
  expect(calls[0]![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron')
})

it.each(['darwin', 'win32'] as const)('reports a native build failure and still launches development on %s', async (platform) => {
  state.nativeStatus = 1
  const { calls, warnings } = await develop(platform)
  expect(warnings).toHaveLength(1)
  expect(warnings[0]![0]).toContain('build:native exited with 1')
  expect(calls.at(-1)![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-electron')
})

it('prepares the Linux development runtime before launching Electron without release packaging', async () => {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  const { calls } = await develop('linux')
  expect(calls.slice(0, -1).map(call => call[1])).toEqual([
    ['fixture-pnpm.cjs', 'run', 'build:artifacts'],
    ['fixture-pnpm.cjs', 'run', 'build'],
  ])
  expect(calls.at(-1)?.[0]).toBe('fixture-electron')
  const runtime = await import('../scripts/prepare-primary-runtime.ts')
  expect(runtime.prepareDevelopmentPrimaryRuntime).toHaveBeenCalledWith('linux-x64')
  expect(calls.at(-1)?.[2]?.env?.HUA_DESKTOP_PROFILE_DIR).toMatch(/profiles[\\/]hua$/u)
  expect(startHuaMockLlmServer).not.toHaveBeenCalled()
})

it('passes the Hua profile and mock overlay to Electron and closes the mock after exit', async () => {
  const home = resolve('fixture-hua-home')
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('HUA_MODEL_MODE', 'mock')
  vi.stubEnv('HUA_PORT_BASE', '3100')

  const { calls } = await develop('linux', true)

  expect(startHuaMockLlmServer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ host: '127.0.0.1', port: 3140 }))
  expect(calls.at(-1)?.[2]).toMatchObject({ env: {
    HUA_DESKTOP_PROFILE_DIR: join(home, 'profiles', 'hua'),
    HUA_DESKTOP_MODEL_PATCH: resolve('hua', 'profiles', 'hua', 'mock.patch.yml'),
    HUA_MOCK_LLM_URL: 'http://127.0.0.1:40123',
  } })
  expect(state.closeMock).toHaveBeenCalledOnce()
  expect(state.closeMock.mock.invocationCallOrder[0]!).toBeGreaterThan(vi.mocked(spawn).mock.invocationCallOrder[0]!)
})
