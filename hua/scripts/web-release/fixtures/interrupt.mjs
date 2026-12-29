/** 在临时安装目录执行真实的版本切换，在指定文件操作处直接退出。 */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [command, fault] = process.argv.slice(2)
const base = join(process.env.HOME, '.local/opt/hua-web')
const target = join(base, fs.readFileSync('version', 'utf8').trim())
const { renameSync, rmSync } = fs
const interrupt = point => {
  if (fault === point) process.exit(86)
}
fs.renameSync = (from, to) => {
  if (to === target) interrupt('before-publish')
  if (from === target) interrupt('before-retire')
  renameSync(from, to)
  if (to === join(base, 'pending.json') && !JSON.parse(fs.readFileSync(to, 'utf8')).phase) interrupt('before-migrate')
  if (to === target) interrupt('after-publish')
  if (from === target) interrupt('after-retire')
  if (to === join(base, 'current')) interrupt('after-switch')
}
fs.rmSync = (file, options) => {
  rmSync(file, options)
  if (file === join(base, 'last.json')) interrupt('after-last')
  if (file === join(base, 'pending.json')) interrupt('after-clear')
}
syncBuiltinESMExports()

const api = await import(pathToFileURL(resolve('upgrade.mjs')))
try {
  api.checkInstallation(command)
  if (command === 'install') api.install()
  if (command === 'uninstall') api.uninstall()
  if (command === 'rollback') await api.rollback(await api.confirmRollback())
} catch (error) {
  console.error(error.message, api.recoveryHint() ?? '')
  process.exitCode = 1
}
