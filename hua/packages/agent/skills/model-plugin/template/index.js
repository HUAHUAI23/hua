/**
 * River 示例厂商，含一个同步返回的图片模型和一个需要轮询的视频模型。只做一种时，删掉另一个模型及其 offers 条目。
 * POST {baseUrl}/images      -> { url }
 * POST {baseUrl}/videos      -> { id }
 * GET  {baseUrl}/videos/{id} -> { id, status: 'running' | 'failed' | 'succeeded', url, seconds }
 * GET  {baseUrl}/models      -> { data: [{ id }] }
 */

export const inject = ['connections', 'generation']

const id = 'river'
const format = 'river-v1'
const baseUrl = 'http://127.0.0.1:9234/v1'
const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgAgMAAAAOFJJnAAAACVBMVEUAAAAlY77////3g29jAAAAAXRSTlMAQObYZgAAAFJJREFUeNpjYGAMBQIHBgaGUDBggAiAhFghjAAGUQgjBAsjFAoYQqOWgiCQkbUSBEGMVUAAYqSCZCKBjNCwqWFTQYrpqAuP4+EehHsZHgiwYAEAzK1eKjk2dNAAAAAASUVORK5CYII='

/** 只用 Host 给的 transport 访问厂商，密钥由 Host 加入请求。 */
async function request(context, path, body) {
  const response = await context.transport.request(context.baseUrl + path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': context.submissionToken },
    body: JSON.stringify(body),
  } : { method: 'GET' })
  if (!response.ok) throw new Error('River 返回 HTTP ' + response.status)
  return response.json()
}

/** Hua 能入库的图片和视频，按文件开头的字节识别。 */
const signatures = [
  ['image/png', /^\x89PNG/], ['image/jpeg', /^\xff\xd8\xff/], ['image/gif', /^GIF8/], ['image/webp', /^RIFF[^]{4}WEBP/],
  ['video/mp4', /^[^]{4}ftyp/], ['video/webm', /^\x1a\x45\xdf\xa3/],
]

/** 把文件内容转成 Hua 能入库的结果。类型看内容，厂商的 Content-Type 可能缺失、写错或带参数。 */
function inlineOutput(bytes) {
  const file = Buffer.from(bytes)
  const header = file.toString('latin1', 0, 16)
  const mime = signatures.find(([, pattern]) => pattern.test(header))?.[0]
  if (!mime) throw new Error('River 返回的文件不是支持的图片或视频')
  return { url: `data:${mime};base64,${file.toString('base64')}` }
}

/** 结果地址交给媒体库下载，不带密钥。媒体库不访问本机，本机服务的 HTTP 结果在这里取回。 */
async function output(context, address) {
  if (new URL(address).protocol !== 'http:') return { url: address }
  const response = await context.transport.request(address)
  if (!response.ok) throw new Error('River 的结果下载失败')
  return inlineOutput(await response.arrayBuffer())
}

/** 视频用量必须是大于 0 的有限数字，否则 Hua 只会记成一次调用。数字写成字符串时先转换，其他值拒绝。 */
function videoSeconds(value) {
  const seconds = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('River 没有返回有效的视频时长')
  return seconds
}

/** 按厂商文档改成请求体。resolveMedia 把参考图转为 HTTPS 地址或 data URL。 */
async function requestBody(model, task, context) {
  const inputs = await Promise.all(task.media.map(async item => ({
    role: item.role, url: await context.resolveMedia(item, context.signal),
  })))
  return { model, prompt: task.config.prompt, ratio: task.config.ratio, inputs }
}

/** 两个模型相同的参数处理。参数会显示在画布上，也供助手填写。 */
const shared = {
  apiFormats: [format],
  paramsSchema: z => z.strictObject({
    prompt: z.string().trim().min(1), ratio: z.enum(['16:9', '9:16']).default('16:9'),
  }),
  prepareConfig: ({ params, media }) => ({ ...params, media }),
  parseConfig: config => config,
  collectInputResources: config => config.media,
  getPricingInput: () => ({}),
}

/** 同步图片模型：start 直接返回结果。 */
const image = {
  spec: {
    ...shared, key: `image/${id}/still`, kind: 'image', displayName: 'Still',
    capabilities: { outputKind: 'image', maxOutputs: 1, maxInputImages: 2, supportsReferenceImages: true },
    getTaskMode: () => 'sync',
  },
  callers: [{
    format, key: `image/${id}/still`,
    async start(task, context) {
      const data = await request(context, '/images', await requestBody('still', task, context))
      return { status: 'succeeded', outputs: [await output(context, data.url)], usage: { images: 1 } }
    },
  }],
}

/** 异步视频模型：start 只取任务号，之后由 Host 反复调用 poll，重启后也从这里继续。 */
const video = {
  spec: {
    ...shared, key: `video/${id}/motion`, kind: 'video', displayName: 'Motion',
    capabilities: { outputKind: 'video', maxOutputs: 1, maxInputImages: 2, supportsFirstFrame: true, supportsLastFrame: true },
    getTaskMode: () => 'async',
  },
  callers: [{
    format, key: `video/${id}/motion`,
    async start(task, context) {
      const data = await request(context, '/videos', await requestBody('motion', task, context))
      if (typeof data.id !== 'string' || !data.id) throw new Error('River 没有返回任务号')
      return { status: 'running', providerTaskId: data.id }
    },
    async poll(_task, context) {
      const { providerTaskId } = context
      const data = await request(context, '/videos/' + encodeURIComponent(providerTaskId))
      if (data.id !== providerTaskId) throw new Error('River 返回了另一个任务')
      if (data.status === 'running' || data.status === 'failed') return { providerTaskId, status: data.status }
      if (data.status !== 'succeeded') throw new Error('River 返回了未知的任务状态')
      const usage = { durationSeconds: videoSeconds(data.seconds) }
      return { providerTaskId, status: 'succeeded', outputs: [await output(context, data.url)], usage }
    },
  }],
}

/** 免费的连接测试。厂商没有免费接口时整个删掉，连接仍可保存。 */
async function probe({ baseUrl, transport }) {
  const response = await transport.request(baseUrl + '/models')
  const { status } = response
  if (status === 401 || status === 403) return { outcome: 'auth', status }
  if (!response.ok) return { outcome: 'unavailable', status }
  return { outcome: Array.isArray((await response.json()).data) ? 'ok' : 'unverified', status }
}

export function apply(ctx) {
  ctx.effect(() => ctx.connections.registerGenerationVendor({
    apiVersion: 1,
    id, name: 'River', icon, keyUrl: 'https://river.example/keys',
    offers: {
      image: { format, baseUrl, families: 'Still' },
      video: { format, baseUrl, families: 'Motion' },
    },
    models: [image, video],
    probe,
  }))
}
