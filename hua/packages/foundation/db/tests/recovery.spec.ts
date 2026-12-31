import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Config, HuaDatabase, resolveConfig } from '../src/index.ts'
import { planDataRestart } from '../src/recovery.ts'

vi.mock('node:fs', { spy: true })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'hua-old-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const home = join(root, 'data')
  const config = resolveConfig(Config({}), { HUA_HOME: home })
  const workspace = join(root, 'work.txt')
  writeFileSync(workspace, '作品')
  mkdirSync(join(home, 'media'), { recursive: true })
  writeFileSync(join(home, 'media', 'original'), '素材')
  const db = new DatabaseSync(config.path)
  db.exec('CREATE TABLE hua_meta (key TEXT PRIMARY KEY, value TEXT)')
  db.close()
  return { home, config, workspace, plan: planDataRestart(home) }
}

it('按确认的日期路径保留整个旧目录，重开新库和重复确认都不影响旧数据', () => {
  const { home, config, workspace, plan } = fixture()
  expect(plan.archive).toMatch(/Hua-\d{4}-\d{2}-\d{2}/u)
  const original = readFileSync(config.path)
  expect(plan.run()).toEqual({ status: 'ready' })
  expect(readdirSync(home)).toEqual([])
  const db = HuaDatabase.open(config)
  const id = db.deviceId
  db.close()
  expect(plan.run()).toEqual({ status: 'changed' })
  const reopened = HuaDatabase.open(config)
  expect(reopened.deviceId).toBe(id)
  reopened.close()
  expect(readFileSync(join(plan.archive, 'hua.db'))).toEqual(original)
  expect(readFileSync(join(plan.archive, 'media', 'original'), 'utf8')).toBe('素材')
  expect(readFileSync(workspace, 'utf8')).toBe('作品')
})

it('同名保留目录已存在时不覆盖、不移动', () => {
  const { config, plan } = fixture()
  mkdirSync(plan.archive, { recursive: true })
  const failure = plan.run()
  expect(failure.status).toBe('failed')
  expect('reason' in failure && failure.reason).toContain('EEXIST')
  expect(readdirSync(plan.archive)).toEqual([])
  expect(readFileSync(config.path).length).toBeGreaterThan(0)
})

it('重命名本身失败时返回原因并保留原库', () => {
  const { config, plan } = fixture()
  vi.mocked(renameSync).mockImplementationOnce(() => { throw new Error('EBUSY') })
  expect(plan.run()).toEqual({ status: 'failed', reason: 'EBUSY' })
  expect(readFileSync(config.path).length).toBeGreaterThan(0)
})

it('改名后新目录创建失败也保留旧数据', () => {
  const { config, plan } = fixture()
  const original = readFileSync(config.path)
  vi.mocked(renameSync).mockImplementationOnce((from, to) => {
    const fs = process.getBuiltinModule('node:fs')
    fs.renameSync(from, to)
    writeFileSync(from, 'occupied')
  })
  expect(plan.run()).toMatchObject({ status: 'preserved' })
  expect(readFileSync(join(plan.archive, 'hua.db'))).toEqual(original)
})
