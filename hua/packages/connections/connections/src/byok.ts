/** 凭据只注入当前连接允许的请求。下载结果使用媒体库独立的无凭据请求。 */
import { GenerationError } from '@hua/generation'
import type { HttpTransport } from '@hua/provider-callers'
import { authenticate } from './auth.ts'
import { expandEndpointTemplate, type EndpointOperation } from './endpoints.ts'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ConnectionRecord } from './index.ts'

/** @param value 厂商默认地址或用户输入的服务地址。
 * @returns 是否允许向此地址发送凭据。
 */
export function allowedByokUrl(value: string): boolean {
  const url = URL.parse(value)
  return !!url && !url.username && !url.password && !/[?#\s]/u.test(value)
    && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
}

/** 桌面版的系统钥匙串，以及浏览器版和命令行共用的服务器加密凭据。 */
const SAVED_SOURCES: readonly string[] = ['keychain', 'hua-encrypted']

/**
 * 只接受用户在设置中保存的密钥，环境变量和明文文件中的凭据不用于自备密钥的连接。
 * @param credential - 凭据服务按连接引用返回的结果。
 * @returns 可放入请求头的密钥，来源或内容不符时为 `undefined`。
 */
export function savedKey(credential: { readonly source: string; readonly value: string } | undefined): string | undefined {
  return credential && SAVED_SOURCES.includes(credential.source) && /^[!-~]+$/.test(credential.value) ? credential.value : undefined
}

/**
 * @param path 中转路径模板或请求路径。
 * @param key 当前连接密钥。
 * @returns 原文或解码一次的路径中是否含有密钥。路径中的加号始终按字面匹配。
 */
export function pathContainsKey(path: string, key: string): boolean {
  if (path.includes(key)) return true
  if (!path.includes('%')) return false
  try {
    return decodeURIComponent(path).includes(key)
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    // 无效转义不能遮住其他位置的密钥。请求头密钥只包含可打印 ASCII。
    return path.replace(/%[2-7][0-9a-f]/giu, token => decodeURIComponent(token)).includes(key)
  }
}

/**
 * @param record - 经过校验的连接快照。
 * @param key - 本次操作使用的密钥。
 * @param signal - 操作取消或连接失效的信号。
 * @param transport - Host HTTP 客户端。
 * @param checkBinding - 发出请求前复核连接，过期时抛错。
 * @param vendors 当前 Host 注册的请求头与取消路径。
 * @returns 仅向原地址前缀或本次解析出的同源接口发送凭据。
 */
export function byokTransport(record: ConnectionRecord, key: string, signal: AbortSignal,
  transport: HttpTransport, checkBinding: () => void, vendors?: GenerationVendors): HttpTransport & {
    customEndpoint: (operation: EndpointOperation | 'videoCancel', model: string, id?: string) => URL | undefined
  } {
  const base = new URL(record.baseUrl)
  const prefix = base.pathname.replace(/\/+$/, '')
  const resolved = new Set<string>()
  const vendor = vendors?.resolve(record)
  const cancelSuffix = vendors?.offer(record)?.endpoints?.cancelSuffix
  return {
    customEndpoint(operation, model, id) {
      const template = record.endpoints?.[operation === 'videoCancel' ? 'videoQuery' : operation]
      if (!template) return undefined
      const url = new URL(base.origin)
      url.pathname = expandEndpointTemplate(template, model, id)
      if (operation === 'videoCancel' && cancelSuffix) url.pathname += cancelSuffix
      resolved.add(url.href)
      return url
    },
    async request(input, init) {
      signal.throwIfAborted()
      const request = new Request(input, { ...init, redirect: 'error' })
      const target = new URL(request.url)
      if (target.origin !== base.origin || (!resolved.has(target.href) && target.pathname !== prefix && !target.pathname.startsWith(`${prefix}/`))) {
        throw new GenerationError('请求超出连接地址范围', 'HUA_GEN_CONNECTION_MISSING')
      }
      const operation = AbortSignal.any([signal, request.signal])
      operation.throwIfAborted()
      checkBinding()
      if (record.pluginVendor && vendors && !vendor) throw new GenerationError('连接插件已停用', 'HUA_GEN_CONNECTION_MISSING')
      await authenticate(vendor, record, key, request, operation)
      operation.throwIfAborted()
      checkBinding()
      if (vendor && vendors?.resolve(record) !== vendor) {
        throw new GenerationError('连接插件已变更', 'HUA_GEN_CONNECTION_MISSING')
      }
      return transport.request(request, { signal: operation })
    },
  }
}
