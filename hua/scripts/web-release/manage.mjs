/** 随包入口。管理操作串行，服务存活期间另持运行锁，进程退出时由系统释放。 */
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { claimHuaData } from '@hua/hua-base/migrations'
import { autostart } from './autostart.mjs'
import { checkInstallation, confirmRollback, install, recoveryHint, rollback, uninstall } from './upgrade.mjs'

process.umask(0o077)
const root = import.meta.dirname
const home = homedir()
const base = join(home, '.local/opt/hua-web')
const socket = join(base, 'stop.sock')
const entry = join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const [command, ...args] = process.argv.slice(2)
const profile = ['--profile', 'hua-web']
const data = join(home, '.hua-web')
const ffmpeg = join(root, 'ffmpeg')
const tools = JSON.parse(readFileSync(join(ffmpeg, 'manifest.json'), 'utf8'))
Object.assign(process.env, {
  HUA_HOME: data, DSH_HOME: join(data, 'dsh'), DSH_CLIENT_TITLE: 'hua',
  HUA_MODEL_MODE: 'real',
  HUA_FFMPEG_ROOT: ffmpeg, HUA_FFMPEG_VERSION: tools.version,
  HUA_FFMPEG_SHA256: tools.ffmpegSha256, HUA_FFPROBE_SHA256: tools.ffprobeSha256,
  PATH: [join(root, 'bin'), join(ffmpeg, 'bin'), process.env.PATH].join(':'),
})

function lock(name, timeout = 0) {
  const db = new DatabaseSync(join(base, name + '.sqlite'), { timeout })
  try {
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch (error) {
    db.close()
    if (error.errcode === 5) throw new Error('浏览器版正在运行或管理中，请稍后重试')
    throw error
  }
}

async function stop() {
  if (existsSync(socket)) {
    const client = createConnection(socket)
    try {
      await once(client, 'connect')
    } catch (error) {
      if (!['ECONNREFUSED', 'ENOENT'].includes(error.code)) throw error
    } finally {
      client.destroy()
    }
  }
  lock('running', 30_000).close()
  rmSync(socket, { force: true })
}

async function start() {
  const running = lock('running')
  process.once('exit', () => running.close())
  rmSync(socket, { force: true })
  // 本地套接字只在用户私有目录内，避免按过期的 PID 停止其他程序。
  const control = createServer(client => {
    client.end()
    process.kill(process.pid, 'SIGTERM')
  })
  control.listen(socket)
  await once(control, 'listening')
  control.unref()
  await cli([...profile, '--no-open', ...args])
}

async function cli(argv) {
  process.argv = [process.execPath, entry, ...argv]
  const { runCli } = await import(entry)
  await runCli()
}

// 发布包先在空目录完成真实启动和 HTTP 检查，不接触用户插件、已有任务或密钥。
async function preflight() {
  for (const tool of ['ffmpeg', 'ffprobe']) execFileSync(join(ffmpeg, 'bin', tool), ['-version'], { timeout: 15_000 })
  const scratch = mkdtempSync(join(base, '.check-'))
  const env = { ...process.env, HUA_CLOUD_ENVIRONMENT: 'none', HUA_ACCOUNT_API_BASE_URL: '', HOME: scratch, HUA_HOME: join(scratch, 'data'), DSH_HOME: join(scratch, 'data/dsh') }
  const host = spawn(process.execPath, [entry, ...profile, '--no-open', '--port', '0'], {
    cwd: scratch, env, stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(host, 'close')
  const interrupt = () => host.kill('SIGTERM')
  process.once('SIGTERM', interrupt)
  process.once('SIGINT', interrupt)
  const timeout = setTimeout(() => host.kill('SIGKILL'), 90_000)
  try {
    for await (const line of createInterface({ input: host.stdout })) {
      if (!line.startsWith('hua: ')) continue
      const url = new URL(line.slice(5))
      if (url.hostname !== '127.0.0.1') break
      const response = await fetch(new URL('/auth', url), { signal: AbortSignal.timeout(5000), redirect: 'error' })
      if (response.ok && (await response.text()).includes('name="csrf"')) return
      break
    }
    throw new Error('新版本未能启动，未切换程序或修改数据')
  } finally {
    host.kill()
    await closed
    clearTimeout(timeout)
    process.off('SIGTERM', interrupt)
    process.off('SIGINT', interrupt)
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function main() {
  if (!['start', 'stop', 'install', 'uninstall', 'rollback', 'autostart', 'reset-password', 'plugin'].includes(command)) {
    throw new Error('用法：hua-web start [启动选项] | stop | autostart enable|disable | plugin [参数] | reset-password | rollback | uninstall')
  }
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const management = lock('management')
  try {
    checkInstallation(command)
    if (command === 'start') {
      process.chdir(home)
      return await start()
    }
    if (command === 'stop') return await stop()
    if (command === 'autostart') {
      if (args[0] === 'enable') lock('running').close()
      management.close()
      return autostart(args[0])
    }
    if (command === 'install') await preflight()
    const selection = command === 'rollback' ? await confirmRollback() : undefined
    if (command === 'plugin' || command === 'reset-password') lock('running').close()
    else await stop()
    const release = await claimHuaData('web')
    try {
      if (command === 'plugin') return await cli(['plugin', ...profile, ...args])
      if (command === 'reset-password') return await cli([...profile, '--reset-password'])
      if (command === 'install') return install()
      if (selection) return await rollback(selection)
      if (command === 'uninstall') {
        autostart('disable')
        uninstall()
      }
    } finally {
      release()
    }
  } finally {
    if (management.isOpen) management.close()
  }
}

try {
  await main()
} catch (error) {
  console.error('hua Web 操作未完成。', error.message)
  const hint = recoveryHint()
  if (hint && hint !== error.message) console.error(hint)
  process.exitCode = 1
}
