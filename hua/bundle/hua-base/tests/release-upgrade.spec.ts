/** 用交付版写入的本机数据库检查完整迁移清单和启动保护。 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { Config, HuaDatabase, resolveConfig, upgradeDatabase } from '@hua/db'
import { expect, it, onTestFinished, vi } from 'vitest'
import { HUA_MIGRATIONS, upgradeHuaDatabase } from '../src/migrations.ts'

function install(revision: string) {
  const home = mkdtempSync(join(tmpdir(), 'hua-upgrade-'))
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })
  const config = resolveConfig(Config({}))
  const fixture = new URL(`../../../e2e/fixtures/upgrades/${revision}.db.gz`, import.meta.url)
  writeFileSync(config.path, gunzipSync(readFileSync(fixture)))
  return { home, ...config }
}

function snapshot(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    return {
      versions: db.prepare('SELECT module, max(version) AS version FROM hua_migrations GROUP BY module ORDER BY module').all(),
      canvas: db.prepare('SELECT id, title, project_id, session_id FROM canvases').all(),
      updates: db.prepare('SELECT seq, "update" FROM canvas_updates ORDER BY seq').all(),
      writing: db.prepare('SELECT title, episodes_json, revision FROM scripts').all(),
      knowledge: db.prepare('SELECT name, body FROM knowledge_entries').all(),
      history: db.prepare('SELECT id, status, attempt FROM gen_tasks').all(),
    }
  } finally {
    db.close()
  }
}

it.each(['24d0b4c84', '2fc622f49', '56b5875a0'])('%s 升级前备份，重启无改动，旧版迁移清单拒绝新库', revision => {
  const config = install(revision)
  const before = snapshot(config.path)
  const versions = new Map(before.versions.map(row => [row.module, Number(row.version)]))
  const previous = HUA_MIGRATIONS.filter(entry => versions.has(entry.module)).map(({ module, migrations }) => ({
    module, migrations: migrations.slice(0, versions.get(module)),
  }))

  const { backupFile, applied } = upgradeHuaDatabase('1.0.0')
  expect(applied).toContainEqual({ module: 'knowledge', version: 2 })
  expect(snapshot(backupFile!)).toEqual(before)
  const after = snapshot(config.path)
  expect(after).toEqual({ ...before, versions: HUA_MIGRATIONS.map(({ module, migrations }) => ({
    module, version: migrations.length,
  })).sort((a, b) => a.module.localeCompare(b.module)) })
  expect(upgradeHuaDatabase('1.0.0')).toEqual({ applied: [] })

  const bytes = readFileSync(config.path)
  const db = HuaDatabase.open(config)
  try {
    expect(() => upgradeDatabase(db, previous, '0.2.3-alpha.4')).toThrow(expect.objectContaining({
      code: 'HUA_DB_MODULE_TOO_NEW', message: expect.stringContaining('newer than supported'),
    }))
  } finally {
    db.close()
  }
  expect(readFileSync(config.path).equals(bytes)).toBe(true)
  expect(readdirSync(config.backupDirectory)).toHaveLength(1)
})

it('工作区和知识库迁移中途退出，重开仍能从原库升级', () => {
  const { home, path, backupDirectory } = install('24d0b4c84')
  const before = snapshot(path)
  const child = spawnSync(process.execPath, [
    '--import', 'tsx/esm', fileURLToPath(new URL('./interrupt-upgrade.ts', import.meta.url)),
  ], { env: { ...process.env, HUA_HOME: home }, encoding: 'utf8', timeout: 30_000 })
  expect(child.status, child.error?.message ?? child.stderr).toBe(86)
  expect(snapshot(path)).toEqual(before)
  const backup = join(backupDirectory, 'pre-update-0.2.3-alpha.4-1.0.0.db')
  expect(snapshot(backup)).toEqual(before)
  expect(upgradeHuaDatabase('1.0.0').applied).toContainEqual({ module: 'canvas', version: 8 })
  expect(snapshot(backup)).toEqual(before)
  expect(upgradeHuaDatabase('1.0.0')).toEqual({ applied: [] })
}, 40_000)
