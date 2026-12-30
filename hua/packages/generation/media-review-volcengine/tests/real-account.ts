/** 仅供产品负责人手动验证。默认不访问网络，不在测试套件中执行。 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { ReadableStream } from 'node:stream/web'
import { setTimeout as delay } from 'node:timers/promises'
import { newConnectionId, newMediaObjectId } from '@hua/ids'
import { ReviewError, type ReviewContext, type ReviewOperation } from '@hua/media-review'
import { VOLCENGINE_ARK_FORMAT, VOLCENGINE_ARK_OFFICIAL_BASE_URL, VOLCENGINE_SEEDANCE_2_0_MODEL } from '@hua/provider-callers'
import { z } from 'zod'
import { adapter, createS3Relay } from '../src/index.ts'

const results = {
  '高级创作权益与项目权限': '未验证',
  '私有桶与一天清理规则': '未验证',
  '签名地址可读取原件': '未验证',
  '方舟异步读取与虚拟人像入库': '未验证',
  '首尾帧同时使用 asset://': '未验证',
  '错误码名称': '未观察到',
  '中转清理': '未上传',
  '备案清理': '未上传',
}
const codes = new Set<string>()
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function verify() {
  const env = z.object({
    VOLCENGINE_ACCESS_KEY_ID: z.string().min(8), VOLCENGINE_SECRET_ACCESS_KEY: z.string().min(8),
    ARK_API_KEY: z.string().min(1), HUA_MRV_PNG: z.string().min(1),
  }).parse(process.env)
  const size = (await stat(env.HUA_MRV_PNG)).size
  if (size < 24 || size >= 30 * 1024 * 1024) throw new ReviewError('rejected')
  const bytes = await readFile(env.HUA_MRV_PNG)
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new ReviewError('rejected')
  const signal = AbortSignal.timeout(600_000)
  const key = 'hua-check-' + randomUUID()
  const baseUrl = VOLCENGINE_ARK_OFFICIAL_BASE_URL
  const settings = {
    accessKeyId: env.VOLCENGINE_ACCESS_KEY_ID, secretAccessKey: env.VOLCENGINE_SECRET_ACCESS_KEY,
    projectName: process.env.HUA_MRV_PROJECT ?? 'default', region: 'cn-beijing', groupId: 'auto',
    bucket: process.env.HUA_MRV_BUCKET ?? 'auto', bucketConsent: 'confirm',
  }
  const observe = (value: unknown) => {
    const code = z.string().regex(/^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/).safeParse(value)
    if (code.success && ![settings.accessKeyId, settings.secretAccessKey, env.ARK_API_KEY].some(secret => code.data.includes(secret))) {
      codes.add(code.data)
    }
  }
  const context: ReviewContext = {
    signal, settings, connection: { baseUrl, id: newConnectionId(), vendor: 'volcengine', format: VOLCENGINE_ARK_FORMAT, upstream: 'official' },
    transport: { async request(input, init) {
      const response = await fetch(input, init)
      if (new URL(response.url).hostname.endsWith('.volcengineapi.com')) {
        const data = z.object({ ResponseMetadata: z.object({ Error: z.object({ Code: z.string() }) }) })
          .safeParse(await response.clone().json().catch(() => null))
        observe(data.data?.ResponseMetadata.Error.Code)
      }
      return response
    } },
  }
  const op: ReviewOperation = { ...context, space: await adapter.setup(context) }
  results['高级创作权益与项目权限'] = '素材组可访问'
  const relay = createS3Relay()
  await relay.setup(op)
  results['私有桶与一天清理规则'] = '通过'
  let remote: string | undefined
  let sent = false
  try {
    const sha256 = digest(bytes)
    const url = await relay.put(op, key, {
      object: {
        id: newMediaObjectId(), sha256, mime: 'image/png', bytes: bytes.length, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20),
        fps: null, durationMs: null, hasAudio: false, purpose: 'upload', sourceKind: 'stream', status: 'ready',
      },
      range: { start: 0, end: bytes.length - 1 },
      stream: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }),
    })
    const read = await fetch(url, { signal, redirect: 'error' })
    if (!read.ok || digest(await read.bytes()) !== sha256) throw new ReviewError('source_unreachable')
    results['签名地址可读取原件'] = '通过'
    sent = true
    remote = await adapter.submit(op, { source: 'url', url, kind: 'image', mime: 'image/png', name: key, bytes: bytes.length })
    let asset: string
    while (true) {
      const state = await adapter.inspect(op, remote)
      if (state.state === 'rejected') throw new ReviewError(state.failure ?? 'unspecified')
      if (state.state === 'ready') { asset = state.ref; break }
      await delay(5000, undefined, { signal })
    }
    results['方舟异步读取与虚拟人像入库'] = '通过'
    await relay.remove(op, key)
    results['中转清理'] = '通过'
    const tasks = baseUrl + '/contents/generations/tasks'
    const headers = { Authorization: 'Bearer ' + env.ARK_API_KEY, 'Content-Type': 'application/json' }
    const video = async (id?: string) => {
      const response = await fetch(tasks + (id ? '/' + id : ''), {
        signal, redirect: 'error', headers, method: id ? 'GET' : 'POST',
        ...(!id && { body: JSON.stringify({
          model: VOLCENGINE_SEEDANCE_2_0_MODEL, duration: 4, ratio: 'adaptive', generate_audio: false,
          content: [{ type: 'text', text: '镜头轻轻平移后回到原位' },
            ...['first_frame', 'last_frame'].map(role => ({ type: 'image_url', role, image_url: { url: asset } }))],
        }) }),
      })
      const data = z.object({ id: z.string().regex(/^[\w-]+$/).optional(), status: z.string().optional(),
        error: z.object({ code: z.string() }).nullish() }).parse(await response.json())
      observe(data.error?.code)
      if (!response.ok || data.error) throw new ReviewError('rejected')
      return data
    }
    results['首尾帧同时使用 asset://'] = '结果未知，请先到方舟控制台核对任务，勿重复提交'
    const { id } = await video()
    if (!id) throw new ReviewError('transient')
    while (true) {
      await delay(5000, undefined, { signal })
      const { status } = await video(id)
      if (status === 'succeeded') break
      if (status !== 'queued' && status !== 'running') throw new ReviewError('rejected')
    }
    results['首尾帧同时使用 asset://'] = '通过'
  } finally {
    const cleanup = { ...op, signal: AbortSignal.timeout(30_000) }
    if (results['中转清理'] !== '通过') {
      results['中转清理'] = await relay.remove(cleanup, key).then(() => '通过', () => '请核对生命周期规则')
    }
    if (sent) {
      results['备案清理'] = '请到素材库核对'
      const id = remote ?? await adapter.find(cleanup, key)
      if (id && adapter.remove) {
        await adapter.remove(cleanup, id)
        results['备案清理'] = '通过'
        await adapter.inspect(cleanup, id)
      }
    }
  }
}

console.log('仅限不与自然人肖像雷同的虚拟人像。将创建或复用素材组和私有桶，产生存储、流量和一次 4 秒视频生成费用。')
if (process.argv.includes('--accept-storage-and-video-charges')) {
  try {
    await verify()
  } catch (error) {
    process.exitCode = 1
    console.error(error instanceof ReviewError ? error.failure : '验证中断，请检查环境变量、素材和方舟控制台。')
  }
  if (codes.size) results['错误码名称'] = [...codes].join(', ')
  console.table(results)
} else {
  console.log('未确认费用，未联网。')
}
