/** 在已构建的工作区中验证安装进程退出后的重试和数据保留。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'hua-web-upgrade-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const base = join(home, '.local/opt/hua-web')
  const data = join(home, '.hua-web')
  const dsh = join(data, 'dsh')
  const current = join(base, 'current')
  const modules = join(base, 'node_modules/@hua')
  mkdirSync(modules, { recursive: true })
  symlinkSync(resolve(import.meta.dirname, '../../packages/foundation/db'), join(modules, 'db'))
  symlinkSync(resolve(import.meta.dirname, '../../bundle/hua-base'), join(modules, 'hua-base'))
  mkdirSync(dsh, { recursive: true })

  function run(cwd, command, fault = '', failure) {
    const child = spawnSync(process.execPath, [join(import.meta.dirname, 'fixtures/interrupt.mjs'), command, fault], {
      cwd, env: { HOME: home, HUA_HOME: data, DSH_HOME: dsh }, input: 'RESTORE\n', encoding: 'utf8', timeout: 30_000,
    })
    if (child.error) throw child.error
    const expected = failure ? 1 : 0
    assert.equal(child.status, fault ? 86 : expected, command + ' ' + fault + '\n' + child.stdout + child.stderr)
    if (failure) assert.match(child.stderr, failure)
    return child.stderr
  }
  function install(version, fault, failure) {
    const payload = mkdtempSync(join(base, '.candidate-'))
    copyFileSync(join(import.meta.dirname, 'upgrade.mjs'), join(payload, 'upgrade.mjs'))
    writeFileSync(join(payload, 'version'), version)
    writeFileSync(join(payload, 'hua-web'), version)
    return run(payload, 'install', fault, failure)
  }
  function content(value) {
    const db = new DatabaseSync(join(data, 'hua.db'))
    try {
      if (value !== undefined) {
        db.exec('CREATE TABLE IF NOT EXISTS notes(value TEXT); DELETE FROM notes')
        db.prepare('INSERT INTO notes VALUES (?)').run(value)
        writeFileSync(join(dsh, 'note'), value)
      }
      return [db.prepare('SELECT value FROM notes').get().value, readFileSync(join(dsh, 'note'), 'utf8')]
    } finally {
      db.close()
    }
  }
  function check(version) {
    assert.equal(readlinkSync(current), version)
    assert.equal(readFileSync(join(home, '.local/bin/hua-web'), 'utf8'), version)
    assert.ok(!existsSync(join(base, 'pending.json')))
    assert.deepEqual(readdirSync(base).filter(name => name.startsWith('.removed-')), [])
    run(current, 'start')
  }
  return { base, current, install, content, check, command: (...args) => run(current, ...args) }
}

for (const point of ['before-publish', 'after-publish', 'after-switch']) {
  test('首装和卸载保留数据后重装可重试：' + point, t => {
    const app = fixture(t)
    app.install('1.0.0', point)
    app.install('1.0.0')
    app.check('1.0.0')
    app.content('保留')
    app.command('uninstall')
    app.install('1.0.0', point)
    app.install('1.0.0')
    app.check('1.0.0')
    assert.deepEqual(app.content(), ['保留', '保留'])
  })
}

for (const point of ['before-publish', 'after-publish']) {
  test('升级重试不使用上一次升级的快照：' + point, t => {
    const app = fixture(t)
    app.install('1.0.0')
    app.content('一')
    app.install('2.0.0')
    app.content('二')
    app.install('3.0.0', point)
    const message = app.command('rollback', '', /重新运行 3\.0\.0 的安装脚本/)
    assert.doesNotMatch(message, /hua-web rollback/)
    app.install('4.0.0', '', /重新运行 3\.0\.0 的安装脚本/)
    assert.equal(readlinkSync(app.current), '2.0.0')
    assert.deepEqual(app.content(), ['二', '二'])
    if (point === 'after-publish') app.install('3.0.0', 'after-retire')
    app.install('3.0.0')
    app.check('3.0.0')
    assert.deepEqual(app.content(), ['二', '二'])
    app.content('三')
    app.command('rollback')
    app.check('2.0.0')
    assert.deepEqual(app.content(), ['二', '二'])
  })
}

for (const point of ['before-migrate', 'after-switch']) {
  test('迁移阶段中断只允许恢复本次备份：' + point, t => {
    const app = fixture(t)
    app.install('1.0.0')
    app.content('一')
    app.install('2.0.0')
    app.content('二')
    app.install('3.0.0', point)
    app.command('start', '', /上次操作中断/)
    app.install('3.0.0', '', /hua-web rollback/)
    app.command('rollback')
    app.check('2.0.0')
    assert.deepEqual(app.content(), ['二', '二'])
  })
}

for (const point of ['after-last', 'before-retire', 'after-retire', 'after-clear']) {
  test('回退清理中断后可重装且不再次恢复数据：' + point, t => {
    const app = fixture(t)
    app.install('1.0.0')
    app.content('一')
    app.install('2.0.0')
    app.content('二')
    app.command('rollback', point)
    assert.deepEqual(app.content(), ['一', '一'])
    app.content('新增')
    app.install('2.0.0')
    app.check('2.0.0')
    assert.deepEqual(app.content(), ['新增', '新增'])
  })
}

test('重试拒绝无安装标记的同名目录', t => {
  const app = fixture(t)
  app.install('1.0.0', 'before-publish')
  const other = join(app.base, '1.0.0')
  mkdirSync(other)
  writeFileSync(join(other, 'user'), '保留')
  app.install('1.0.0', '', /无法确认安装目录/)
  assert.equal(readFileSync(join(other, 'user'), 'utf8'), '保留')
})
