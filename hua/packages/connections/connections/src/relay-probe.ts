/** 草稿检查不保存密钥，只允许读取内置格式的目录和备案素材组。 */
import { z } from 'zod'
import { allowedByokUrl, pathContainsKey } from './byok.ts'
import type { GenerationVendors } from './generation-vendors.ts'
import { advertisedModels, type ChatProbeResult, mediaListing, parseReply, readText, rejected } from './probe.ts'

/** 高级路径相对服务地址。单独的备案密钥只用于查询素材组。 */
export interface RelayProbeInput {
  readonly baseUrl: string
  readonly secret: string
  readonly reviewSecret?: string
  readonly reviewPath?: string
}

type Capability = { status: 'available'; models: string[] } | { status: 'first_generation' | 'unsupported' }
type Review = 'available' | 'first_generation' | 'unsupported' | 'auth'

/** 仅返回本地目录中的模型键。一个中转站可能同时提供多种格式。 */
export interface RelayMatch {
  readonly vendor: string
  readonly format: string
  readonly image: Capability
  readonly video: Capability
  readonly review: Review
}

/** mismatch 可转入助手接入。认证和网络失败应先由本人处理。 */
export type RelayProbeResult = { outcome: 'compatible'; matches: RelayMatch[] }
  | { outcome: 'mismatch' | 'auth' | 'endpoint' | 'unreachable' | 'unavailable' | 'cancelled' | 'skipped' }

const secret = z.string().max(4096).regex(/^[!-~]+$/u)
const draft = z.strictObject({
  baseUrl: z.string().trim().max(4096).refine(allowedByokUrl), secret,
  reviewPath: z.string().default('/'), reviewSecret: secret.optional(),
})

/**
 * @param baseUrl 服务地址，含可选前缀。
 * @param path 备案接口路径，禁止跨域、查询参数、路径回退及生成接口。
 * @returns 同一地址前缀内的备案接口，非法路径返回 undefined。
 */
export function relayReviewUrl(baseUrl: string, path: string): URL | undefined {
  if (!allowedByokUrl(baseUrl) || path.length > 2000 || !/^\/(?!\/)[\w./~-]*$/u.test(path)
    || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(path)) return
  const url = new URL(baseUrl)
  url.pathname = url.pathname.replace(/\/+$/u, '') + path
  if (/\/(?:generations|edits|tasks|completions)(?:\/|$)|:(?:generateContent|predict)/iu.test(url.pathname)) return
  return url
}

type Registration = NonNullable<ReturnType<GenerationVendors['get']>>

function capability(plugin: Registration, kind: 'image' | 'video', ids: Set<string>): Capability {
  if (!plugin.offers[kind]) return { status: 'unsupported' }
  const models = [...plugin.modelKeys].filter(key => key.startsWith(kind + '/') && ids.has(key.split('/').slice(2).join('/')))
  return models.length ? { status: 'available', models } : { status: 'first_generation' }
}

const groups = z.object({
  ResponseMetadata: z.object({ Error: z.nullish(z.never()) }).optional(),
  Result: z.object({ Items: z.array(z.object({ Id: z.string().min(1), Name: z.string() })) }),
})

interface RequestScope {
  readonly signal: AbortSignal
  readonly timeoutMs: number
}

async function request(url: string | URL, init: RequestInit, scope: RequestScope) {
  if (scope.signal.aborted) return
  const controller = new AbortController()
  const signal = AbortSignal.any([scope.signal, controller.signal])
  const timer = setTimeout(() => { controller.abort() }, scope.timeoutMs)
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal })
    const text = await readText(response) ?? ''
    if (!signal.aborted) return { ok: response.ok, status: response.status, text }
  } catch {
    // 没有读到完整响应时，只放弃本次请求。调用方单独判断整次检查是否已取消。
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

async function checkReview(address: URL, key: string, scope: RequestScope) {
  const url = new URL(address)
  url.search = new URLSearchParams({ Action: 'ListAssetGroups', Version: '2024-01-01' }).toString()
  const response = await request(url, {
    method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ ProjectName: 'default', Filter: { GroupType: 'AIGC' }, PageNumber: 1, PageSize: 1 }),
  }, scope)
  if (!response) return 'unreachable'
  if (response.ok && groups.safeParse(parseReply(response.text)).success) return 'available'
  if ([404, 405].includes(response.status)) return 'unsupported'
  return rejected(response.status, response.text).outcome
}

async function list(url: string, modelsField: boolean, secret: string, keyHeader: string | undefined, scope: RequestScope): Promise<ChatProbeResult> {
  const headers = new Headers({ accept: 'application/json' })
  if (keyHeader) headers.set(keyHeader, secret)
  else headers.set('authorization', 'Bearer ' + secret)
  const response = await request(url, { method: 'GET', headers }, scope)
  if (!response) return { outcome: 'unreachable' }
  const body = response.ok && parseReply(response.text)
  if (body) return advertisedModels(body, modelsField, secret)
  return { outcome: rejected(response.status, response.text).outcome }
}

/** 只发送预定义的免费请求。signal 取消整次检查，timeoutMs 分别限制每个请求和响应体的读取。 */
export async function probeRelay(input: RelayProbeInput, vendors: GenerationVendors, signal: AbortSignal, timeoutMs: number): Promise<RelayProbeResult> {
  const parsed = draft.safeParse(input)
  if (!parsed.success) return { outcome: 'endpoint' }
  const { secret, reviewSecret = secret, reviewPath, baseUrl } = parsed.data
  const reviewUrl = relayReviewUrl(baseUrl, reviewPath)
  if (!reviewUrl || [secret, reviewSecret].some(key => pathContainsKey(reviewUrl.pathname, key))) return { outcome: 'endpoint' }
  if (process.env.HUA_MODEL_MODE !== 'real') return { outcome: 'skipped' }

  const base = new URL(baseUrl).href.replace(/\/+$/u, '')
  const scope = { signal, timeoutMs }
  const requests = new Map<string, Promise<ChatProbeResult>>()
  const registrations = vendors.list().map(item => vendors.get(item.id)).filter(item => item !== undefined)
  const results = await Promise.all(registrations.map(async plugin => {
    const { probe, offers, keyHeader, vendor: { id: vendor } } = plugin
    if (plugin.protocol || !probe || typeof probe === 'function' || probe.path !== '/models' || plugin.settings || !offers.image) return
    const { modelsField, urls } = mediaListing(plugin, base)
    const paths = new Set(urls)
    if (new URL(base).pathname === '/') {
      paths.add(base + probe.path)
      const prefix = new URL(offers.image.baseUrl).pathname.replace(/\/+$/u, '')
      if (prefix) paths.add(base + prefix + probe.path)
    }
    const listings = await Promise.all([...paths].map(path => {
      const url = new URL(path)
      if (probe.query) url.search = probe.query.replace(/=\d+$/u, '=1000')
      const id = JSON.stringify([modelsField, keyHeader, url.href])
      const pending = requests.get(id) ?? list(url.href, modelsField, secret, keyHeader, scope)
      requests.set(id, pending)
      return pending
    }))
    const ids = new Set(listings.flatMap(result => result.models ?? []))
    const image = capability(plugin, 'image', ids)
    const video = capability(plugin, 'video', ids)
    const known = image.status === 'available' || video.status === 'available'
    const outcomes = listings.map(result => result.outcome)
    const listed = outcomes.includes('ok') || outcomes.includes('empty')
    const rejectedKey = !listed && outcomes.includes('auth')
    const canReview = probe.review && reviewUrl.protocol === 'https:' && reviewUrl.origin !== new URL(offers.image.baseUrl).origin
    let review: Review = 'unsupported'
    if (canReview && (!rejectedKey || reviewSecret !== secret)) {
      const result = await checkReview(reviewUrl, reviewSecret, scope)
      if (result === 'available') review = result
      else {
        outcomes.push(result)
        review = result === 'auth' || result === 'unsupported' ? result : 'first_generation'
      }
    }
    const match = known || review === 'available' ? { vendor, format: offers.image.format, image, video, review } : undefined
    return { match, outcomes, listed, rejectedKey, review }
  }))
  if (signal.aborted || registrations.some(plugin => vendors.get(plugin.vendor.id) !== plugin)) return { outcome: 'cancelled' }
  const formats = results.filter(result => result !== undefined)
  const matches = formats.flatMap(result => result.match ?? [])
  if (matches.length) return { outcome: 'compatible', matches }
  if (formats.some(result => result.review === 'auth')) return { outcome: 'auth' }
  const reached = formats.filter(({ outcomes }) => outcomes.some(outcome => outcome !== 'unreachable'))
  if (formats.length && !reached.length) return { outcome: 'unreachable' }
  if (reached.length && reached.every(result => result.rejectedKey)) return { outcome: 'auth' }
  if (reached.some(result => result.listed)) return { outcome: 'mismatch' }
  if (reached.some(({ outcomes }) => outcomes.some(outcome => ['quota', 'rate_limited', 'unavailable'].includes(outcome)))) return { outcome: 'unavailable' }
  return { outcome: 'mismatch' }
}
