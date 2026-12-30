/** River 备案插件。只安装备案服务时，把本文件改名为 index.js。 */
export const inject = ['mediaReview']

async function call(context, path, init) {
  const base = context.connection.baseUrl.replace(/\/+$/, '')
  const response = await context.transport.request(base + '/assets' + path, init)
  if (!response.ok) throw new Error('素材接口请求失败')
  return response.json()
}

function assetId(value) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) throw new Error('无效素材编号')
  return value
}

const review = {
  apiVersion: 1, id: 'river-assets', name: 'River', helpUrl: 'https://river.example/assets',
  credential: 'connection', settings: [], source: 'file',
  supports: ['video/river/motion'], reviews: ['image'],
  limits: { image: { formats: ['image/png', 'image/jpeg'], maxBytes: 10485760 } },
  appliesTo: connection => connection.vendor === 'river' && connection.format === 'river-v1',
  async setup(context) {
    const result = await call(context, '/space')
    return assetId(result.space)
  },
  async submit(context, upload) {
    const result = await call(context, '?name=' + encodeURIComponent(upload.name), {
      method: 'POST', headers: { 'Content-Type': upload.mime },
      body: await new Response(upload.stream).arrayBuffer(),
    })
    return assetId(result.id)
  },
  async find(context, name) {
    const result = await call(context, '?name=' + encodeURIComponent(name))
    const matches = result.items.filter(item => item.name === name)
    if (matches.length > 1 || result.next) throw new Error('无法确认唯一素材')
    return matches.length ? assetId(matches[0].id) : undefined
  },
  async inspect(context, id) {
    const result = await call(context, '/' + encodeURIComponent(id))
    if (result.id !== id) throw new Error('素材编号不匹配')
    if (result.status === 'active') return { state: 'ready', ref: 'asset://' + id }
    if (result.status === 'failed') return { state: 'rejected', failure: 'rejected' }
    if (result.status === 'processing') return { state: 'processing' }
    throw new Error('未知审核状态')
  },
}

export function apply(ctx) {
  ctx.effect(() => ctx.mediaReview.register(review), 'river.review')
}
