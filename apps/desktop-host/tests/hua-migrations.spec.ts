/** Startup must stop before profile loading, even for a failure late in the migration list. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inspect } from 'node:util'
import { loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import { claimDesktopData, HuaDataStartupError, HuaProfileStartupError, loadDesktopProfile } from '../src/hua-profile.ts'

vi.mock('@deepseek-ai/dsh-app-boot', () => ({ loadProfileDirectory: vi.fn() }))

let home: string
let file: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hua-startup-'))
  file = join(home, 'hua.db')
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('DSH_CLIENT_VERSION', '0.5.0-beta.1')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  rmSync(home, { recursive: true, force: true })
})

it('reports a missing Hua bundle as a profile failure before loading the profile', async () => {
  vi.doMock('@hua/hua-base/migrations', () => {
    throw Object.assign(new Error("Cannot find package '@hua/hua-base'"), { code: 'ERR_MODULE_NOT_FOUND' })
  })
  try {
    const failure = await loadDesktopProfile(join(home, 'hua'), 'anchor').catch((error: unknown) => error)
    assert.instanceOf(failure, HuaProfileStartupError)
    expect(failure.failureKind).toBe('hua-profile')
    expect(failure.message).toContain('@hua/hua-base')
    expect(inspect(failure.cause)).toContain('ERR_MODULE_NOT_FOUND')
    expect(loadProfileDirectory).not.toHaveBeenCalled()
  } finally {
    vi.doUnmock('@hua/hua-base/migrations')
  }
})

it('reports the required backup space before loading plugins when the disk is full', async () => {
  const { HuaDbError } = await import('@hua/hua-base/migrations')
  const requiredBytes = 513 * 1024 * 1024
  const cause = Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  vi.doMock('@hua/hua-base/migrations', () => ({
    HuaDbError,
    upgradeHuaDatabase() {
      throw new HuaDbError('backup failed', 'HUA_DB_BACKUP_FAILED', { cause }, undefined, undefined, requiredBytes)
    },
  }))
  try {
    await expect(loadDesktopProfile(join(home, 'hua'), 'anchor')).rejects.toMatchObject({
      failure: { failureKind: 'hua-data', code: 'HUA_DB_BACKUP_FAILED', requiredBytes },
    })
    expect(loadProfileDirectory).not.toHaveBeenCalled()
  } finally {
    vi.doUnmock('@hua/hua-base/migrations')
  }
})

it('rolls back earlier modules and stops before loading the profile on migration failure', async () => {
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE asset_image_requests (original TEXT)')
  db.close()
  await expect(loadDesktopProfile(join(home, 'hua'), 'anchor')).rejects.toMatchObject({
    failure: { failureKind: 'hua-data', code: 'HUA_DB_MIGRATION_FAILED', module: 'asset_image_requests', version: 1 },
  })
  expect(loadProfileDirectory).not.toHaveBeenCalled()
  const check = new DatabaseSync(file, { readOnly: true })
  try {
    expect(check.prepare('SELECT * FROM hua_migrations').all()).toEqual([])
    expect(check.prepare("SELECT name FROM sqlite_schema WHERE name='media_objects'").get()).toBeUndefined()
  } finally {
    check.close()
  }
})

it('rejects a corrupt SQLite file before profile loading', async () => {
  writeFileSync(file, 'corrupt database')
  await expect(loadDesktopProfile(join(home, 'hua'), 'anchor')).rejects.toMatchObject({
    failure: { failureKind: 'hua-data', code: 'HUA_DB_CORRUPT' },
  })
  expect(loadProfileDirectory).not.toHaveBeenCalled()
})

it('loads the Hua profile only after committing the tool migrations', async () => {
  await loadDesktopProfile(join(home, 'hua'), 'anchor')
  expect(loadProfileDirectory).toHaveBeenCalledWith('dsh', join(home, 'hua'), 'anchor')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    expect(db.prepare("SELECT version FROM hua_migrations WHERE module='asset_image_requests'").get()).toMatchObject({ version: 1 })
  } finally {
    db.close()
  }
})

it('does not open a Hua database for other profiles', async () => {
  vi.stubEnv('DSH_CLIENT_VERSION', undefined)
  await loadDesktopProfile(join(home, 'desktop'), 'anchor')
  expect(loadProfileDirectory).toHaveBeenCalledWith('dsh', join(home, 'desktop'), 'anchor')
  expect(() => new DatabaseSync(file, { readOnly: true })).toThrow()
})

it('records the installed version only on explicit confirmation', async () => {
  await loadDesktopProfile(join(home, 'hua'), 'anchor')
  const { confirmHuaStartup } = await import('@hua/hua-base/migrations')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const query = db.prepare("SELECT value FROM hua_meta WHERE key='app_version'")
    expect(query.get()).toBeUndefined()
    confirmHuaStartup('0.5.0-beta.1')
    expect(query.get()).toMatchObject({ value: '0.5.0-beta.1' })
  } finally {
    db.close()
  }
})

it.each([
  { holder: { program: 'cli', pid: 1 } as const, failure: { failureKind: 'hua-data', code: 'HUA_DB_IN_USE', program: 'cli' } },
  { holder: undefined, failure: { failureKind: 'hua-data', code: 'HUA_DB_IN_USE' } },
])('names the program using the data directory to the shell', async ({ holder, failure }) => {
  const { HuaDataInUseError } = await import('@hua/hua-base/migrations')
  const claimHuaData = vi.fn().mockRejectedValue(new HuaDataInUseError(file, holder))
  vi.doMock('@hua/hua-base/migrations', () => ({ HuaDataInUseError, claimHuaData }))
  try {
    const error = await claimDesktopData(join(home, 'hua')).catch((reason: unknown) => reason)
    assert.instanceOf(error, HuaDataStartupError)
    expect(error.failure).toEqual(failure)
    expect(claimHuaData).toHaveBeenCalledExactlyOnceWith('desktop', 20_000)
    await claimDesktopData(join(home, 'desktop'))
    expect(claimHuaData).toHaveBeenCalledOnce()
  } finally {
    vi.doUnmock('@hua/hua-base/migrations')
  }
})

it('reports a data directory it cannot lock as a database open failure', async () => {
  vi.stubEnv('HUA_HOME', join(file, 'below-a-file'))
  writeFileSync(file, '')
  await expect(claimDesktopData(join(home, 'hua'))).rejects.toMatchObject({
    failure: { failureKind: 'hua-data', code: 'HUA_DB_OPEN_FAILED' },
  })
})
