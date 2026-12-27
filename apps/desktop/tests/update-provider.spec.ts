import { EventEmitter } from 'node:events'
import { UpdateState } from '../src/update-state.ts'
import type { DesktopUpdateProvider } from '../src/updates/electron-updater/provider.ts'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import type { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { expect, it, vi } from 'vitest'
import type { ReleaseDecision } from '../src/client-release.ts'
import { installDesktopUpdateProvider } from '../src/updates/electron-updater/provider.ts'
import { verifyDesktopArtifact } from '../src/updates/electron-updater/artifact.ts'

vi.mock('electron-updater', () => ({ default: { autoUpdater: {} } }))

const release = {
  version: '2.0.0', minimumVersion: '1.0.0', mandatory: false, notes: 'update',
  url: 'https://downloads.example.com/client/abc', length: 3,
  sha256: createHash('sha256').update('abc').digest('hex'), publishedAt: '2026-12-01T00:00:00Z',
}

it('keeps the signed URL and decision bound to each NSIS target without requesting YAML', async () => {
  const updater = {
    createProviderRuntimeOptions: () => ({
      executor: {} as ElectronHttpExecutor, platform: 'win32', isUseMultipleRangeRequest: false,
    }),
  }
  const check = vi.fn<() => Promise<ReleaseDecision>>()
    .mockResolvedValueOnce({ kind: 'optional', release })
    .mockResolvedValueOnce({ kind: 'mandatory', release: { ...release, url: release.url + '2', mandatory: true } })
    .mockResolvedValueOnce({ kind: 'none' })
  const provider = installDesktopUpdateProvider(updater as object as AppUpdater, () => '1.0.0', check)
  expect(updater).toMatchObject({ disableDifferentialDownload: true, disableWebInstaller: true })
  const first = await provider.getLatestVersion()
  const second = await provider.getLatestVersion()
  expect(first.files).toEqual([{ url: 'Hua-2.0.0-win-x64.exe', size: 3, sha2: release.sha256 }])
  expect(first).not.toHaveProperty('sha512')
  expect(provider.resolveFiles(first)[0]?.url.href).toBe(release.url)
  expect(provider.resolveFiles(second)[0]?.url.href).toBe(release.url + '2')
  expect(provider.decision(first).kind).toBe('optional')
  expect(provider.decision(second).kind).toBe('mandatory')
  expect(() => provider.resolveFiles({ ...first })).toThrow('unknown release')
  const empty = await provider.getLatestVersion()
  expect(empty.version).toBe('1.0.0')
  expect(provider.resolveFiles(empty)).toEqual([])
})

it.each(['length', 'replacement', 'missing'])('revokes the pending installer on %s mismatch', async (mode) => {
  const dir = await mkdtemp(join(tmpdir(), 'hua-artifact-'))
  const file = join(dir, 'installer.exe')
  const clear = vi.fn(() => rm(file, { force: true }))
  const updater = { downloadedUpdateHelper: { file, clear } } as object as AppUpdater
  try {
    await writeFile(file, 'abc')
    await verifyDesktopArtifact(updater, release)
    expect(clear).not.toHaveBeenCalled()
    if (mode === 'replacement') await writeFile(file, 'xyz')
    if (mode === 'missing') await rm(file)
    const expected = mode === 'length' ? { ...release, length: 4 } : release
    await expect(verifyDesktopArtifact(updater, expected)).rejects.toMatchObject({ code: 'HUA_UPDATE_ARTIFACT_INVALID' })
    expect(clear).toHaveBeenCalledOnce()
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('suppresses repeated failed targets until a manual check and persists the verified handoff before quitting', async () => {
  const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')
  const dir = await mkdtemp(join(tmpdir(), 'hua-install-'))
  const file = join(dir, 'installer.exe')
  const history = new UpdateState(dir)
  const from = '1.0.0'
  const quitAndInstall = vi.fn()
  const updater = Object.assign(new EventEmitter(), {
    clientPromise: Promise.resolve<DesktopUpdateProvider | undefined>(undefined),
    createProviderRuntimeOptions: () => ({ executor: {}, platform: 'win32', isUseMultipleRangeRequest: false }),
    async checkForUpdates() {
      const provider = await this.clientPromise
      if (!provider) throw new Error('missing provider')
      return { isUpdateAvailable: true, updateInfo: await provider.getLatestVersion() }
    },
    downloadUpdate: async () => { updater.emit('update-downloaded', release) },
    downloadedUpdateHelper: { file }, quitAndInstall,
  })
  const coordinator = new DesktopUpdateCoordinator(state => state, async () => true, updater as object as AppUpdater,
    () => true, () => from, undefined, 'stable', undefined, async () => ({ kind: 'optional', release }), history)
  try {
    await writeFile(file, 'abc')
    for (let index = 0; index < 2; index++) {
      await history.setInstallation({ from, to: release.version, sha256: release.sha256, startedAt: release.publishedAt })
      await history.beginStartup(from)
    }
    expect(await coordinator.check()).toEqual({ phase: 'idle' })
    expect(await coordinator.check(true)).toEqual({ phase: 'available', version: release.version })
    expect(await coordinator.download(release.version)).toMatchObject({ phase: 'ready' })
    const record = vi.spyOn(history, 'setInstallation').mockRejectedValueOnce(new Error('disk full'))
    expect(await coordinator.install(release.version)).toMatchObject({ phase: 'error', failedOperation: 'install' })
    expect(quitAndInstall).not.toHaveBeenCalled()
    await coordinator.install(release.version)
    expect(record).toHaveBeenCalledBefore(quitAndInstall)
    expect((await history.read()).installation).toMatchObject({ from, to: release.version, sha256: release.sha256 })
  } finally {
    coordinator.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
