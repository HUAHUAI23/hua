/** 浏览器密码校验、来源检查和按设备撤销，使用真实的 WebServer 与 Connection。 */
import { mkdtempSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as Access from '../src/index.ts'
import { matches, readPassword, savePassword } from '../src/password.ts'

const password = 'a local test phrase'
const host = '127.0.0.1'

afterEach(() => vi.unstubAllEnvs())

async function fixture(trustedHosts: string[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'hua-web-auth-'))
  vi.stubEnv('HUA_HOME', home)
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  ctx.provide('huaCredentialStorage', { status: async () => 'keychain', enableFile: vi.fn(), reset: vi.fn() })
  await ctx.plugin(Connection, { trustedHosts }).await()
  return { home, ctx }
}

async function start(initialized = false, publicUrl?: string) {
  const { home, ctx } = await fixture()
  if (initialized) await savePassword(home, password, undefined)
  await ctx.plugin(Access, { host, maxFailures: 2, ...publicUrl && { publicUrl } }).await()
  await ctx.plugin(WebServer, { host, port: 0 }).await()
  const origin = ctx.webServer.getOrigin()
  const url = origin + '/auth'
  const page = await fetch(url)
  const cookie = page.headers.get('set-cookie')!.split(';')[0]!
  const csrf = /name="csrf" value="([a-f0-9]+)"/u.exec(await page.text())![1]!
  const submit = (data: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: 'POST', redirect: 'manual',
      headers: { origin, cookie, ...headers },
      body: new URLSearchParams({ csrf, ...data }),
    })
  return { home, ctx, origin, url, submit, cookie }
}

it.each([{ host: '192.0.2.1' }, { trustedHosts: ['hua.example.org'] }, { publicUrl: 'https://hua.example.org/' }])(
  '未设密时拒绝远程配置 %j，不提供监听许可', async options => {
    const { ctx } = await fixture()
    expect(() => Access.apply(ctx, Access.Config({ host, ...options }))).toThrow('先在本机')
    expect(ctx.get('huaWebAccess')).toBeUndefined()
  },
)

it('设密前验证来源和表单防伪码，只接受一次并发初始化', async () => {
  const { home, submit, url } = await start()
  expect((await fetch(url, { headers: { origin: 'https://invalid.example' } })).status).toBe(403)
  const setup = { action: 'setup', password, confirm: password }
  expect((await submit(setup, { origin: '' })).status).toBe(403)
  expect((await submit({ ...setup, csrf: '' })).status).toBe(403)
  expect((await submit({ ...setup, confirm: '' })).status).toBe(400)
  expect(readPassword(home)).toBeUndefined()
  const attempts = await Promise.all([submit(setup), submit(setup)])
  expect(attempts.filter(item => item.headers.has('set-cookie'))).toHaveLength(1)
  const record = readPassword(home)!
  expect(record).not.toContain(password)
  expect(await matches(record, password)).toBe(true)
  if (process.platform !== 'win32') expect(statSync(join(home, 'web-auth/password')).mode & 0o777).toBe(0o600)
})

it('连续输错后整台服务器暂缓认证，返回重试间隔', async () => {
  const { submit } = await start(true)
  for (let i = 0; i < 2; i++) expect((await submit({ action: 'login', password: 'wrong' })).status).toBe(401)
  const retry = await submit({ action: 'login', password })
  expect(retry.status).toBe(429)
  expect(Number(retry.headers.get('retry-after'))).toBeGreaterThan(0)
})

it('设备之间独立，退出其他设备会立即撤销已有 Peer 并保留本机访问', async () => {
  const { ctx, submit, url, origin } = await start(true)
  const login = async () => {
    const response = await submit({ action: 'login', password })
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!
    const admission = ctx.connection.admit({ headers: { host: new URL(origin).host, cookie } })
    if ('rejection' in admission) throw new Error('登录未签发会话')
    const page = await fetch(url, { headers: { cookie } })
    const csrf = /name="csrf" value="([a-f0-9]+)"/u.exec(await page.text())![1]!
    return { peer: admission.peer, cookie, csrf }
  }
  const first = await login()
  const second = await login()
  expect(first.peer).not.toBe(second.peer)
  expect((await submit({ action: 'revoke', csrf: first.csrf }, { cookie: first.cookie })).status).toBe(200)
  expect(first.peer.signal.aborted).toBe(false)
  expect(second.peer.signal.aborted).toBe(true)
  expect((await fetch(url, { headers: { cookie: second.cookie } }).then(page => page.text()))).toContain('登录 Hua')
  expect((await submit({ action: 'logout', csrf: first.csrf }, { cookie: first.cookie })).status).toBe(303)
  expect(first.peer.signal.aborted).toBe(true)
})

it('HTTPS 反代的 Cookie 使用 Secure，明文连接不采信转发头', async () => {
  const proxy = await start(true, 'https://hua.example.org/')
  const login = { action: 'login', password }
  const https = await proxy.submit(login, { origin: proxy.origin.replace('http:', 'https:') })
  expect(https.headers.get('set-cookie')).toMatch(/__Host-hua-web=.+; HttpOnly; SameSite=Strict; Secure/u)
  const plain = await start(true)
  const http = await plain.submit(login, { 'x-forwarded-proto': 'https' })
  expect(http.headers.get('set-cookie')).not.toContain('Secure')
})

it('远程明文在登录页警告，未列入信任的 Host 无法打开表单', async () => {
  const trustedHosts = ['hua.example.org']
  const { home, ctx: remote } = await fixture(trustedHosts)
  await savePassword(home, password, undefined)
  await remote.plugin(Access, { host, trustedHosts }).await()
  await remote.plugin(WebServer, { host, port: 0 }).await()
  const open = (authority: string) => new Promise<{ status: number | undefined; html: string }>((resolve, reject) => {
    const req = request(remote.webServer.getOrigin() + '/auth', { headers: { host: authority } }, response => {
      let html = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { html += chunk })
      response.on('end', () => resolve({ status: response.statusCode, html }))
    })
    req.on('error', reject)
    req.end()
  })
  expect(await open('hua.example.org')).toMatchObject({ status: 200, html: expect.stringContaining('此连接未加密') })
  expect(await open('other.example.org')).toMatchObject({ status: 403 })
})

it('丢失登录记录后须在主机重置，不能从网页二次初始化', async () => {
  const { home } = await fixture()
  await savePassword(home, password, undefined)
  unlinkSync(join(home, 'web-auth/password'))
  expect(() => readPassword(home)).toThrow()
  await savePassword(home, 'another local test phrase', 'reset')
  expect(await matches(readPassword(home)!, password)).toBe(false)
})

it('只允许已登录的本人同源确认文件主密钥，错误后保留恢复说明', async () => {
  const { ctx, submit, url } = await start(true)
  const settings = ctx.huaCredentialStorage
  const status = vi.spyOn(settings, 'status').mockResolvedValue('consent')
  const enable = vi.spyOn(settings, 'enableFile')
  expect(await (await fetch(url)).text()).not.toContain('<h2>模型密钥的保存方式')
  await submit({ action: 'enable-file' })
  expect(status).not.toHaveBeenCalled()
  const session = await submit({ action: 'login', password })
  const cookie = session.headers.get('set-cookie')!.split(';')[0]!
  const page = await (await fetch(url, { headers: { cookie } })).text()
  const csrf = /name="csrf" value="([a-f0-9]+)"/u.exec(page)![1]!
  expect(page).toContain('<details><summary>详细说明</summary><p>主密钥单独保存在服务器')
  expect(page).toContain('同意使用文件主密钥')
  expect(page).toContain('无法抵御同一系统用户、管理员或两份文件同时泄露')
  const action = 'enable-file'
  expect((await submit({ action, csrf }, { cookie, origin: 'https://other.example' })).status).toBe(403)
  expect((await submit({ action }, { cookie })).status).toBe(403)
  expect(enable).not.toHaveBeenCalled()
  status.mockResolvedValue('file')
  const confirmed = await submit({ action, csrf }, { cookie })
  const html = await confirmed.text()
  expect(enable).toHaveBeenCalledTimes(1)
  expect(html).toContain('已启用文件主密钥')
  expect(html).not.toContain('同意使用文件主密钥')
  status.mockResolvedValue('recovery')
  enable.mockRejectedValueOnce(new Error('sensitive details'))
  const stale = await submit({ action, csrf }, { cookie })
  expect(stale.status).toBe(409)
  const message = await stale.text()
  expect(message).toContain('恢复原主密钥')
  expect(message).not.toContain('sensitive details')
})

it('仅在浏览器凭据需要恢复时提供重设，要求本人同源、当前密码和明确确认', async () => {
  const { ctx, submit, url, home } = await start(true)
  const storage = ctx.huaCredentialStorage
  const status = vi.spyOn(storage, 'status').mockResolvedValue('recovery')
  const reset = vi.spyOn(storage, 'reset')
  const action = 'reset-credentials'
  const data = { action, current: password, discard: 'yes' }
  await submit(data)
  expect(status).not.toHaveBeenCalled()
  const login = await submit({ action: 'login', password })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!
  const page = async () => (await fetch(url, { headers: { cookie } })).text()
  const html = await page()
  const csrf = /name="csrf" value="([a-f0-9]+)"/u.exec(html)![1]!
  expect(html).toContain('放弃已保存的密钥，重新设置')
  expect(html).toContain('画布、会话和素材不变')
  expect(html).toContain('模型密钥和一起保存的 MCP 服务密钥都需重新填写')
  expect((await submit(data, { cookie })).status).toBe(403)
  expect((await submit({ ...data, csrf }, { cookie, origin: 'https://other.example' })).status).toBe(403)
  expect((await submit({ ...data, csrf, discard: '' }, { cookie })).status).toBe(400)
  expect((await submit({ ...data, csrf, current: 'incorrect' }, { cookie })).status).toBe(401)
  expect(reset).not.toHaveBeenCalled()
  reset.mockRejectedValueOnce(new Error('sensitive details'))
  const failed = await submit({ ...data, csrf }, { cookie })
  expect(failed.status).toBe(409)
  expect(await failed.text()).not.toContain('sensitive details')
  status.mockResolvedValue('consent')
  const result = await (await submit({ ...data, csrf }, { cookie })).text()
  expect(result).toContain('旧凭据已留存')
  expect(result).toContain('同意使用文件主密钥')
  expect(result).not.toContain(action)
  expect(reset).toHaveBeenCalledTimes(2)
  expect(await matches(readPassword(home)!, password)).toBe(true)
  status.mockResolvedValue('desktop')
  const desktop = await page()
  expect(desktop).toContain('这个数据目录的密钥由桌面版保存，请在本版本使用单独的数据目录')
  expect(desktop).not.toContain(action)
  expect(desktop).not.toContain('enable-file')
})
