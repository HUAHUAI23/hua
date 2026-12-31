/** 根据 mina 蘑菇云协议改写的独立插件。地址仅作示例，测试替换为本机模拟服务。 */
export const inject = ['connections', 'generation', 'mediaReview']

const baseUrl = 'https://relay.example.invalid/v1'
const image = 'image/openai/gpt-image-1'
const video = 'video/volcengine/doubao-seedance-2-0-260128'
const imageFormat = 'mogu-openai'
const videoFormat = 'mogu-volcengine'

async function request(context, path, body, allowMissing = false) {
  const url = (context.baseUrl ?? context.connection.baseUrl).replace(/\/+$/, '') + path
  const response = await context.transport.request(url, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(context.submissionToken && { 'Idempotency-Key': context.submissionToken }) },
    body: JSON.stringify(body),
  } : { method: 'GET' })
  if (allowMissing && response.status === 404) return { status: 'disabled' }
  if (!response.ok) throw new Error('中转站返回 HTTP ' + response.status)
  return response.json()
}

// 媒体库独立下载 HTTPS 结果。桌面走查的回环服务不对外，取回文件后以内联数据入库。
async function output(context, address, mime) {
  const url = new URL(address)
  if (url.protocol === 'https:') return { url: address }
  if (url.origin !== new URL(context.baseUrl).origin) throw new Error('无效结果地址')
  const result = await context.transport.request(url, { method: 'GET' })
  if (!result.ok) throw new Error('取回文件失败')
  return { url: `data:${mime};base64,${Buffer.from(await result.arrayBuffer()).toString('base64')}` }
}

const picture = {
  key: image, format: imageFormat,
  async start(task, context) {
    if (task.media.length) throw new Error('此示例只支持文生图')
    const { prompt, quality, size } = task.config
    const result = await request(context, '/images/generations', {
      model: context.modelAliases?.[image] ?? 'gpt-image-1', prompt, n: 1, quality, size, response_format: 'url',
    })
    return { status: 'succeeded', outputs: [await output(context, result.data[0].url, 'image/png')], usage: { images: 1 } }
  },
}

function positiveSeconds(value) {
  const number = typeof value === 'string' ? Number(value) : value
  return Number.isFinite(number) && number > 0 ? number : undefined
}

const motion = {
  key: video, format: videoFormat,
  async start(task, context) {
    const params = task.config.params
    const content = [{ type: 'text', text: params.prompt }]
    for (const item of task.media) {
      const type = item.kind + '_url'
      const url = await context.resolveMedia(item, context.signal)
      content.push({ type, [type]: { url }, role: item.role === 'reference' ? 'reference_' + item.kind : item.role })
    }
    const result = await request(context, '/videos/generations', {
      model: context.modelAliases?.[video] ?? 'doubao-seedance-2-0', content,
      duration: params.durationSeconds, ratio: params.ratio, resolution: params.resolution,
      return_last_frame: params.returnLastFrame, generate_audio: params.generateAudio,
      ...(params.webSearch && { tools: [{ type: 'web_search' }] }),
    })
    if (typeof result.id !== 'string' || !result.id.trim()) throw new Error('未收到任务号')
    return { status: 'running', providerTaskId: result.id }
  },
  async poll(_task, context) {
    const { providerTaskId } = context
    const task = await request(context, '/videos/generations/' + encodeURIComponent(providerTaskId))
    if (task.id !== providerTaskId) throw new Error('任务号不匹配')
    if (['queued', 'running', 'failed', 'cancelled'].includes(task.status)) return { providerTaskId, status: task.status }
    if (task.status !== 'succeeded') throw new Error('无法识别任务状态')
    const durationSeconds = positiveSeconds(task.duration) ?? positiveSeconds(task.usage?.billable_output_seconds)
    return {
      providerTaskId, status: 'succeeded', outputs: [await output(context, task.content.video_url, 'video/mp4')],
      ...(durationSeconds && { usage: { durationSeconds } }),
    }
  },
}

const assetName = name => name.replace(/[^\p{L}\p{N}_-]/gu, '-')
function assetId(id) {
  if (typeof id !== 'string' || !id.trim() || id !== id.trim()) throw new Error('无效素材编号')
  return id
}

const review = {
  apiVersion: 1, id: 'mogu', name: '蘑菇云', helpUrl: 'https://relay.example.invalid/assets',
  source: 'url', credential: 'connection', settings: [], supports: [video], reviews: ['image', 'video', 'audio'],
  limits: {
    image: { formats: ['image/png', 'image/jpeg'], maxBytes: 10 * 1024 * 1024 },
    video: { formats: ['video/mp4'], maxBytes: 50 * 1024 * 1024 },
    audio: { formats: ['audio/mpeg', 'audio/wav'], maxBytes: 10 * 1024 * 1024 },
  },
  appliesTo: connection => connection.vendor === 'mogu' && connection.format === videoFormat,
  async setup(context) {
    await request(context, '/assets?page=1&page_size=1')
    return context.connection.id
  },
  async submit(context, upload) {
    const result = await request(context, '/assets', {
      asset_type: upload.kind, source_url: upload.url, name: assetName(upload.name),
    })
    return assetId(result.id)
  },
  async find(context, name) {
    const exact = assetName(name)
    const result = await request(context, '/assets?page=1&page_size=20&name=' + encodeURIComponent(exact))
    const matches = result.items.filter(item => item.name === exact)
    if (matches.length > 1 || result.items.length >= 20 || result.total > result.items.length) {
      throw new Error('无法确认唯一素材')
    }
    return matches.length ? assetId(matches[0].id) : undefined
  },
  async inspect(context, id) {
    const item = await request(context, '/assets/' + encodeURIComponent(id), undefined, true)
    if (item.id !== undefined && item.id !== id) throw new Error('素材编号不匹配')
    if (item.status === 'active') return { state: 'ready', ref: item.uri ?? 'asset://' + id }
    if (item.status === 'failed' || item.status === 'disabled') return { state: 'rejected' }
    return { state: 'processing' }
  },
}

export function apply(ctx) {
  ctx.effect(() => ctx.connections.registerGenerationVendor({
    apiVersion: 1, id: 'mogu', name: '蘑菇云', keyUrl: 'https://relay.example.invalid/keys',
    offers: {
      image: { format: imageFormat, families: 'GPT Image', baseUrl },
      video: { format: videoFormat, families: 'Seedance', baseUrl },
    },
    probe: { field: 'data', path: '/models' },
    models: [], channels: [picture, motion],
  }), 'mogu.generation')
  ctx.effect(() => ctx.mediaReview.register(review), 'mogu.review')
}
