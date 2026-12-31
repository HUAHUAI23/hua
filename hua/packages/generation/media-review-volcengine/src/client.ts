/** 方舟素材管理 OpenAPI。调度器负责重试，客户端丢弃原始响应和传输错误。 */
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { relayReviewUrl, ReviewError, type ReviewContext } from '@hua/media-review'
import { z } from 'zod'
import { signVolcengineRequest } from './signer.ts'

const rates = {
  ListAssetGroups: 5, GetAssetGroup: 5, CreateAssetGroup: 5,
  CreateAsset: 3, ListAssets: 5, GetAsset: 50, DeleteAsset: 5,
}
type Action = keyof typeof rates
const next = new Map<string, number>()

async function pace(key: string, action: Action, signal: AbortSignal) {
  const now = Date.now()
  const id = createHash('sha256').update(key).digest('hex') + action
  const at = Math.max(now, next.get(id) ?? 0)
  next.set(id, at + Math.ceil(1000 / rates[action]))
  if (next.size > 1000) for (const [entry, time] of next) if (time < now) next.delete(entry)
  if (at > now) await delay(at - now, undefined, { signal })
  signal.throwIfAborted()
}

const credentials = z.object({
  accessKeyId: z.string().regex(/^[\w-]{8,256}$/),
  secretAccessKey: z.string().regex(/^\S{8,256}$/),
  region: z.string().regex(/^[a-z]{2}-[a-z0-9-]{2,40}$/),
  projectName: z.string().regex(/^[\w.-]{1,64}$/),
})

/** @param context 当前绑定。@returns 经校验的区域、项目和独立凭据。 */
export function account(context: ReviewContext) {
  const parsed = credentials.safeParse(context.settings)
  if (!parsed.success) throw new ReviewError('auth_failed')
  return parsed.data
}

/** 素材组 ID 只在当前备案地址与项目内有效。中转站不能复用同名的官方空间。 */
export function target(context: ReviewContext) {
  const { reviewPath, reviewSecret, ...settings } = context.settings
  const { projectName } = settings
  if (reviewPath === undefined) {
    const { region, projectName } = account(context)
    return { namespace: region, projectName }
  }
  const url = relayReviewUrl(context.connection.baseUrl, reviewPath)
  if (!url || !projectName || !/^[\w.-]{1,64}$/u.test(projectName)) throw new ReviewError('space_unavailable')
  if (reviewSecret !== undefined && (!/^[!-~]+$/u.test(reviewSecret)
    || Object.values(settings).some(value => value.includes(reviewSecret))
    || url.href.includes(reviewSecret))) throw new ReviewError('auth_failed')
  const namespace = 'relay-' + createHash('sha256').update(url.href).digest('hex')
  return { namespace, projectName, url }
}

/** @param status HTTP 状态。@param code 厂商错误标识。@returns 不含厂商原文的备案错误。 */
export function classifyFailure(code: string, status?: number): ReviewError {
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/u.test(code)) code = ''
  if (status === 401 || /Signature|AccessKey|Authorization|AuthFailure|Unauthorized|Credential|Authentication/i.test(code)) return new ReviewError('auth_failed')
  if (status === 429 || /Throttl|RateLimit|TooManyRequests|FlowLimit|RequestLimit/i.test(code)) return new ReviewError('transient', true)
  if (status === 403 || /AccessDenied|Forbidden|Permission|NotAuthorized|NotOpen|Unsubscribed|Entitlement|Quota/i.test(code)) return new ReviewError('permission_denied')
  if (status !== undefined && (status >= 500 || !status)) return new ReviewError('transient')
  if (/^MissingParameter\b|^InvalidParameter\.Filter\b/i.test(code)) return new ReviewError('rejected')
  if (/Project|Group/i.test(code)) return new ReviewError('space_unavailable')
  if (/Download|Fetch|URL|Unreachable/i.test(code)) return new ReviewError('source_unreachable')
  return new ReviewError('rejected')
}

const envelope = z.object({
  ResponseMetadata: z.object({ Error: z.object({ Code: z.string().optional() }).nullish() }).optional(),
  Result: z.unknown().optional(),
})

/**
 * @param context 单次调用所用的连接和传输。
 * @param action 方舟操作。
 * @param body 项目以外的参数。
 * @param schema 调用方所需的结果字段。
 * @returns 经过校验的结果，查询或删除的对象不存在时按操作语义处理。
 */
export async function call<T>(context: ReviewContext, action: Action, body: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const destination = target(context)
  try {
    const query = { Action: action, Version: '2024-01-01' }
    const payload = JSON.stringify({ ...body, ProjectName: destination.projectName })
    let url: URL
    let headers: HeadersInit
    if (destination.url) {
      // 沿用服务密钥时仅由 Host 注入，独立密钥不发往官方 OpenAPI。
      const token = context.settings.reviewSecret
      url = destination.url
      await pace(token ?? context.connection.id, action, context.signal)
      headers = { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }
    } else {
      const { accessKeyId, secretAccessKey, region } = account(context)
      await pace(accessKeyId, action, context.signal)
      const host = 'ark.' + region + '.volcengineapi.com'
      url = new URL('https://' + host)
      headers = signVolcengineRequest({
        accessKeyId, secretAccessKey, region, service: 'ark', host, method: 'POST', path: '/', query, body: payload,
      })
    }
    url.search = new URLSearchParams(query).toString()
    const response = await context.transport.request(url, {
      method: 'POST', headers, body: payload, signal: context.signal, redirect: 'error',
    })
    const data = envelope.safeParse(await response.json().catch(() => null))
    const error = data.data?.ResponseMetadata?.Error
    if (!response.ok || error) {
      const code = error?.Code ?? ''
      if (action === 'GetAssetGroup' && (response.status === 404 || /NotFound|NotExist/i.test(code))) throw new ReviewError('space_unavailable')
      if ((response.status === 404 || /NotFound|NotExist/i.test(code)) && !/Project|Group/i.test(code)) {
        if (action === 'DeleteAsset') return schema.parse({})
        if (action === 'GetAsset') return schema.parse({ Status: 'Failed' })
      }
      throw classifyFailure(code, response.status)
    }
    if (!data.success) throw new ReviewError('transient')
    return schema.parse(data.data.Result ?? {})
  } catch (error) {
    if (error instanceof ReviewError) throw error
    throw new ReviewError('transient')
  }
}
