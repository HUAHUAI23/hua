/** 服务器系统钥匙串。只以标准输入传入随机主密钥，原生命令的输出和错误不进入日志。 */
import { execFile } from 'node:child_process'
import { accessSync, constants, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { HuaKeychainError } from './errors.ts'

/** 系统主密钥读写。只有确定没有服务时才允许返回 false。 */
export interface SystemKeychain {
  available(): Promise<boolean>
  save(id: string, key: string): Promise<void>
  load(id: string): Promise<string>
}

function command(file: string, args: string[], input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => { reject(new HuaKeychainError('HUA_KEYCHAIN_RECOVERY_REQUIRED')) }
    const child = execFile(file, args, { timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (error, output) => {
        if (error) fail()
        else resolve(output)
      })
    child.stdin?.on('error', fail)
    child.stdin?.end(input)
  })
}

function hasSessionBus(): boolean {
  if (process.env.DBUS_SESSION_BUS_ADDRESS) return true
  const runtime = process.env.XDG_RUNTIME_DIR
  // 悬空链接也要查询。只有路径不存在才可跳过，权限等错误必须停止初始化。
  if (runtime && lstatSync(join(runtime, 'bus'), { throwIfNoEntry: false })) return true
  const uid = process.getuid?.()
  if (uid === undefined) throw new HuaKeychainError('HUA_KEYCHAIN_RECOVERY_REQUIRED')
  return !!lstatSync(`/run/user/${uid}/bus`, { throwIfNoEntry: false })
}

async function secretService(run: typeof command, method: 'ListNames' | 'ListActivatableNames'): Promise<boolean> {
  const reply: unknown = JSON.parse(await run('/usr/bin/busctl', [
    '--user', '--json=short', 'call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', method,
  ]))
  if (!reply || typeof reply !== 'object' || !('type' in reply) || reply.type !== 'as'
    || !('data' in reply) || !Array.isArray(reply.data) || reply.data.length !== 1
    || !Array.isArray(reply.data[0]) || !reply.data[0].every(item => typeof item === 'string')) {
    throw new HuaKeychainError('HUA_KEYCHAIN_RECOVERY_REQUIRED')
  }
  return reply.data[0].includes('org.freedesktop.secrets')
}

/**
 * @param platform - 运行系统。macOS 总是使用钥匙串，Linux 同时检查运行中与可激活的服务。
 * @param run - 通过标准输入和输出来传递秘密的系统命令执行器。
 * @returns 本系统的主密钥存取方式。
 */
export function createSystemKeychain(platform: NodeJS.Platform, run: typeof command): SystemKeychain {
  return {
    async available() {
      if (platform === 'darwin') return true
      if (platform !== 'linux') throw new HuaKeychainError('HUA_KEYCHAIN_RECOVERY_REQUIRED')
      if (!hasSessionBus()) return false
      if (!await secretService(run, 'ListActivatableNames') && !await secretService(run, 'ListNames')) return false
      // 已发现服务时，工具缺失不能解释为允许改用文件。
      accessSync('/usr/bin/secret-tool', constants.X_OK)
      return true
    },
    async save(id, key) {
      if (platform === 'darwin') {
        await run('/usr/bin/security', ['-i'], `add-generic-password -s hua-web -a ${id} -w ${key}\n`)
      } else {
        await run('/usr/bin/secret-tool', ['store', '--label=hua Web', 'application', 'hua-web', 'id', id], key)
      }
    },
    async load(id) {
      if (platform === 'darwin') {
        return (await run('/usr/bin/security', ['find-generic-password', '-s', 'hua-web', '-a', id, '-w'])).trimEnd()
      }
      return run('/usr/bin/secret-tool', ['lookup', 'application', 'hua-web', 'id', id])
    },
  }
}

/** 真实系统实现。 */
export const systemKeychain = createSystemKeychain(process.platform, command)
