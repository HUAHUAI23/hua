/** 个人浏览器版认证。先校验部署参数，再允许 WebServer 绑定端口。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionTrustRequest, PeerScope } from '@deepseek-ai/dsh-client-connection'
import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver'
import z from '@deepseek-ai/schemastery'
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { availableRelease, releaseSource } from './release.ts'
import { renderPage } from './page.ts'
import { matches, passwordHint, readPassword, savePassword, validPassword } from './password.ts'

/** 先注册身份验证，再向监听器提供已检查的地址。 */
export const inject = ['connection', 'connection.authentication', 'huaCredentialStorage']

/** 启动参数来自 webStartup，登录策略只影响本实例。 */
export const Config = z.object({
  host: z.string().required(),
  trustedHosts: z.array(z.string()).default([]),
  publicUrl: z.string(),
  tls: z.boolean().default(false),
  maxFailures: z.natural().min(1).default(5),
  sessionHours: z.natural().min(1).max(24 * 24).default(24),
  maxDevices: z.natural().min(1).default(32),
  version: z.string(),
  releaseUrl: z.string(),
  checkTimeoutMs: z.natural().min(1).max(60_000).default(5000),
})

interface Session {
  peer: PeerScope
  host: string
  csrf: string
  timer: NodeJS.Timeout
}

function local(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || isLoopbackHost(hostname)
}

function header(request: ConnectionTrustRequest, name: string): string {
  if (request.headers instanceof Headers) return request.headers.get(name) ?? ''
  const value = request.headers[name]
  return typeof value === 'string' ? value : ''
}

function cookie(request: ConnectionTrustRequest, key: string): string {
  return header(request, 'cookie').split(';').map(item => item.trim())
    .find(item => item.startsWith(key + '='))?.slice(key.length + 1) ?? ''
}

function token(): string {
  return randomBytes(32).toString('hex')
}

async function fields(request: IncomingMessage): Promise<URLSearchParams | undefined> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk) || (bytes += chunk.length) > 12 * 1024) {
      request.resume()
      return
    }
    chunks.push(chunk)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(303, { Location: location, 'Cache-Control': 'no-store' })
  response.end()
}

/** 限制单一来源及整个实例，代理提供的客户端地址不可信。 */
class Failures {
  count = 0
  until = 0

  failed(limit: number): void {
    this.count++
    if (this.count >= limit) this.until = Date.now() + 1000 * Math.min(300, 2 ** (this.count - limit))
  }
}

/**
 * @param ctx - 当前浏览器版实例的插件作用域。
 * @param config - 监听参数与设备会话限制。
 */
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  const home = process.env.HUA_HOME ?? ''
  if (!home) throw new Error('缺少浏览器版数据目录 HUA_HOME')
  let record = readPassword(home)
  const publicUrl = config.publicUrl ? new URL(config.publicUrl) : undefined
  if (publicUrl && (publicUrl.pathname !== '/' || (config.tls && publicUrl.protocol !== 'https:'))) {
    throw new Error('浏览器版需要独立站点根地址，启用 TLS 时请使用 HTTPS 公告地址')
  }
  const remote = !isLoopbackHost(config.host) || ctx.connection.allowsRemoteAuthorities
    || config.trustedHosts.some(host => !local(new URL('http://' + host).hostname))
    || (publicUrl !== undefined && !local(publicUrl.hostname))
  if (remote && !record) throw new Error('请先在本机打开 hua 设置密码，再启用远程访问')
  const secure = config.tls || publicUrl?.protocol === 'https:'
  if (remote && !secure) ctx.logger.warn('远程 HTTP 未加密，密码和登录凭据可能被窃取。请改用 HTTPS 或 SSH 转发')
  const sessions = new Map<string, Session>()
  const lifetime = config.sessionHours * 3600
  const prefix = secure ? '__Host-hua-web' : 'hua-web'
  const attributes = 'Path=/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : '')
  const release = releaseSource(config)
  let active = true
  let busy = false
  let failures = new Failures()
  const sources = new Map<string, Failures>()

  function current(request: ConnectionTrustRequest): Session | undefined {
    const session = sessions.get(cookie(request, prefix))
    if (session && session.host === header(request, 'host') && !session.peer.signal.aborted) return session
  }

  async function revoke(session: Session): Promise<void> {
    for (const [key, value] of sessions) {
      if (session !== value) continue
      sessions.delete(key)
      clearTimeout(session.timer)
      await session.peer.dispose()
      return
    }
  }

  async function revokeOthers(keep?: Session): Promise<void> {
    await Promise.all([...sessions.values()].filter(session => session !== keep).map(revoke))
  }

  ctx.effect(() => () => {
    active = false
    return revokeOthers()
  }, 'hua-web: device sessions')
  ctx.connection.authentication.register({ authenticate: request => current(request)?.peer })

  function signIn(request: IncomingMessage, response: ServerResponse): void {
    const id = token()
    const session: Session = {
      peer: ctx.connection.createPeer({ principal: { kind: 'owner' } }),
      host: header(request, 'host'),
      csrf: token(),
      timer: setTimeout(() => {
        void revoke(session).catch(() => ctx.logger.warn('登录已过期，连接清理失败，请重启服务'))
      }, lifetime * 1000).unref(),
    }
    sessions.set(id, session)
    response.setHeader('Set-Cookie', `${prefix}=${id}; Max-Age=${lifetime}; ${attributes}`)
    redirect(response, '/')
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const session = current(request)
    if (request.method === 'HEAD') {
      if (!session) { response.writeHead(401).end(); return }
      if (release) {
        const latest = await availableRelease(config, release, session.peer.signal).catch(() => null)
        if (current(request) !== session) { response.writeHead(401).end(); return }
        if (latest === null) response.setHeader('X-Hua-Web-Update-Failed', '1')
        else if (latest) response.setHeader('X-Hua-Web-Update', latest)
      }
      response.writeHead(204).end()
      return
    }
    const anonymousMode = record ? 'login' : 'setup'
    const mode = session ? 'account' : anonymousMode
    const host = header(request, 'host')
    const here = new URL((secure ? 'https://' : 'http://') + host)
    const loopback = local(here.hostname) && isLoopbackHost(request.socket.remoteAddress ?? '')
    const csrfName = prefix + '-csrf'
    const submitted = cookie(request, csrfName)
    const csrf = session?.csrf ?? (/^[a-f0-9]{64}$/u.test(submitted) ? submitted : token())
    const page = async (status: number, message = '') => {
      const storage = session ? await ctx.huaCredentialStorage.status() : undefined
      if (session && (!active || session !== current(request))) return redirect(response, '/auth')
      renderPage(response, mode, csrf, !secure && !loopback, status, message, storage)
    }
    if (!record && !loopback) return page(403, '请先从本机设置密码')
    if (request.method === 'GET') {
      if (!session) response.setHeader('Set-Cookie', `${csrfName}=${csrf}; ${attributes}`)
      return page(200)
    }
    if (request.method !== 'POST') return page(405, '请求方式不支持')
    if (request.headers.origin !== here.origin) return page(403, '访问来源不符，请重新打开登录页')
    const form = await fields(request)
    if (!form || form.get('csrf') !== csrf) return page(403, '页面已失效，请刷新重试')
    if (!active || session !== current(request)) return redirect(response, '/auth')
    const action = form.get('action')
    if (session && action === 'enable-file') {
      try {
        await ctx.huaCredentialStorage.enableFile()
      } catch {
        return page(409, '未能确认文件主密钥设置。请检查下方的模型密钥保存方式和服务器权限')
      }
      return page(200, '已启用文件主密钥，请将它与密文分开备份')
    }
    if (session && action === 'logout') {
      await revoke(session)
      response.setHeader('Set-Cookie', `${prefix}=; Max-Age=0; ${attributes}`)
      return redirect(response, '/auth')
    }
    if (session && action === 'revoke') {
      await revokeOthers(session)
      return page(200, '其他设备已退出')
    }
    const reset = session && action === 'reset-credentials'
    if (!reset && (action !== (session ? 'change' : mode) || (action === 'setup' && record))) return redirect(response, '/auth')
    if (reset && (!record || form.get('discard') !== 'yes')) return page(400, '请确认放弃已保存的密钥')
    const password = form.get('password') ?? ''
    if (!reset && action !== 'login') {
      if (!validPassword(password)) return page(400, passwordHint)
      if (form.get('confirm') !== password) return page(400, '两次输入的密码不一致')
    }
    const source = request.socket.remoteAddress ?? ''
    const counter = sources.get(source) ?? new Failures()
    const retry = Math.max(failures.until, counter.until) - Date.now()
    if (busy || retry > 0) {
      const seconds = Math.max(1, Math.ceil(retry / 1000))
      response.setHeader('Retry-After', seconds)
      return page(429, `请在 ${seconds} 秒后重试`)
    }
    busy = true
    try {
      const supplied = session ? form.get('current') ?? '' : password
      if (record && !await matches(record, supplied)) {
        counter.failed(config.maxFailures)
        failures.failed(config.maxFailures)
        if (sources.size >= 256) sources.clear()
        sources.set(source, counter)
        return page(401, '密码错误，请重新输入')
      }
      if (!active || session !== current(request)) return redirect(response, '/auth')
      if (reset) {
        try {
          await ctx.huaCredentialStorage.reset()
        } catch {
          return page(409, '未完成重设。请检查下方的保护状态和服务器上的原文件与备份，确认权限后再试')
        }
        return page(200, '旧凭据已留存。请选择模型密钥的保存方式，在设置中重新填写密钥')
      }
      if (action !== 'login') record = await savePassword(home, password, record)
      failures = new Failures()
      sources.clear()
      if (session) {
        await revokeOthers(session)
        return page(200, '密码已修改，其他设备已退出')
      }
      if (sessions.size >= config.maxDevices) await revoke(sessions.values().next().value!)
      if (active) signIn(request, response)
    } finally {
      busy = false
    }
  }

  ctx.inject(['webServer'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/auth', auth: 'anonymous',
      async handler(request, response) {
        response.setHeader('Cache-Control', 'no-store')
        try {
          await handle(request, response)
        } catch {
          web.logger.warn('登录操作未完成，请检查服务状态和登录记录权限')
          if (response.headersSent) { response.destroy(); return }
          response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end('无法确认操作结果，请刷新后重试或联系服务器所有者')
        }
      },
    }), 'hua-web: login and account')
    web.on('webserver/request', async (request, response, next) => {
      const path = request.url?.split('?')[0]
      if (request.method === 'GET' && (path === '/' || path === '/index.html')) {
        const admission = web.connection.admit(request)
        if ('rejection' in admission && admission.rejection === 401) return redirect(response, '/auth')
      }
      await next()
    })
    web.on('webserver/upgrade', async (_request, socket, _head, peer, next) => {
      if (peer && [...sessions.values()].some(session => session.peer === peer)) {
        const close = () => { socket.destroy() }
        peer.signal.addEventListener('abort', close, { once: true })
        socket.once('close', () => peer.signal.removeEventListener('abort', close))
        if (peer.signal.aborted) return close()
      }
      await next()
    })
  })
  ctx.on('webserver/entry-url', (url, entries) => {
    entries.push({ label: 'hua', url, open: true })
  })
  ctx.provide('huaWebAccess', true)
}
