/** HUA_WEB_RELEASE 指向包含本机压缩包、校验和及带版本号的安装脚本的目录。 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

const release = resolve(process.env.HUA_WEB_RELEASE)
const installer = join(release, 'install-hua-web.sh')
const target = (process.platform === 'darwin' ? 'mac' : process.platform) + '-' + process.arch
const archive = readdirSync(release).find(file => file.endsWith('-' + target + '.tar.gz'))
assert.ok(archive, '缺少本机压缩包 ' + target)

test('干净环境校验安装、离线插件、升级、恢复和保留数据重装', { timeout: 480_000 }, async () => {
  const home = mkdtempSync('/tmp/hua-web-test-')
  const base = join(home, '.local/opt/hua-web')
  const current = join(base, 'current')
  const data = join(home, '.hua-web')
  const dsh = join(data, 'dsh')
  const launcher = join(home, '.local/bin/hua-web')
  const env = { HOME: home, PATH: '/usr/bin:/bin' }
  const options = { cwd: home, env, encoding: 'utf8', timeout: 120_000, stdio: 'pipe' }
  const run = (...args) => execFileSync(launcher, args, options)
  const install = () => execFileSync('sh', [installer, release], options)
  const database = (file, sql) => {
    const db = new DatabaseSync(file)
    try {
      if (sql) db.exec(sql)
      return db.prepare('SELECT value FROM web_test').get().value
    } finally {
      db.close()
    }
  }
  let running
  let closed
  async function start() {
    running = spawn(launcher, ['start', '--port', '0'], { cwd: home, env, stdio: ['ignore', 'pipe', 'inherit'] })
    closed = once(running, 'close')
    const timer = setTimeout(() => running.kill('SIGKILL'), 90_000)
    try {
      for await (const line of createInterface({ input: running.stdout })) {
        if (line.startsWith('hua: ')) {
          const page = await fetch(new URL('/auth', line.slice(5)), { signal: AbortSignal.timeout(5000) })
          assert.match(await page.text(), /设置访问密码/)
          return
        }
      }
      assert.fail('正式浏览器版未能启动')
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    execFileSync('sh', ['-c', '! command -v pnpm'], options)
    writeFileSync(join(home, archive), 'damaged')
    writeFileSync(join(home, archive + '.sha256'), readFileSync(join(release, archive + '.sha256')))
    assert.throws(() => execFileSync('sh', [installer, home], options), /SHA-256/)
    assert.equal(existsSync(current), false)
    assert.match(install(), /已安装 hua Web /)
    const version = readlinkSync(current)
    const media = join(home, 'sample.wav')
    const ff = join(current, 'ffmpeg/bin')
    execFileSync(join(ff, 'ffmpeg'), ['-f', 'lavfi', '-i', 'anullsrc', '-t', '0.1', media], options)
    assert.match(execFileSync(join(ff, 'ffprobe'), ['-v', 'error', '-show_streams', media], options), /codec_type=audio/)
    // 用同一发行包模拟上一个版本，只修改版本标识。升级仍走发行脚本完整的校验和启动路径。
    const old = '0.0.0-previous'
    renameSync(join(base, version), join(base, old))
    rmSync(current)
    symlinkSync(old, current)
    writeFileSync(join(current, 'version'), old + '\n')
    writeFileSync(join(current, '.hua-web'), old)
    await start()
    assert.throws(() => run('start'), /正在运行或管理中/)
    run('stop')
    assert.deepEqual(await closed, [0, null])
    const plugin = join(home, 'plugin')
    mkdirSync(plugin)
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name: 'web-smoke-plugin', version: '1.0.0', type: 'module', exports: './index.js', dsh: { bundle: { patch: './bundle.yml' } },
    }))
    writeFileSync(join(plugin, 'index.js'), 'export function apply() {}\n')
    writeFileSync(join(plugin, 'bundle.yml'), '[]\n')
    run('plugin', 'add', 'file:' + plugin, '--offline', '--ignore-scripts')
    const installed = join(dsh, 'profiles/hua-web/node_modules/web-smoke-plugin/index.js')
    assert.equal(readFileSync(installed, 'utf8'), readFileSync(join(plugin, 'index.js'), 'utf8'))
    const db = join(data, 'hua.db')
    const note = join(dsh, 'note')
    database(db, "CREATE TABLE web_test(value TEXT); INSERT INTO web_test VALUES ('before')")
    writeFileSync(note, 'before')
    await start()
    install()
    assert.deepEqual(await closed, [0, null])
    assert.equal(readlinkSync(current), version)
    const record = join(base, 'last.json')
    const { id } = JSON.parse(readFileSync(record, 'utf8'))
    const backup = join(data, 'backups', id)
    assert.equal(database(join(backup, 'snapshot.db')), 'before')
    assert.equal(readFileSync(join(backup, 'dsh/note'), 'utf8'), 'before')
    database(db, "UPDATE web_test SET value='after'")
    writeFileSync(note, 'after')
    assert.throws(() => execFileSync(launcher, ['rollback'], { ...options, input: 'no\n' }), /已取消/)
    assert.equal(database(db), 'after')
    // 模拟完成指针切换后、提交升级记录前中断。
    renameSync(record, join(base, 'pending.json'))
    assert.throws(() => run('start'), /上次操作中断/)
    const prompt = execFileSync(launcher, ['rollback'], { ...options, input: 'RESTORE\n' })
    assert.match(prompt, /\d{4}-\d{2}-\d{2}T.*升级后新增或修改的内容将丢失/)
    assert.equal(readlinkSync(current), old)
    assert.equal(database(db), 'before')
    assert.equal(readFileSync(note, 'utf8'), 'before')
    assert.ok(existsSync(installed))
    run('uninstall')
    assert.equal(existsSync(launcher), false)
    assert.equal(existsSync(current), false)
    assert.equal(database(db), 'before')
    install()
    await start()
    run('stop')
    assert.deepEqual(await closed, [0, null])
    assert.equal(readFileSync(note, 'utf8'), 'before')
    assert.ok(existsSync(installed))
    assert.equal(database(db), 'before')
  } finally {
    if (running) {
      running.kill('SIGKILL')
      await closed
    }
    rmSync(home, { recursive: true, force: true })
  }
})
