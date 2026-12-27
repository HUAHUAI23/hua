import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { checkInstallSpace, updateSpaceCheck } from '../src/update-space.ts'

vi.mock('original-fs', async () => ({ default: await import('node:fs') }))

const reserve = 512 * 1024 ** 2
let root: string
let available: number

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'hua-update-space-'))
  const stats = await fs.statfs(root)
  vi.spyOn(fs, 'statfs').mockImplementation(async () => Object.assign(stats, { bsize: 1, bavail: available }))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

it('reserves 512 MiB in the updater cache in addition to the signed length', async () => {
  const pending = join(root, 'pending')
  const updater = { getOrCreateDownloadHelper: async () => ({ cacheDirForPendingUpdate: pending }) }
  const check = updateSpaceCheck(updater as object as AppUpdater, root)
  available = reserve + 19
  await expect(check(20)).rejects.toMatchObject({ missingBytes: 1 })
  expect(fs.statfs).toHaveBeenCalledWith(pending)
  available++
  await check(20)
})

it('counts nested installation files and the database, allowing a missing database', async () => {
  const installation = join(root, 'app')
  await fs.mkdir(join(installation, 'resources'), { recursive: true })
  await fs.writeFile(join(installation, 'resources', 'app.asar'), '1234')
  await fs.writeFile(join(installation, 'hua.exe'), '12')
  available = reserve + 6
  await checkInstallSpace(fs, installation, root)
  await fs.writeFile(join(root, 'hua.db'), '123')
  await expect(checkInstallSpace(fs, installation, root)).rejects.toMatchObject({ missingBytes: 3 })
  available += 3
  await checkInstallSpace(fs, installation, root)
})
