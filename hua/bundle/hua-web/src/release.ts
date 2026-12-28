/** 只读取部署方发布的版本号。浏览器不获取安装地址，也不执行升级。 */
import semver from 'semver'

interface ReleaseConfig {
  version?: string
  releaseUrl?: string
  checkTimeoutMs: number
}

/**
 * @param config - 当前安装版本和浏览器版发布清单，同一部署需同时配置两者。
 * @returns 启动时校验的发布地址，源码部署可不配置更新。
 */
export function releaseSource(config: ReleaseConfig): URL | undefined {
  if (!config.releaseUrl) return
  if (!config.version || !semver.valid(config.version)) throw new Error('请为浏览器版配置有效的 HUA_WEB_VERSION')
  const url = new URL(config.releaseUrl)
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('浏览器版更新地址须为 HTTPS 或本机 HTTP，不能包含用户信息或片段')
  }
  return url
}

/**
 * @param config - 当前部署版本与超时。
 * @param url - 仅由部署者指定的浏览器版清单地址。
 * @param signal - 插件停用时取消查询。
 * @returns 较新的版本号，或当前无需升级。错误由设置页报告，不能影响登录。
 */
export async function availableRelease(config: ReleaseConfig, url: URL, signal: AbortSignal): Promise<string | undefined> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(config.checkTimeoutMs)]),
    redirect: 'error', credentials: 'omit',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('浏览器版更新清单不可用')
  }
  const data: unknown = await response.json()
  const latest = typeof data === 'object' && data && 'version' in data && typeof data.version === 'string'
    ? semver.valid(data.version) : null
  if (!latest || !config.version) throw new Error('浏览器版更新清单缺少有效版本号')
  return semver.gt(latest, config.version) ? latest : undefined
}
