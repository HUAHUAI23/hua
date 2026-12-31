import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Config, HuaDatabase, resolveConfig } from '../src/index.ts'
import { tryDataLock } from '../src/data-lock.ts'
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

it('改名时目录内的 SQLite 锁已关闭，其他进程仍不能打开旧库', () => {
  const { home, config, plan } = fixture()
  const exec = vi.spyOn(DatabaseSync.prototype, 'exec')
  onTestFinished(() => { exec.mockRestore() })
  const module = new URL('../src/data-lock.ts', import.meta.url).href
  vi.mocked(renameSync).mockImplementationOnce((from, to) => {
    const locks = exec.mock.contexts.filter((connection, index): connection is DatabaseSync =>
      connection instanceof DatabaseSync && Boolean(exec.mock.calls[index]?.[0].includes('BEGIN EXCLUSIVE')))
    expect(locks).toHaveLength(2)
    expect(locks.filter(connection => connection.isOpen).map(connection => connection.location()))
      .toEqual([realpathSync(join(dirname(home), '.data.restart.lock'))])
    expect(existsSync(config.path + '.lock.json')).toBe(false)
    const result = execFileSync(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '--eval', `
      import { tryDataLock } from ${JSON.stringify(module)}
      const lock = tryDataLock(process.argv[1], 'cli')
      console.log(lock.release ? 'held' : 'busy')
      lock.release?.()
    `, config.path], { encoding: 'utf8' })
    expect(result.trim()).toBe('busy')
    process.getBuiltinModule('node:fs').renameSync(from, to)
    expect(tryDataLock(config.path, 'web').release).toBeUndefined()
    expect(existsSync(home)).toBe(false)
  })
  expect(plan.run()).toEqual({ status: 'ready' })
  expect(readdirSync(home)).toEqual([])
  expect(readFileSync(join(plan.archive, 'media', 'original'), 'utf8')).toBe('素材')
})

it('首次恢复锁出现在普通启动取锁期间时，启动方释放内锁并重新检查占用', () => {
  const { home, config } = fixture()
  let guard: DatabaseSync | undefined
  vi.mocked(writeFileSync).mockImplementationOnce((...args) => {
    process.getBuiltinModule('node:fs').writeFileSync(...args)
    guard = new DatabaseSync(join(dirname(home), '.data.restart.lock'))
    guard.exec('BEGIN EXCLUSIVE')
  })
  try {
    expect(tryDataLock(config.path, 'web').release).toBeUndefined()
    expect(existsSync(config.path + '.lock.json')).toBe(false)
  } finally {
    guard?.close()
  }
  const next = tryDataLock(config.path, 'desktop')
  expect(next.release).toBeDefined()
  next.release?.()
})

it('首次恢复时另一进程在改名后先建出目录，该进程被拒绝，重建一次完成', async () => {
  const { home, config, plan } = fixture()
  const root = dirname(home)
  const gate = join(realpathSync(root), '.data.restart.lock')
  const go = join(root, 'go')
  const done = join(root, 'done')
  const module = new URL('../src/data-lock.ts', import.meta.url).href
  // 子进程在外锁出现前完成检查后停住，改名完成才继续取锁，固定出两个进程的交错顺序。
  const peer = spawn(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '--eval', `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const [path, gate, go, done] = process.argv.slice(1)
    const lstat = fs.lstatSync
    let paused = false
    fs.lstatSync = (target, options) => {
      const found = lstat(target, options)
      if (!paused && target === gate) {
        paused = true
        fs.writeSync(1, 'checked')
        const sleeper = new Int32Array(new SharedArrayBuffer(4))
        while (!fs.existsSync(go)) Atomics.wait(sleeper, 0, 0, 10)
      }
      return found
    }
    syncBuiltinESMExports()
    const { tryDataLock } = await import(${JSON.stringify(module)})
    const lock = tryDataLock(path, 'web')
    fs.writeFileSync(done + '.part', lock.release ? 'held' : 'busy')
    fs.renameSync(done + '.part', done)
    lock.release?.()
  `, config.path, gate, go, done], { stdio: ['ignore', 'pipe', 'inherit'] })
  onTestFinished(() => { peer.kill() })
  await once(peer.stdout, 'data')
  vi.mocked(renameSync).mockImplementationOnce((from, to) => {
    const fs = process.getBuiltinModule('node:fs')
    fs.renameSync(from, to)
    fs.writeFileSync(go, '')
    const sleeper = new Int32Array(new SharedArrayBuffer(4))
    const deadline = Date.now() + 3_000
    while (!fs.existsSync(done) && Date.now() < deadline) Atomics.wait(sleeper, 0, 0, 10)
    expect(readFileSync(done, 'utf8')).toBe('busy')
    expect(existsSync(home)).toBe(true)
  })
  expect(plan.run()).toEqual({ status: 'ready' })
  const db = HuaDatabase.open(config)
  db.close()
  expect(readFileSync(join(plan.archive, 'media', 'original'), 'utf8')).toBe('素材')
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
  expect(existsSync(dirname(plan.archive))).toBe(false)
  expect(readFileSync(config.path).length).toBeGreaterThan(0)
})

it('改名失败时不删除保留目录中同时写入的内容', () => {
  const { plan } = fixture()
  const other = join(dirname(plan.archive), 'other')
  vi.mocked(renameSync).mockImplementationOnce(() => {
    writeFileSync(other, 'keep')
    throw new Error('EBUSY')
  })
  expect(plan.run()).toEqual({ status: 'failed', reason: 'EBUSY' })
  expect(readFileSync(other, 'utf8')).toBe('keep')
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
