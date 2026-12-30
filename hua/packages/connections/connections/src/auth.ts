/** 连接凭据只在认证时解包。调用器拿到普通设置，签名器只能返回请求头。 */
import { GenerationError } from '@hua/generation'
import { z } from 'zod'
import type { GenerationVendors } from './generation-vendors.ts'
import { pluginSettings } from './plugin-settings.ts'
import type { ConnectionRecord } from './index.ts'

type Plugin = ReturnType<GenerationVendors['get']>
type Values = Readonly<Record<string, string>>

/** 不允许插件通过认证声明改写目标、传输长度和代理。 */
export const authHeader = z.string().max(128).regex(/^[a-z][a-z0-9_-]*$/iu)
  .refine(name => !/^(?:host|cookie|content-length|connection|transfer-encoding|upgrade|proxy-.*|te|trailer)$/iu.test(name))

const headers = z.record(authHeader, z.string().trim().min(1).regex(/^[ -~]+$/u)).refine(values => {
  const names = Object.keys(values)
  return names.length > 0 && new Set(names.map(name => name.toLowerCase())).size === names.length
})

function invalid(): never {
  throw new GenerationError('请检查插件连接的配置项和密钥', 'HUA_GEN_INVALID_CONFIG')
}

/** 一组密钥共用一个凭据引用。更新其中任一项时须提交整组。 */
export function connectionValues(plugin: Plugin, settings?: Values, secrets?: Values) {
  const fields = plugin?.settings
  if (!fields) {
    if (settings || secrets) invalid()
    return {}
  }
  const plain = pluginSettings(fields.filter(field => field.type !== 'secret'), settings ?? {})
  if (!plain) invalid()
  if (!secrets) return { settings: plain.settings }
  const keys = pluginSettings(fields.filter(field => field.type === 'secret'), secrets)
  if (!keys || !Object.values(keys.secrets).every(key => /^[!-~]+$/u.test(key))) invalid()
  return { settings: plain.settings, secret: JSON.stringify(keys.secrets) }
}

/** @returns 仅供路径检查和请求签名的原始密钥。 */
export function decodeKeys(record: Pick<ConnectionRecord, 'settings'>, value: string): Record<string, string> {
  if (!record.settings) return { key: value }
  try {
    return z.record(z.string(), z.string().regex(/^[!-~]+$/u)).parse(JSON.parse(value))
  } catch {
    // 无法解析的凭据可能含有完整密钥，不能转发解析错误。
    invalid()
  }
}

/** 由 Host 校验地址后调用。签名期间不允许变更原请求或跟随重定向。 */
export async function authenticate(plugin: Plugin, record: ConnectionRecord, value: string, request: Request, signal: AbortSignal) {
  if (!plugin?.settings && !record.settings) {
    if (plugin?.keyHeader) request.headers.set(plugin.keyHeader, value)
    else request.headers.set('Authorization', `Bearer ${value}`)
    return
  }
  if (!plugin?.settings || !record.settings) invalid()
  try {
    const secrets = decodeKeys(record, value)
    const config = connectionValues(plugin, record.settings, secrets)
    const settings = { ...config.settings, ...secrets }
    const additions = plugin.sign
      ? await plugin.sign({ request: request.clone(), settings, signal })
      : Object.fromEntries(Object.entries(plugin.authHeaders ?? {}).map(([name, key]) => [name, settings[key]]))
    for (const [name, header] of Object.entries(headers.parse(additions))) request.headers.set(name, header)
  } catch {
    // 签名器和请求头解析异常可能含有密钥或签名。
    signal.throwIfAborted()
    invalid()
  }
}
