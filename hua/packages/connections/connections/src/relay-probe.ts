/** 草稿检查不保存密钥，只允许读取内置格式的目录和备案素材组。 */
import { z } from 'zod'
import { allowedByokUrl, pathContainsKey } from './byok.ts'
import type { GenerationVendors } from './generation-vendors.ts'
import { advertisedModels, mediaListing, parseReply, readText, rejected } from './probe.ts'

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

async function checkReview(url: URL, key: string, signal: AbortSignal): Promise<Review> {
  url.search = new URLSearchParams({ Action: 'ListAssetGroups', Version: '2024-01-01' }).toString()
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ ProjectName: 'default', Filter: { GroupType: 'AIGC' }, PageNumber: 1, PageSize: 1 }),
      redirect: 'error', signal,
    })
    const text = await readText(response) ?? ''
    if (response.ok && groups.safeParse(parseReply(text)).success) return 'available'
    if (rejected(response.status, text).outcome === 'auth') return 'auth'
    if ([404, 405].includes(response.status)) return 'unsupported'
  } catch {
    signal.throwIfAborted()
  }
  return 'first_generation'
}

/** 只发送预定义的免费请求。模型目录和素材组列表均不触发生成或开通。 */
export async function probeRelay(input: RelayProbeInput, vendors: GenerationVendors, signal: AbortSignal): Promise<RelayProbeResult> {
  const parsed = draft.safeParse(input)
  if (!parsed.success) return { outcome: 'endpoint' }
  const { secret, reviewSecret = secret, reviewPath, baseUrl } = parsed.data
  const reviewUrl = relayReviewUrl(baseUrl, reviewPath)
  if (!reviewUrl || [secret, reviewSecret].some(key => pathContainsKey(reviewUrl.pathname, key))) return { outcome: 'endpoint' }
  if (process.env.HUA_MODEL_MODE !== 'real') return { outcome: 'skipped' }

  const base = new URL(baseUrl).href.replace(/\/+$/u, '')
  const requests = new Map<string, Promise<string[]>>()
  const outcomes = new Set<string>()
  async function list(url: string, modelsField: boolean, keyHeader?: string) {
    const headers = new Headers({ accept: 'application/json' })
    if (keyHeader) headers.set(keyHeader, secret)
    else headers.set('authorization', 'Bearer ' + secret)
    try {
      const response = await fetch(url, { method: 'GET', headers, redirect: 'error', signal })
      const text = await readText(response) ?? ''
      const body = response.ok && parseReply(text)
      if (body) {
        const result = advertisedModels(body, modelsField, secret)
        outcomes.add(result.outcome)
        return result.models?.slice() ?? []
      }
      outcomes.add(rejected(response.status, text).outcome)
    } catch {
      signal.throwIfAborted()
      outcomes.add('unreachable')
    }
    return []
  }

  const matches: RelayMatch[] = []
  const registrations = vendors.list().map(item => vendors.get(item.id)).filter(item => item !== undefined)
  for (const plugin of registrations) {
    const { probe, offers, keyHeader, vendor: { id: vendor } } = plugin
    if (!probe || typeof probe === 'function' || probe.path !== '/models' || plugin.settings || !offers.image) continue
    const { modelsField, urls } = mediaListing(plugin, base)
    const paths = new Set(urls)
    if (new URL(base).pathname === '/') {
      paths.add(base + probe.path)
      const prefix = new URL(offers.image.baseUrl).pathname.replace(/\/+$/u, '')
      if (prefix) paths.add(base + prefix + probe.path)
    }
    const ids = new Set<string>()
    for (const path of paths) {
      const url = new URL(path)
      if (probe.query) url.search = probe.query.replace(/=\d+$/u, '=1000')
      signal.throwIfAborted()
      const id = JSON.stringify([modelsField, keyHeader, url.href])
      const pending = requests.get(id) ?? list(url.href, modelsField, keyHeader)
      requests.set(id, pending)
      for (const model of await pending) ids.add(model)
    }
    const image = capability(plugin, 'image', ids)
    const video = capability(plugin, 'video', ids)
    const known = image.status === 'available' || video.status === 'available'
    const review = probe.review && (known || !outcomes.has('auth'))
      ? await checkReview(reviewUrl, reviewSecret, signal) : 'unsupported'
    if (known || review === 'available') matches.push({ vendor, format: offers.image.format, image, video, review })
  }
  if (registrations.some(plugin => vendors.get(plugin.vendor.id) !== plugin)) return { outcome: 'cancelled' }
  if (matches.length) return { outcome: 'compatible', matches }
  if (outcomes.has('ok') || outcomes.has('empty')) return { outcome: 'mismatch' }
  if (outcomes.has('auth')) return { outcome: 'auth' }
  if (outcomes.has('unreachable')) return { outcome: 'unreachable' }
  if (['quota', 'rate_limited', 'unavailable'].some(value => outcomes.has(value))) return { outcome: 'unavailable' }
  return { outcome: 'mismatch' }
}
