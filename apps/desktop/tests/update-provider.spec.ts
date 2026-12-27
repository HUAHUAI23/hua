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
