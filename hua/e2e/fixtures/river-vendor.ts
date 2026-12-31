/** 本机模拟的 River 厂商：图片同步返回，视频受理后等用例放行，密钥不对一律 401。 */
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { loadSampleShotMp4 } from './three-shot-media.ts'

/** 只在设置页填写的密钥。对话、插件文件和界面都不应出现原文。 */
export const RIVER_KEY = 'river-local-example-0000000000000000test'

export const RIVER_CLIENT = 'river-local-client-123456'

/** @param relay 模拟已有模型的中转协议和多密钥认证。@returns 模拟厂商的地址、收到的提交和放行视频的方法。 */
export async function startRiverVendor(relay = false) {
  const submissions: { path: string; token: string | undefined; body: Record<string, unknown> }[] = []
  const polled: string[] = []
  const assets: { name: string; asset_type: string; source_url: string }[] = []
  const inspections: string[] = []
  let checks = 0
  let approved = false
  let finished = false
  const files: Record<string, readonly [string, Buffer]> = {
    'still.png': ['image/png', await readFile(join(import.meta.dirname, '../ext-4/river-mountain.png'))],
    'motion.mp4': ['video/mp4', await loadSampleShotMp4()],
  }
  const server = createServer((request, response) => {
    const json = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    const authorized = relay
      ? request.headers['x-client'] === RIVER_CLIENT && request.headers['api-key'] === RIVER_KEY
        && request.headers['x-region'] === 'west' && request.headers['x-project'] === 'studio' && !request.headers.authorization
      : request.headers.authorization === `Bearer ${RIVER_KEY}`
    if (!authorized) { json(401, { error: 'unauthorized' }); return }
    const { pathname, searchParams } = new URL(request.url ?? '/', baseUrl)
    const file = files[pathname.replace('/v1/files/', '')]
    if (file) { response.writeHead(200, { 'content-type': file[0] }).end(file[1]); return }
    if (pathname === '/v1/models') { json(200, { data: [{ id: 'still' }, { id: 'motion' }] }); return }
    if (relay && request.method === 'GET' && pathname === '/v1/assets') {
      if (searchParams.get('page_size') === '1') checks++
      json(200, { items: assets.map(asset => ({ name: asset.name, id: 'river-asset' })) })
      return
    }
    if (relay && request.method === 'GET' && pathname === '/v1/assets/river-asset') {
      inspections.push('river-asset')
      json(200, { id: 'river-asset', status: approved ? 'active' : 'processing' })
      return
    }
    const query = relay ? '/v1/videos/generations/' : '/v1/videos/'
    if (request.method === 'GET' && pathname.startsWith(query)) {
      const id = pathname.slice(query.length)
      polled.push(id)
      const url = `${baseUrl}/files/motion.mp4`
      const output = relay ? { content: { video_url: url }, usage: { billable_output_seconds: '2' } } : { url, seconds: 2 }
      json(200, finished ? { id, status: 'succeeded', ...output } : { id, status: 'running' })
      return
    }
    if (request.method !== 'POST') { json(404, {}); return }
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      if (relay && pathname === '/v1/assets') {
        assets.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof assets[number])
        json(200, { id: 'river-asset' })
        return
      }
      const token = request.headers['idempotency-key']
      submissions.push({
        path: pathname, token: Array.isArray(token) ? token[0] : token,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      })
      if (relay && pathname === '/v1/images/generations') json(200, { data: [{ url: `${baseUrl}/files/still.png` }] })
      else if (pathname === '/v1/images') json(200, { url: `${baseUrl}/files/still.png` })
      else json(200, { id: `river-job-${String(submissions.length)}` })
    })()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('模拟厂商未能启动')
  const baseUrl = `http://127.0.0.1:${String(address.port)}/v1`
  return {
    baseUrl, submissions, polled, relay, assets, inspections,
    get checks() { return checks },
    approveAsset() { approved = true },
    /** 之后的查询都返回成片。 */
    finishVideo() { finished = true },
    async close() {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }
}
