/** 备案插件只声明配置与素材约束，单次调用的重试与持久化由 Host 负责。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ConnectionRecord } from '@hua/connections'
import type { MediaInput } from '@hua/generation'
import type { MediaObject, OpenedMedia } from '@hua/media-store'
import type { HttpTransport } from '@hua/provider-callers'
import { z } from 'zod'

export const failures = z.enum(['unspecified', 'bucket_missing', 'auth_failed', 'permission_denied', 'space_unavailable', 'rejected', 'source_unreachable', 'upload_timeout', 'transient'])
export type ReviewFailure = z.infer<typeof failures>

/** 插件只返回错误类别。限流表示请求被明确拒收，不占上传次数。 */
export class ReviewError extends HarnessError {
  readonly isDSHRemoteError: true = true
  readonly details: Readonly<Record<string, never>> = {}
  constructor(readonly failure: ReviewFailure, readonly throttled = false, readonly imageIndex?: number) {
    super(failure === 'upload_timeout' ? '素材上传超时，请检查网络或减小文件后重试。' : '素材备案未完成，请检查备案配置或素材后重试。',
      'HUA_MEDIA_REVIEW_' + failure.toUpperCase())
    this.name = 'ReviewError'
  }
}

/** 丢弃来自适配器、网络与凭据服务的原始消息和响应。 */
export function safeFailure(error: unknown): ReviewError {
  if (error instanceof ReviewError && failures.safeParse(error.failure).success) return new ReviewError(error.failure, error.throttled)
  return new ReviewError('transient')
}

const text = z.string().trim().min(1).max(256)
const label = z.strictObject({ zh: text, en: text })
const field = { key: text.regex(/^[a-zA-Z][a-zA-Z0-9_]*$/).refine(key => !Object.hasOwn(Object.prototype, key)), label }
const setting = z.discriminatedUnion('type', [
  z.strictObject({ ...field, type: z.literal('text'), default: text.optional(), hint: label.optional() }),
  z.strictObject({ ...field, type: z.literal('secret') }),
  z.strictObject({ ...field, type: z.literal('select'), default: text.optional(),
    createBucket: text.optional(), hint: label.optional(),
    options: z.array(z.strictObject({ value: text, label })).min(1) }),
])
const kind = z.enum(['image', 'video', 'audio'])
const range = z.tuple([z.number().nonnegative(), z.number().positive()]).refine(([min, max]) => min <= max)
const limit = z.strictObject({
  formats: z.array(text.regex(/^(image|video|audio)\/[a-z0-9.+-]+$/)).min(1),
  maxBytes: z.int().positive(),
  width: range.optional(), height: range.optional(), aspectRatio: range.optional(), durationMs: range.optional(),
})
const metadata = z.strictObject({
  apiVersion: z.literal(1), id: text.regex(/^[a-z0-9][a-z0-9_-]*$/), name: text,
  helpUrl: z.url({ protocol: /^https$/ }).refine(value => {
    const url = new URL(value)
    return !url.username && !url.password
  }),
  instructions: label.optional(),
  settings: z.array(setting), credential: z.enum(['own', 'connection']), source: z.enum(['url', 'file']),
  supports: z.array(text.regex(/^video\/[^/\s]+\/[^/\s]+$/)).min(1),
  reviews: z.array(kind).min(1), limits: z.partialRecord(kind, limit),
})

/** 连接过滤和插件请求看不到连接密钥或其引用。 */
export type ReviewConnection = Pick<ConnectionRecord, 'id' | 'vendor' | 'format' | 'baseUrl' | 'upstream'>

/** 仅供单次适配器请求使用，禁止记录或持久化。 */
export interface ReviewContext {
  readonly connection: ReviewConnection
  readonly settings: Readonly<Record<string, string>>
  readonly transport: HttpTransport
  readonly signal: AbortSignal
}

/** setup 后的操作仅可访问该素材空间。 */
export interface ReviewOperation extends ReviewContext {
  readonly space: string
}

/** 首次上传和按名称找回共用 name。 */
export type ReviewUpload = { name: string; kind: MediaInput['kind']; mime: string; bytes: number } & (
  | { source: 'url'; url: string }
  | { source: 'file'; stream: OpenedMedia['stream'] }
)

/** 只接受就绪记录的引用，拒绝原因用受控错误码表示。 */
export type Inspection = { state: 'processing' } | { state: 'rejected'; failure?: ReviewFailure } | { state: 'ready'; ref: string }

/** 插件每次只做一个操作。find 只有确定不存在时才返回 undefined。 */
export type ReviewAdapter = z.input<typeof metadata> & {
  readonly appliesTo: (connection: ReviewConnection) => boolean
  readonly setup: (context: ReviewContext) => Promise<string>
  readonly submit: (context: ReviewOperation, upload: ReviewUpload) => Promise<string>
  readonly find: (context: ReviewOperation, name: string) => Promise<string | undefined>
  readonly inspect: (context: ReviewOperation, remoteId: string) => Promise<Inspection>
  readonly remove?: (context: ReviewOperation, remoteId: string) => Promise<void>
}

/** 只接收随同注册的适配器的设置。key 由 Host 分配，重启后可据此清理，不持久化签名地址。 */
export interface MediaRelay {
  readonly setup: (context: ReviewContext) => Promise<void>
  readonly put: (context: ReviewOperation, key: string, file: OpenedMedia) => Promise<string>
  readonly remove: (context: ReviewOperation, key: string) => Promise<void>
}

/** 中转实现拥有临时对象，上传请求结束后撤销临时地址。 */
export type ReviewRelay = (file: OpenedMedia, signal: AbortSignal) => Promise<{ url: string; dispose(): Promise<void> }>

/** @returns 通过整体验证的声明副本，注册失败不发布部分设置。 */
export function validateAdapter(input: ReviewAdapter): ReviewAdapter {
  const { appliesTo, setup, submit, find, inspect, remove, ...data } = input
  const result = metadata.safeParse(data)
  if (!result.success || [appliesTo, setup, submit, find, inspect].some(fn => typeof fn !== 'function')
    || (remove !== undefined && typeof remove !== 'function')) throw new ReviewError('space_unavailable')
  const info = result.data
  const unique = (values: string[]) => new Set(values).size === values.length
  if (!unique(info.settings.map(item => item.key)) || !unique(info.reviews) || !unique(info.supports)
    || info.settings.some(item => item.type === 'secret') !== (info.credential === 'own')
    || info.reviews.some(type => !info.limits[type]?.formats.every(mime => mime.startsWith(type + '/')))) throw new ReviewError('space_unavailable')
  for (const item of info.settings) {
    if (item.type !== 'select') continue
    const values = item.options.map(option => option.value)
    if (item.createBucket && (!item.default || item.createBucket === item.default || !values.includes(item.createBucket))) {
      throw new ReviewError('space_unavailable')
    }
    if (!unique(values) || (item.default && !values.includes(item.default))) throw new ReviewError('space_unavailable')
  }
  return { ...info, appliesTo, setup, submit, find, inspect, ...(remove && { remove }) }
}

/** 仅允许声明的字段，密钥和普通配置分开保存。 */
export function resolveSettings(adapter: ReviewAdapter, values: Readonly<Record<string, string>>) {
  const parsed = z.record(z.string(), z.string().trim().min(1).max(4096)).safeParse(values)
  if (!parsed.success || Object.keys(values).some(key => !adapter.settings.some(item => item.key === key))) throw new ReviewError('auth_failed')
  const settings: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  for (const item of adapter.settings) {
    const value = parsed.data[item.key] ?? (item.type === 'secret' ? undefined : item.default)
    if (!value || (item.type === 'select' && !item.options.some(option => option.value === value))) throw new ReviewError('auth_failed')
    if (item.type === 'secret') secrets[item.key] = value
    else settings[item.key] = value
  }
  return { settings, secrets }
}

/** 检查媒体库实测元数据，缺少必需的尺寸或时长时拒绝。 */
export function checkMedium(adapter: ReviewAdapter, type: MediaInput['kind'], file: MediaObject): void {
  const limits = adapter.limits[type]
  const inRange = (value: number | null, bounds?: [number, number]) =>
    !bounds || (value !== null && value > 0 && value >= bounds[0] && value <= bounds[1])
  if (!limits || file.status !== 'ready' || !limits.formats.includes(file.mime)
    || file.bytes <= 0 || file.bytes > limits.maxBytes || !inRange(file.width, limits.width)
    || !inRange(file.height, limits.height) || !inRange(file.durationMs, limits.durationMs)
    || !inRange(file.width && file.height ? file.width / file.height : null, limits.aspectRatio)) throw new ReviewError('rejected')
}
