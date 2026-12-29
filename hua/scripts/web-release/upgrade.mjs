/** 在管理锁和 Hua 数据锁内切换程序、数据库与配套的 dsh 目录。 */
import { randomUUID } from 'node:crypto'
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { Config, HuaDatabase, resolveConfig } from '@hua/db'
import { upgradeHuaDatabase } from '@hua/hua-base/migrations'

const base = join(homedir(), '.local/opt/hua-web')
const current = join(base, 'current')
const launcher = join(homedir(), '.local/bin/hua-web')
const pending = join(base, 'pending.json')
const last = join(base, 'last.json')
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/
const version = readFileSync(join(import.meta.dirname, 'version'), 'utf8').trim()
const stat = file => lstatSync(file, { throwIfNoEntry: false })
const validVersion = name => typeof name === 'string' && name.length <= 64 && versionPattern.test(name)
const active = () => stat(current) ? readlinkSync(current) : null
const copy = (from, to) => cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })

function installed(name) {
  if (!validVersion(name) || !stat(join(base, name))?.isDirectory()
    || !stat(join(base, name, '.hua-web'))?.isFile()
    || readFileSync(join(base, name, '.hua-web'), 'utf8') !== name) {
    throw new Error(`无法确认安装目录 ${name}，已停止操作`)
  }
  return join(base, name)
}

function activate(name) {
  const link = join(base, '.current-' + randomUUID())
  symlinkSync(name, link)
  renameSync(link, current)
}

function pendingOperation() {
  const file = stat(pending)
  if (!file) return
  if (!file.isFile()) throw new Error('请检查未完成的安装记录')
  const record = JSON.parse(readFileSync(pending, 'utf8'))
  if (!validVersion(record?.version) || record.version === record.previous
    || !(validVersion(record.previous) || (record.phase === 'publish' && record.previous === null))
    || ![undefined, 'publish', 'cleanup'].includes(record.phase)
    || (record.phase && (typeof record.removal !== 'string' || !/^[0-9a-f-]{36}$/.test(record.removal)))) {
    throw new Error('未完成的安装记录无效')
  }
  return record
}

function retryMessage(record) {
  return `安装中断，请重新运行 ${record.version} 的安装脚本`
}

/** @returns {string | undefined} 只为本次中断提供恢复步骤。 */
export function recoveryHint() {
  try {
    const operation = pendingOperation()
    if (!operation) return
    if (operation.phase === 'publish') return retryMessage(operation)
    if (operation.phase === 'cleanup') return '旧版本已恢复，请重新启动以完成清理'
    return '请勿启动服务，请先执行 hua-web rollback。'
  } catch (error) {
    return `无法核对安装记录，请保留数据并检查 ${pending}：${error.message}`
  }
}

// 先移出版本目录，删除中断时仍能按本次记录找到剩余文件。
function retire(record) {
  const trash = join(base, '.removed-' + record.removal)
  if (stat(join(base, record.version))) {
    if (stat(trash)) throw new Error(`请检查同名目录 ${trash}`)
    renameSync(installed(record.version), trash)
  }
  const remaining = stat(trash)
  if (!remaining) return
  if (!remaining.isDirectory()) throw new Error(`请检查清理目录 ${trash}`)
  rmSync(trash, { recursive: true })
}

function finishCleanup(record) {
  if (active() !== record.previous) throw new Error('回退清理记录与当前安装不符')
  installed(record.previous)
  rmSync(last, { force: true })
  retire(record)
  rmSync(pending)
}

/**
 * @param {string} command 拒绝已经切换的旧启动器和中断后的读写。
 * @returns 当前安装可以继续发布时，返回本次操作的记录。
 */
export function checkInstallation(command) {
  if (!validVersion(version)) throw new Error('版本号无效')
  if (command !== 'install' && active() !== version) throw new Error('当前版本已变化，请重新运行')
  if (stat(launcher) && (!stat(launcher).isSymbolicLink() || readlinkSync(launcher) !== join(current, 'hua-web'))) {
    throw new Error(`请先检查同名文件 ${launcher}`)
  }
  const operation = pendingOperation()
  if (operation?.phase === 'publish') {
    if (command !== 'install' || version !== operation.version) throw new Error(retryMessage(operation))
    const running = active()
    if (running !== operation.previous && !(operation.previous === null && running === version)) {
      throw new Error('安装记录与当前版本不符')
    }
    if (stat(join(base, version))) installed(version)
    return operation
  }
  if (operation?.phase === 'cleanup') finishCleanup(operation)
  else if (operation && command !== 'rollback') throw new Error('上次操作中断，请执行 hua-web rollback')
  if (command === 'install' && stat(join(base, version))) throw new Error('版本目录已存在，请核对安装版本和目录')
}

function snapshot(previous) {
  const config = resolveConfig(Config({}))
  mkdirSync(config.backupDirectory, { recursive: true })
  const folder = mkdtempSync(join(config.backupDirectory, 'web-'))
  const database = HuaDatabase.open({ ...config, backupDirectory: folder })
  try {
    const file = database.backupBeforeUpdate(version)
    renameSync(file, join(folder, 'snapshot.db'))
  } finally {
    database.close()
  }
  const dsh = process.env.DSH_HOME
  if (stat(dsh) && !stat(dsh).isDirectory()) throw new Error('请先将 dsh 数据放在独立目录中')
  if (stat(dsh)) copy(dsh, join(folder, 'dsh'))
  else mkdirSync(join(folder, 'dsh'))
  const record = { previous, version, id: basename(folder), time: new Date().toISOString() }
  writeFileSync(join(folder, 'backup.json'), JSON.stringify(record), { flush: true })
  console.log(`升级前备份已校验并保存在 ${folder}`)
  return record
}

function markPending(record) {
  const file = pending + '.' + randomUUID()
  writeFileSync(file, JSON.stringify(record), { flag: 'wx', flush: true })
  renameSync(file, pending)
}

/** 首装不产生空数据库。重装时同样保护用户保留的数据。 */
export function install() {
  const retry = checkInstallation('install')
  const previous = active()
  if (previous) installed(previous)
  if (retry && previous === version) {
    // 首装或保留数据重装已切换，只有清除记录未完成。
    rmSync(pending)
    return
  }
  const backup = previous || existsSync(resolveConfig(Config({})).path) ? snapshot(previous) : undefined
  mkdirSync(dirname(launcher), { recursive: true })
  if (!stat(launcher)) symlinkSync(join(current, 'hua-web'), launcher)
  writeFileSync(join(import.meta.dirname, '.hua-web'), version, { flag: 'wx' })
  // 此时尚未迁移，不能让 rollback 选中上一次成功升级的快照。
  if (retry) retire(retry)
  else markPending({ phase: 'publish', previous, version, removal: randomUUID() })
  renameSync(import.meta.dirname, join(base, version))
  if (backup && previous) {
    markPending(backup)
    upgradeHuaDatabase(version)
  }
  activate(version)
  if (backup && previous) renameSync(pending, last)
  else rmSync(pending)
  console.log(`已安装 Hua Web ${version}。运行 ${launcher} start`)
}

/** 明确同意后才停服。中断时仍可用原快照重新执行。 */
export async function confirmRollback() {
  const operation = pendingOperation()
  if (operation?.phase === 'publish') throw new Error(retryMessage(operation))
  if (operation?.phase === 'cleanup') throw new Error('已恢复旧版本，请重新启动以完成清理')
  if (!operation && !stat(last)?.isFile()) throw new Error('没有可以退回的旧版本')
  const record = operation ?? JSON.parse(readFileSync(last, 'utf8'))
  const { previous, time, id } = record
  if (typeof id !== 'string' || !/^web-[A-Za-z0-9]{6}$/.test(id) || (record.version !== version && (!operation || version !== previous))) {
    throw new Error('备份记录与当前版本不符')
  }
  installed(previous)
  if (previous === record.version) throw new Error('备份版本无效')
  installed(record.version)
  const folder = join(resolveConfig(Config({})).backupDirectory, id)
  if (readFileSync(join(folder, 'backup.json'), 'utf8') !== JSON.stringify(record)) throw new Error('备份记录不一致')
  const input = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = await input.question(`将退回 ${previous} 并恢复 ${time} 的数据库、会话和插件。升级后新增或修改的内容将丢失。输入 RESTORE 确认：`)
    if (answer !== 'RESTORE') throw new Error('已取消恢复')
  } finally {
    input.close()
  }
  return { record, folder }
}

/** @param {Awaited<ReturnType<typeof confirmRollback>>} selection 经本人确认的版本和备份。 */
export async function rollback({ record, folder }) {
  const old = installed(record.previous)
  const fromOld = createRequire(join(old, 'manage.mjs'))
  const { upgradeHuaDatabase: restore } = await import(pathToFileURL(fromOld.resolve('@hua/hua-base/migrations')))
  const dsh = process.env.DSH_HOME
  const next = mkdtempSync(join(dirname(dsh), '.restore-'))
  copy(join(folder, 'dsh'), next)
  const selected = join(dirname(folder), `pre-update-${randomUUID()}.db`)
  copyFileSync(join(folder, 'snapshot.db'), selected)
  markPending(record)
  // 复用旧版本的恢复标记，避免直接覆盖数据库导致已排队的任务再次提交。
  restore(record.previous, selected)
  if (stat(dsh)) renameSync(dsh, join(folder, 'replaced-' + randomUUID()))
  renameSync(next, dsh)
  activate(record.previous)
  const cleanup = { phase: 'cleanup', previous: record.previous, version: record.version, removal: randomUUID() }
  markPending(cleanup)
  finishCleanup(cleanup)
  console.log(`已退回 ${record.previous}，请重新启动`)
}

/** 仅删除有安装标记的版本，保留所有用户数据与同名外部文件。 */
export function uninstall() {
  for (const name of readdirSync(base)) {
    if (versionPattern.test(name) && stat(join(base, name, '.hua-web'))?.isFile()) {
      rmSync(installed(name), { recursive: true })
    }
  }
  rmSync(last, { force: true })
  rmSync(current)
  rmSync(launcher)
  console.log(`已卸载，数据保留在 ${process.env.HUA_HOME}`)
}
