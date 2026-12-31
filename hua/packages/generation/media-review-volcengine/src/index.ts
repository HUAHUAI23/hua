/** 火山方舟 AIGC 素材库，使用独立 Access Key。 */
import type { Context } from '@deepseek-ai/cordis'
import { ReviewError, type ReviewAdapter, type ReviewContext, type ReviewOperation } from '@hua/media-review'
import {
  VOLCENGINE_ARK_FORMAT, VOLCENGINE_ARK_OFFICIAL_BASE_URL, VOLCENGINE_SEEDANCE_1_5_PRO_KEY, VOLCENGINE_SEEDANCE_KEYS,
} from '@hua/provider-callers'
import { z } from 'zod'
import { call, classifyFailure, target } from './client.ts'
import { createS3Relay } from './relay.ts'

export { createS3Relay }

const reason = z.string().trim().nullish().catch(undefined)
const groupName = 'hua-assets'
const id = z.string().regex(/^[\w.-]{1,128}$/)
const group = z.object({ Id: id, GroupType: z.string().optional(), ProjectName: z.string().optional() })
const groups = z.object({ Items: z.array(group.extend({ Name: z.string() })), TotalCount: z.int().nonnegative().optional() })
const assets = z.object({
  Items: z.array(z.object({ Id: id, Name: z.string(), GroupId: id.optional() })), NextToken: z.string().nullish(),
})
const creating = new Map<string, Promise<void>>()

async function sharedGroup(context: ReviewContext) {
  const { namespace, projectName } = target(context)
  const key = namespace + '/' + projectName
  // 同项目并发配置时串行查建，每个连接仍用自己的凭据检查权限。
  while (creating.has(key)) await creating.get(key)
  const lock = Promise.withResolvers<void>()
  creating.set(key, lock.promise)
  try {
    const ids = new Set<string>()
    for (let page = 1; page <= 5; page++) {
      const list = await call(context, 'ListAssetGroups', {
        Filter: { GroupType: 'AIGC', Name: groupName }, PageNumber: page, PageSize: 100,
      }, groups)
      for (const item of list.Items) {
        if (item.Name === groupName && (!item.GroupType || item.GroupType === 'AIGC')
          && (!item.ProjectName || item.ProjectName === projectName)) ids.add(item.Id)
      }
      if (ids.size > 1) throw new ReviewError('space_unavailable')
      if (list.TotalCount === undefined ? list.Items.length < 100 : list.TotalCount <= page * 100) {
        const existing = [...ids][0]
        if (existing) return existing
        const created = await call(context, 'CreateAssetGroup', {
          Name: groupName, GroupType: 'AIGC', Description: 'Hua AIGC assets',
        }, z.object({ Id: id.optional() }))
        if (!created.Id) throw new ReviewError('space_unavailable')
        return created.Id
      }
    }
    throw new ReviewError('space_unavailable')
  } catch (error) {
    if (error instanceof ReviewError && error.failure === 'rejected') throw new ReviewError('space_unavailable')
    throw error
  } finally {
    creating.delete(key)
    lock.resolve()
  }
}

function groupId(context: ReviewOperation) {
  const { namespace, projectName } = target(context)
  const prefix = namespace + '/' + projectName + '/'
  const parsed = id.safeParse(context.space.slice(prefix.length))
  if (!context.space.startsWith(prefix) || !parsed.success) throw new ReviewError('space_unavailable')
  return parsed.data
}

/** 与内置生成调用器共用模型目录。1.5 不支持素材引用。 */
export const adapter: ReviewAdapter = {
  apiVersion: 1, id: 'volcengine', name: '火山方舟',
  helpUrl: 'https://docs.volcengine.com/docs/ark/private-virtual-avatar-library-guide-preview',
  instructions: {
    zh: '先开通火山方舟高级创作权益包和 TOS，使用视频 API Key 同项目的访问密钥。仅支持虚拟人像库，不可使用自然人肖像。',
    en: 'Enable the Ark advanced creation package and TOS. Use access keys from the video API key project. Only virtual avatars are supported. Do not upload portraits of real people.',
  },
  source: 'url', credential: 'own',
  settings: [
    { type: 'secret', key: 'accessKeyId', label: { zh: '访问密钥 ID', en: 'Access key ID' } },
    { type: 'secret', key: 'secretAccessKey', label: { zh: '访问密钥 Secret', en: 'Secret access key' } },
    { type: 'text', key: 'region', label: { zh: '地域', en: 'Region' }, default: 'cn-beijing' },
    { type: 'text', key: 'projectName', label: { zh: '与视频 API Key 一致的项目', en: 'Project of the video API key' }, default: 'default' },
    { type: 'text', key: 'groupId', label: { zh: '虚拟人像素材组 ID（auto 自动查建）', en: 'AIGC group ID (auto to find or create)' }, default: 'auto' },
    { type: 'text', key: 'bucket', default: 'auto', label: { zh: '中转桶名称', en: 'Relay bucket name' },
      hint: { zh: '填 auto 自动查找', en: 'Enter auto to find a bucket automatically' } },
    {
      type: 'select', key: 'bucketConsent', default: 'deny',
      label: { zh: '没有可用的桶时', en: 'When no bucket is available' }, createBucket: 'confirm',
      hint: { zh: '新建私有桶将产生存储和流量费用', en: 'Creating a bucket incurs storage and traffic fees' },
      options: [
        { value: 'deny', label: { zh: '不新建', en: 'Do not create a bucket' } },
        { value: 'confirm', label: { zh: '新建私有桶', en: 'Create a private bucket' } },
      ],
    },
  ],
  supports: VOLCENGINE_SEEDANCE_KEYS.filter(key => key !== VOLCENGINE_SEEDANCE_1_5_PRO_KEY),
  reviews: ['image'],
  limits: {
    video: { formats: ['video/mp4', 'video/quicktime'], maxBytes: 200 * 1024 * 1024 },
    image: {
      formats: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/tiff', 'image/gif', 'image/heic', 'image/heif'],
      maxBytes: 30 * 1024 * 1024 - 1, width: [300, 6000], height: [300, 6000],
      aspectRatio: [0.4 + Number.EPSILON, 2.5 - 2 * Number.EPSILON],
    },
  },
  appliesTo(connection) {
    const url = URL.parse(connection.baseUrl)
    return (!connection.vendor || (connection.protocol ?? connection.vendor) === 'volcengine') && connection.format === VOLCENGINE_ARK_FORMAT
      && url?.origin === new URL(VOLCENGINE_ARK_OFFICIAL_BASE_URL).origin && !url.username && !url.password
  },
  async setup(context) {
    const { namespace, projectName } = target(context)
    const requested = context.settings.groupId
    if (requested !== 'auto' && !id.safeParse(requested).success) throw new ReviewError('space_unavailable')
    await call(context, 'ListAssetGroups', { Filter: { GroupType: 'AIGC' }, PageNumber: 1, PageSize: 1 }, groups)
    const prefix = namespace + '/' + projectName + '/'
    if (requested === 'auto') return prefix + await sharedGroup(context)
    const found = await call(context, 'GetAssetGroup', { Id: requested }, group)
    if (found.Id !== requested || found.GroupType !== 'AIGC' || (found.ProjectName && found.ProjectName !== projectName)) {
      throw new ReviewError('space_unavailable')
    }
    return prefix + found.Id
  },
  async submit(context, upload) {
    if (upload.source !== 'url' || URL.parse(upload.url)?.protocol !== 'https:') throw new ReviewError('source_unreachable')
    const result = await call(context, 'CreateAsset', {
      Name: upload.name, URL: upload.url, GroupId: groupId(context), AssetType: { image: 'Image', video: 'Video', audio: 'Audio' }[upload.kind],
    }, z.object({ Id: id }))
    return result.Id
  },
  async find(context, name) {
    const group = groupId(context)
    let token: string | undefined
    const ids = new Set<string>()
    for (let page = 0; page < 5; page++) {
      const result = await call(context, 'ListAssets', {
        Filter: { GroupIds: [group], GroupType: 'AIGC', Name: name }, MaxResults: 50, ...(token && { NextToken: token }),
      }, assets)
      for (const item of result.Items) {
        if (item.Name === name && (!item.GroupId || item.GroupId === group)) ids.add(item.Id)
      }
      if (ids.size > 1) throw new ReviewError('space_unavailable')
      if (!result.NextToken) return [...ids][0]
      token = result.NextToken
    }
    throw new ReviewError('transient')
  },
  async inspect(context, remoteId) {
    const result = await call(context, 'GetAsset', { Id: remoteId }, z.object({
      Status: z.enum(['Active', 'Failed', 'Processing']), Id: id.optional(), GroupId: id.optional(),
      FailureReason: reason, FailedReason: reason, Message: reason,
    }))
    if ((result.Id && result.Id !== remoteId) || (result.GroupId && result.GroupId !== groupId(context))) throw new ReviewError('space_unavailable')
    if (result.Status === 'Active') return { state: 'ready', ref: 'asset://' + remoteId }
    if (result.Status === 'Processing') return { state: 'processing' }
    const detail = result.FailureReason || result.FailedReason || result.Message
    return { state: 'rejected', failure: detail ? classifyFailure(detail).failure : 'unspecified' }
  },
  async remove(context, remoteId) {
    await call(context, 'DeleteAsset', { Id: remoteId }, z.object({}))
  },
}

// 两种密钥使用独立的声明，Host 只为 own 表单保存独立凭据。
function relayAdapter(credential: 'connection' | 'own'): ReviewAdapter {
  const own = credential === 'own'
  return {
    ...adapter, id: own ? 'volcengine-relay-own' : 'volcengine-relay', credential,
    name: own ? '火山格式 · 单独填写密钥' : '火山格式 · 沿用服务密钥',
    instructions: {
      zh: '仅用于虚拟人像库，备案时需要可供服务读取的临时素材地址。',
      en: 'Only virtual avatars are supported. The service needs a temporary URL to read the media.',
    },
    settings: [
      ...(own ? [{ type: 'secret' as const, key: 'reviewSecret', label: { zh: '备案密钥', en: 'Registration key' } }] : []),
      { type: 'text', key: 'reviewPath', default: '/', label: { zh: '备案路径', en: 'Registration path' },
        hint: { zh: '相对于服务地址', en: 'Relative to the service address' } },
      ...adapter.settings.filter(field => field.key === 'projectName' || field.key === 'groupId'),
    ],
    appliesTo(connection) {
      const url = URL.parse(connection.baseUrl)
      return (!connection.vendor || (connection.protocol ?? connection.vendor) === 'volcengine') && connection.format === VOLCENGINE_ARK_FORMAT
        && !!url && url.origin !== new URL(VOLCENGINE_ARK_OFFICIAL_BASE_URL).origin
        && !url.username && !url.password && !url.search && !url.hash && url.protocol === 'https:'
    },
  }
}

/** 官方格式中转站允许沿用服务密钥或使用独立的备案密钥。 */
export const relayAdapters = [relayAdapter('connection'), relayAdapter('own')] as const

export const name = 'hua-media-review-volcengine'
export const inject = ['mediaReview']

/** @param ctx 提供素材备案服务的主机。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.mediaReview.register(adapter, createS3Relay()), name)
  for (const entry of relayAdapters) ctx.effect(() => ctx.mediaReview.register(entry), entry.id)
}
