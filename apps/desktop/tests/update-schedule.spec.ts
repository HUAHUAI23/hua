import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdater } from 'electron-updater'
import type { DesktopUpdateState } from '../src/ipc.ts'
import { UpdateSpaceError } from '../src/update-space.ts'
import { ClientReleaseError, type ReleaseDecision } from '../src/client-release.ts'
import type { DesktopUpdateProvider } from '../src/updates/electron-updater/provider.ts'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from '../src/update-schedule.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rm: vi.fn(actual.rm) }
})
vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: {} } }))
const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

const cleanup: (() => void)[] = []
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixture(jitter = 0, random = () => 0.5) {
  const checkForUpdates = vi.fn(async () => ({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } }))
  const events = new EventEmitter()
  const downloadUpdate = vi.fn(async () => {
    events.emit('update-downloaded', { version: '1.1.0-nightly.1' })
    return ['verified']
  })
  const updater = Object.assign(events, { checkForUpdates, downloadUpdate, quitAndInstall: vi.fn() }) as unknown as AppUpdater
  const states: DesktopUpdateState[] = []
  const coordinator = new DesktopUpdateCoordinator((state) => { states.push(state); return state }, async () => true,
    updater, () => true, () => '1.0.0')
  const schedule = new DesktopUpdateSchedule(coordinator, { intervalMs: 10_000, maxBackoffMs: 40_000, jitter }, random)
  cleanup.push(() => { schedule.dispose(); coordinator.dispose() })
  return { schedule, coordinator, states, checkForUpdates, downloadUpdate }
}

describe('ordinary update polling', () => {
  it('checks immediately, doubles failed delays up to the cap, and resets after success', async () => {
    const f = fixture()
    f.checkForUpdates.mockRejectedValue(new Error('offline'))
    await f.schedule.check()
    expect(f.checkForUpdates).toHaveBeenCalledTimes(1)
    for (const [delay, calls] of [[20_000, 2], [40_000, 3], [40_000, 4]] as const) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      await f.schedule.check()
      expect(f.checkForUpdates).toHaveBeenCalledTimes(calls - 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(f.checkForUpdates).toHaveBeenCalledTimes(calls)
    }
    expect(f.states).toEqual([])
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await f.schedule.check(true)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(6)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it.each([[0, 8_000, 32_000], [0.5, 10_000, 36_000], [0.9999, 12_000, 39_999]])(
    'samples jitter %s without exceeding the final backoff cap', async (sample, healthyDelay, cappedDelay) => {
      const f = fixture(0.2, () => sample)
      await f.schedule.check()
      await vi.advanceTimersByTimeAsync(healthyDelay - 1)
      expect(f.checkForUpdates).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(f.checkForUpdates).toHaveBeenCalledTimes(2)
      f.checkForUpdates.mockRejectedValue(new Error('offline'))
      await f.schedule.check(true)
      await f.schedule.check(true)
      await vi.advanceTimersByTimeAsync(cappedDelay - 1)
      expect(f.checkForUpdates).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(1)
      expect(f.checkForUpdates).toHaveBeenCalledTimes(5)
    },
  )

  it.each([
    [429, '30', 30_000],
    [503, 'Thu, 01 Jan 2026 00:00:35 GMT', 35_000],
    [429, 'invalid', 20_000],
    [503, '900', 40_000],
    [408, '30', 20_000],
  ] as const)('bounds automatic retry for HTTP %i with Retry-After %s', async (status, header, delay) => {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const f = fixture()
    f.checkForUpdates.mockRejectedValueOnce(new ClientReleaseError('HUA_UPDATE_UNAVAILABLE', status, header))
    await f.schedule.check()
    expect(f.states).toEqual([])
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('starts the delay at completion and joins a manual caller without hiding its failure', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>()
    f.checkForUpdates.mockImplementationOnce(() => pending.promise)
    const automatic = f.schedule.check()
    const manual = f.schedule.check(true)
    try {
      await vi.advanceTimersByTimeAsync(100_000)
      expect(f.checkForUpdates).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      pending.reject(new Error('offline'))
      await Promise.all([automatic, manual])
    }
    expect(f.states).toEqual([expect.objectContaining({ phase: 'error', failedOperation: 'check' })])
    await vi.advanceTimersByTimeAsync(19_999)
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('checks once on overdue resume when the monotonic clock paused during sleep', async () => {
    const f = fixture()
    f.schedule.start()
    vi.setSystemTime(Date.now() + 29_999)
    await f.schedule.resume()
    expect(f.checkForUpdates).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 1)
    await f.schedule.resume()
    await f.schedule.resume()
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('ignores wall-clock changes and lets policy arrival bypass the automatic deadline silently', async () => {
    const f = fixture()
    await f.schedule.check()
    vi.setSystemTime(Date.now() + 86_400_000)
    await f.schedule.check()
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    f.checkForUpdates.mockRejectedValue(new Error('offline'))
    await f.schedule.check(false, true)
    expect(f.states).toEqual([{ phase: 'idle' }])
    vi.setSystemTime(Date.now() - 172_800_000)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('never downloads automatically or retargets a downloaded version during polling', async () => {
    const f = fixture()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-nightly.1' } })
    await f.schedule.check()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    await f.coordinator.download('1.1.0-nightly.1')
    await vi.advanceTimersByTimeAsync(50_000)
    await f.schedule.check(true)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.coordinator.state).toEqual({ phase: 'ready', version: '1.1.0-nightly.1' })
  })

  it('retains a failed download for user retry without automatic transfers', async () => {
    const f = fixture()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-nightly.1' } })
    await f.schedule.check()
    f.downloadUpdate.mockRejectedValue(new Error('disk full'))
    await f.coordinator.download('1.1.0-nightly.1')
    await vi.advanceTimersByTimeAsync(50_000)
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.coordinator.state).toMatchObject({ phase: 'error', failedOperation: 'download' })
  })

  it('clears its timer and does not rearm after a pending check settles during disposal', async () => {
    const f = fixture()
    await f.schedule.check()
    expect(vi.getTimerCount()).toBe(1)
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>()
    const started = Promise.withResolvers<undefined>()
    f.checkForUpdates.mockImplementationOnce(() => { started.resolve(undefined); return pending.promise })
    const checking = f.schedule.check(true)
    try {
      await started.promise
      f.schedule.dispose()
      f.coordinator.dispose()
      await expect(f.schedule.check(true)).rejects.toThrow('disposed')
    } finally {
      pending.resolve({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
      await checking
    }
    expect(vi.getTimerCount()).toBe(0)
    expect(f.states).toEqual([{ phase: 'idle' }])
    await vi.advanceTimersByTimeAsync(100_000)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(2)
  })
})

function manifestFixture(mandatory = false) {
  const pending = mkdtempSync(join(tmpdir(), 'hua-update-pending-'))
  cleanup.push(() => { rmSync(pending, { recursive: true, force: true }) })
  const file = import.meta.filename
  const bytes = readFileSync(file)
  const release = {
    version: '2.0.0', minimumVersion: '1.0.0', mandatory, notes: '', publishedAt: '2026-12-01T00:00:00Z',
    url: 'https://downloads.example.com/client', length: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
  const check = vi.fn<() => Promise<ReleaseDecision>>()
    .mockResolvedValue({ kind: mandatory ? 'mandatory' : 'optional', release })
  class Token {
    cancelled = false
    cancel() { this.cancelled = true }
  }
  const token = new Token()
  const space = vi.fn<(operation: number | 'install') => Promise<void>>().mockResolvedValue(undefined)
  class Updater extends EventEmitter {
    clientPromise!: Promise<DesktopUpdateProvider>
    downloadedUpdateHelper = { get file() { return file }, cacheDirForPendingUpdate: pending, clear: vi.fn() }
    createProviderRuntimeOptions() { return { platform: 'win32', isUseMultipleRangeRequest: false } }
    async checkForUpdates() {
      return { cancellationToken: token, isUpdateAvailable: true, updateInfo: await (await this.clientPromise).getLatestVersion() }
    }

    downloadUpdate = vi.fn(async () => { this.emit('update-downloaded', release) })
    quitAndInstall = vi.fn()
  }
  const updater = new Updater()
  const publish = vi.fn((state: DesktopUpdateState) => state)
  const coordinator = new DesktopUpdateCoordinator(publish, async () => true, updater as object as AppUpdater,
    () => true, () => '1.0.0', undefined, 'stable', undefined, check, undefined, space)
  const schedule = new DesktopUpdateSchedule(coordinator, { intervalMs: 10_000, maxBackoffMs: 40_000, jitter: 0 })
  cleanup.push(() => { schedule.dispose(); coordinator.dispose() })
  return { schedule, coordinator, updater, check, release, publish, token, space }
}

describe('signed manifest polling after a download attempt', () => {
  it.each(['ready', 'error'] as const)('detects a newer mandatory release after %s without downloading it', async (phase) => {
    const { schedule, coordinator, updater, check, release } = manifestFixture()
    await schedule.check()
    if (phase === 'error') updater.downloadUpdate.mockRejectedValueOnce(new Error('disk full'))
    const state = await coordinator.download(release.version)
    expect(state.phase).toBe(phase)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(check).toHaveBeenCalledTimes(2)
    expect(coordinator.state).toEqual(state)
    expect(coordinator.mandatory).toBe(false)
    check.mockResolvedValue({ kind: 'mandatory', release: { ...release, version: '2.0.1', mandatory: true } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(coordinator.mandatory).toBe(true)
    expect(coordinator.state).toEqual({ phase: 'available', version: '2.0.1' })
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    await expect(coordinator.install(release.version)).rejects.toThrow('not ready')
  })

  it('lifts the mandatory flag and keeps the same installer ready on the next poll', async () => {
    const { schedule, coordinator, updater, check, release, publish } = manifestFixture(true)
    await schedule.check()
    await coordinator.download(release.version)
    expect(coordinator.mandatory).toBe(true)
    publish.mockClear()
    check.mockResolvedValue({ kind: 'optional', release: { ...release, mandatory: false } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(coordinator.mandatory).toBe(false)
    expect(publish).toHaveBeenCalledWith({ phase: 'ready', version: release.version })
    expect(updater.downloadUpdate).toHaveBeenCalledOnce()
    expect((await coordinator.install(release.version)).phase).toBe('installing')
  })

  it('returns a manual check failure while keeping the staged installer usable offline', async () => {
    const { schedule, coordinator, check, release, publish } = manifestFixture()
    await schedule.check()
    await coordinator.download(release.version)
    publish.mockClear()
    check.mockRejectedValue(new Error('offline'))
    expect(await schedule.check(true)).toMatchObject({ phase: 'error', failedOperation: 'check', message: 'offline' })
    expect(publish).not.toHaveBeenCalled()
    expect(coordinator.state).toEqual({ phase: 'ready', version: release.version })
    expect((await coordinator.install(release.version)).phase).toBe('installing')
  })
})

describe('ordinary update polling disposal', () => {
  it('does not start queued network work after disposal', async () => {
    const f = fixture()
    const pending = f.schedule.check()
    f.schedule.dispose()
    await expect(pending).rejects.toThrow('disposed')
    expect(f.checkForUpdates).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('ordinary update polling configuration', () => {
  it('resolves defaults and supports an explicit interval longer than the default backoff cap', () => {
    expect(resolveDesktopUpdateScheduleConfig({})).toEqual({ intervalMs: 21_600_000, maxBackoffMs: 21_600_000, jitter: 0 })
    expect(resolveDesktopUpdateScheduleConfig({ DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS: '28800000' }))
      .toEqual({ intervalMs: 28_800_000, maxBackoffMs: 28_800_000, jitter: 0 })
  })

  it.each([
    ['INTERVAL_MS', '0'], ['INTERVAL_MS', '1.5'], ['INTERVAL_MS', '2147483648'], ['INTERVAL_MS', ''],
    ['MAX_BACKOFF_MS', '1000'], ['MAX_BACKOFF_MS', 'Infinity'],
    ['JITTER', '-0.1'], ['JITTER', '1.1'], ['JITTER', 'NaN'],
  ])('rejects invalid %s=%s at configuration load', (suffix, value) => {
    expect(() => resolveDesktopUpdateScheduleConfig({ [`DSH_DESKTOP_UPDATE_CHECK_${suffix}`]: value })).toThrow()
  })
})

it('keeps the last signed decision and reports a rejected manifest only to the caller', async () => {
  const f = manifestFixture(true)
  const available = await f.coordinator.check()
  f.check.mockRejectedValue(new ClientReleaseError('HUA_UPDATE_MANIFEST_INVALID'))
  for (const manual of [false, true]) {
    expect(await f.coordinator.check(manual)).toMatchObject({ invalidManifest: true })
    expect(f.coordinator.state).toBe(available)
    expect(f.coordinator.mandatory).toBe(true)
  }
  expect(f.publish).toHaveBeenCalledOnce()
})

it('honors cancellation during artifact verification without progress events', async () => {
  const f = manifestFixture(true)
  const { version } = f.release
  await f.coordinator.check()
  const helper = f.updater.downloadedUpdateHelper
  const path = join(helper.cacheDirForPendingUpdate, 'installer.exe')
  writeFileSync(path, 'installer')
  vi.spyOn(helper, 'file', 'get').mockImplementationOnce(() => {
    f.coordinator.cancelDownload(version)
    return import.meta.filename
  })
  expect(await f.coordinator.download(version)).toEqual({ phase: 'available', version })
  expect(f.token.cancelled).toBe(true)
  expect(helper.clear).toHaveBeenCalledOnce()
  expect(existsSync(path)).toBe(false)
  expect(f.publish).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'ready' }))
  await expect(f.coordinator.install(version)).rejects.toThrow('not ready')
})

it('reports a locked pending file after silent helper cleanup and retains the checked release', async () => {
  const f = manifestFixture(true)
  const { version } = f.release
  const helper = f.updater.downloadedUpdateHelper
  const path = join(helper.cacheDirForPendingUpdate, 'partial.exe')
  await f.coordinator.check()
  f.updater.downloadUpdate.mockImplementationOnce(async () => {
    writeFileSync(path, 'partial')
    f.coordinator.cancelDownload(version)
  })
  vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EPERM', path }))
  const state = await f.coordinator.download(version)
  expect(state).toMatchObject({ phase: 'error', version, failedOperation: 'download', downloadFailure: 'permission' })
  expect(state.technicalDetails).toContain(path)
  expect(helper.clear).toHaveBeenCalledOnce()
  expect(readFileSync(path, 'utf8')).toBe('partial')
  expect(f.coordinator.mandatory).toBe(true)
  expect((await f.coordinator.download(version)).phase).toBe('ready')
  expect(f.check).toHaveBeenCalledOnce()
})

it.each(['download', 'install'] as const)('reports failed cleanup after %s verification and requires a new download', async (stage) => {
  const f = manifestFixture(true)
  const { version, length } = f.release
  const helper = f.updater.downloadedUpdateHelper
  const path = join(helper.cacheDirForPendingUpdate, 'installer.exe')
  const valid = readFileSync(helper.file)
  vi.spyOn(helper, 'file', 'get').mockReturnValue(path)
  await f.coordinator.check()
  if (stage === 'install') {
    writeFileSync(path, valid)
    expect((await f.coordinator.download(version)).phase).toBe('ready')
  }
  writeFileSync(path, Buffer.alloc(length))
  vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EPERM', path }))
  const state = await f.coordinator[stage](version)
  expect(state).toMatchObject({ phase: 'error', failedOperation: 'download', downloadFailure: 'permission' })
  expect(state.invalidArtifact).toBeUndefined()
  expect(state.technicalDetails).toContain(path)
  expect(helper.clear).toHaveBeenCalledOnce()
  expect(existsSync(path)).toBe(true)
  expect(f.coordinator.mandatory).toBe(true)
  await expect(f.coordinator.install(version)).rejects.toThrow('not ready')
  expect(f.updater.quitAndInstall).not.toHaveBeenCalled()
  expect(await f.coordinator.download(version)).toMatchObject({ invalidArtifact: true })
  expect(existsSync(path)).toBe(false)
  writeFileSync(path, valid)
  expect((await f.coordinator.download(version)).phase).toBe('ready')
})

it('cancels a transfer, clears pending bytes and retries with a fresh token', async () => {
  const f = manifestFixture(true)
  const { version } = f.release
  await f.coordinator.check()
  f.updater.downloadUpdate.mockImplementationOnce(async () => {
    f.coordinator.cancelDownload('stale')
    expect(f.token.cancelled).toBe(false)
    f.coordinator.cancelDownload(version)
    throw new Error('cancelled')
  })
  expect(await f.coordinator.download(version)).toEqual({ phase: 'available', version })
  expect(f.token.cancelled).toBe(true)
  expect(f.updater.downloadedUpdateHelper.clear).toHaveBeenCalledOnce()
  expect(f.coordinator.mandatory).toBe(true)
  expect((await f.coordinator.download(version)).phase).toBe('ready')
  expect(f.updater.downloadUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ cancelled: false }))
})

it('checks signed length before transfer and preserves the installer when backup space runs out', async () => {
  const f = manifestFixture()
  const { version, length } = f.release
  await f.coordinator.check()
  f.space.mockRejectedValueOnce(new UpdateSpaceError(1))
  expect(await f.coordinator.download(version)).toMatchObject({ failedOperation: 'download', missingBytes: 1 })
  expect(f.space).toHaveBeenCalledWith(length)
  expect(f.updater.downloadUpdate).not.toHaveBeenCalled()
  await f.coordinator.download(version)
  f.space.mockRejectedValueOnce(new UpdateSpaceError(123))
  expect(await f.coordinator.install(version)).toMatchObject({ failedOperation: 'install', missingBytes: 123 })
  expect(f.space).toHaveBeenLastCalledWith('install')
  expect(f.updater.quitAndInstall).not.toHaveBeenCalled()
  await f.coordinator.install(version)
  expect(f.updater.quitAndInstall).toHaveBeenCalledOnce()
  expect(f.updater.downloadUpdate).toHaveBeenCalledOnce()
})

it('keeps repeated checksum failures retryable without reprompting on automatic checks', async () => {
  const f = manifestFixture()
  await f.coordinator.check()
  f.updater.downloadUpdate.mockRejectedValue(Object.assign(new Error('checksum'), { code: 'ERR_CHECKSUM_MISMATCH' }))
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await f.coordinator.download(f.release.version)).toMatchObject({ invalidArtifact: true })
  }
  f.publish.mockClear()
  await f.coordinator.check()
  expect(f.publish).not.toHaveBeenCalled()
  expect(f.updater.downloadUpdate).toHaveBeenCalledTimes(2)
})
