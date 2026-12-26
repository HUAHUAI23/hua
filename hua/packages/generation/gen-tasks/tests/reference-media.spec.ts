import { ReadableStream } from 'node:stream/web'
import { buffer } from 'node:stream/consumers'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionSelector, type ConnectionRecord } from '@hua/connections'
import { ModelKeySchema } from '@hua/contracts'
import * as generation from '@hua/generation'
import * as openai from '@hua/generation-openai-images'
import { newProjectId } from '@hua/ids'
import { Config, MEDIA_MIGRATIONS } from '@hua/media-store'
import * as catalog from '@hua/model-catalog'
import type { HttpTransport } from '@hua/provider-callers'
import { createMockHttpServer, createTestEnvironment, jsonResponse } from '@hua/test-support'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Store } from '../../../media/media-store/src/store.ts'
import * as google from '../../generation-google-genai/src/index.ts'
import * as ark from '../../generation-volcengine-ark/src/index.ts'
import * as tasks from '../src/index.ts'
import { binding, origin } from './fixture.ts'

const cases = [
  ['Seedream', catalog.volcengineSeedreamProSpec.key, '/images/generations', 'image'],
  ['Seedance', catalog.volcengineSeedance20Spec.key, '/contents/generations/tasks', 'content.1.image_url.url'],
  ['Gemini', ModelKeySchema.parse('image/google/gemini-3.1-flash-image-preview'), ':generateContent', 'contents.0.parts.1.inlineData'],
  ['Veo', ModelKeySchema.parse('video/google/veo-3.1-generate-preview'), ':predictLongRunning', 'instances.0.image.inlineData'],
  ['OpenAI', openai.openAIImageSpec.key, '/images/edits', 'image[]'],
] as const

it.each(cases)('sends the original image through the real %s Host adapter', async (vendor, model, suffix, field) => {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const env = await createTestEnvironment()
  onTestFinished(() => env.cleanup())
  const http = await createMockHttpServer()
  onTestFinished(() => http.cleanup())
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const db = env.database
  db.registerMigrations('media', MEDIA_MIGRATIONS)
  db.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  db.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  const store = new Store(db, env.home, Config({}), {
    async probe() {
      return { format: { format_name: 'wav', duration: '3' }, streams: [{ codec_type: 'audio' }] }
    },
  })
  const projectId = newProjectId()
  store.registerOwnerKind('canvas_node', 'backup')
  store.registerOwnerScope('canvas_node', () => projectId)
  const bytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#a1b2c3' } }).png().toBuffer()
  const upload = (content: Buffer) => store.importStream(new ReadableStream({ start(c) { c.enqueue(content); c.close() } }), {
    purpose: 'upload', owner: { kind: 'canvas_node', id: origin.nodeId, role: 'source' },
  })
  const image = await upload(bytes)
  const wav = Buffer.from('RIFF0000WAVEfixture')
  const audio = vendor === 'Seedance' ? await upload(wav) : undefined
  ctx.provide('huaDb', db)
  ctx.provide('mediaStore', store)
  ctx.provide('canvas', { get: () => ({ id: origin.canvasId, projectId }) })
  ctx.provide('jobs', {})
  await ctx.plugin(generation)
  await ctx.plugin(catalog)
  await ctx.plugin(google)
  await ctx.plugin(ark)
  await ctx.plugin(openai)
  const { kind, apiFormats } = ctx.generation.spec(model)
  const selector = new ConnectionSelector()
  const format = apiFormats[0]
  if (!format) throw new Error('Missing model format')
  selector.register({ ...binding, kind, format, models: [model], baseUrl: 'https://relay.invalid' })
  ctx.provide('connections', { selector, select: selector.select.bind(selector), list: selector.list.bind(selector) })
  let path = ''
  let received: Response | undefined
  const transport: HttpTransport = {
    request(input, init) {
      path = new URL(input instanceof Request ? input.url : input).pathname
      return fetch(http.baseUrl + '/submit', init)
    },
  }
  ctx.provide('generationRouteResolver', {
    resolve: (connection: ConnectionRecord, taskId: string, submissionToken: string, signal: AbortSignal) => ({
      taskId, submissionToken, signal, transport, format: connection.format, baseUrl: connection.baseUrl,
      source: connection.source, connectionId: connection.id,
    }),
  })
  await ctx.plugin(tasks)
  const data = bytes.toString('base64')
  const inlineData = { mimeType: 'image/png', data }
  http.route('POST', '/submit', async (req, res) => {
    received = new Response(new Uint8Array(await buffer(req)), { headers: { 'content-type': req.headers['content-type']! } })
    const responses = {
      Seedream: { data: [{ b64_json: data, output_format: 'png' }] },
      Seedance: { id: 'cgt-reference' },
      Gemini: { candidates: [{ content: { parts: [{ inlineData }] } }] },
      Veo: { name: 'operations/reference' },
      OpenAI: { data: [{ b64_json: data }] },
    }
    jsonResponse(res, responses[vendor])
  })
  const { id } = ctx.genTasks.create({
    draft: { model, params: { prompt: '海浪' }, media: [{
      mediaObjectId: image.id, kind: 'image', role: vendor === 'Veo' ? 'first_frame' : 'reference',
    }, ...(audio ? [{ mediaObjectId: audio.id, kind: 'audio' as const, role: 'reference' as const }] : [])] },
    origin, source: 'byok', idempotencyKey: vendor,
  })
  await vi.waitFor(() => {
    expect(ctx.genTasks.get(id)?.status).toBe(kind === 'video' ? 'running' : 'succeeded')
  }, { timeout: 3000 })
  expect(path.endsWith(suffix)).toBe(true)
  if (!received) throw new Error('Missing loopback request')
  if (vendor === 'OpenAI') {
    const form = await received.formData()
    const file = form.get(field)
    if (!(file instanceof File)) throw new Error('Missing multipart image')
    expect(file.type).toBe('image/png')
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes)
    expect(form.has('inputIds')).toBe(false)
  } else {
    const body: unknown = await received.json()
    expect(body).toHaveProperty(field, vendor === 'Veo' || vendor === 'Gemini' ? inlineData : 'data:image/png;base64,' + data)
    if (audio) expect(body).toHaveProperty('content.2.audio_url.url', 'data:audio/wav;base64,' + wav.toString('base64'))
  }
  expect(JSON.stringify(db.read(tx => tx.all('SELECT * FROM gen_tasks')))).not.toContain(data)
})
