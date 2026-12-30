import { buffer } from 'node:stream/consumers'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { MOCK_PNG_BASE64, getMockPngBuffer, loadLargeShotMp4, loadSampleShotMp4, type MockPngSlot } from './three-shot-media.ts'

const IMAGE_GENERATIONS_PATH = '/v1/images/generations'
const IMAGE_RECEIPT_PREFIX = `${IMAGE_GENERATIONS_PATH}/receipt/`
const IMAGE_POLL_PREFIX = `${IMAGE_GENERATIONS_PATH}/poll/`
const VIDEO_TASKS_PATH = '/api/v3/contents/generations/tasks'
const VIDEO_RECEIPT_PREFIX = `${VIDEO_TASKS_PATH}/receipt/`
const OUTPUTS_PREFIX = '/outputs/'
const MOCK_UPDATED_AT_SECONDS = 1_800_000_000
const MOCK_LAST_FRAME_EXPIRES_SECONDS = 1_800_086_300

/** Default logical HTTPS origin exposed to strict provider callers and mapped to loopback in test transport. */
export const ASYNC_PROVIDER_LOGICAL_ORIGIN = 'https://provider.replay.invalid'

/** Recorded image generation request sent to the local replay server. */
export interface RecordedImageRequest {
  readonly prompt?: string
  readonly model?: string
  readonly submissionToken?: string
  readonly body: Record<string, unknown>
}

/** Recorded video generation submission attempt sent to the local replay server. */
export interface RecordedVideoRequest {
  readonly taskId: string
  /** True when the request replayed an already-seen `submissionToken` and reused the existing task. */
  readonly duplicate: boolean
  readonly model?: string
  readonly returnLastFrame: boolean
  readonly submissionToken?: string
  readonly body: Record<string, unknown>
}

/** Hooks and tuning options for the offline BYOK image/video async replay server. */
export interface AsyncProviderReplayOptions {
  readonly beforeImage?: () => Promise<void>
  readonly beforeImagePoll?: () => Promise<void>
  /** Reject unregistered images before accepting a billable video. */
  readonly requireRegisteredImage?: boolean
  readonly beforeVideo?: () => Promise<void>
  readonly beforeVideoPoll?: (taskId: string, pollAttempt: number) => Promise<void>
  /** Number of non-terminal poll replies before a video task succeeds (`queued`, then `running`). */
  readonly videoPollsBeforeSuccess?: number
  /** Return the first shot at an ordinary file size, needed to check seeking (see `loadLargeShotMp4`). */
  readonly largeVideo?: boolean
  /** Sample clip of each video task in submission order; later tasks return clip 1. Defaults to `[1, 2]`. */
  readonly videoClips?: readonly (1 | 2)[]
  /** Logical HTTPS origin exposed to callers (mapped to local loopback by `transport`). */
  readonly logicalOrigin?: string
}

interface ImageTaskRecord {
  readonly slot: MockPngSlot
}

interface VideoTaskRecord {
  readonly id: string
  readonly submissionToken?: string
  readonly returnLastFrame: boolean
  readonly duration: number
  pollCount: number
  cancelled: boolean
}

/** Test transport mapping logical HTTPS provider URLs to the local loopback replay server. */
export interface ReplayHttpTransport {
  readonly request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

/** Running loopback server replaying BYOK image and async video provider endpoints without external network access. */
export interface AsyncProviderReplayServer {
  readonly endpoint: string
  readonly logicalOrigin: string
  readonly imageBaseUrl: string
  readonly videoBaseUrl: string
  readonly mapLogicalUrl: (url: string | URL) => string
  readonly transport: ReplayHttpTransport
  readonly imageRequests: RecordedImageRequest[]
  /** Every `POST /api/v3/contents/generations/tasks` submission attempt, including idempotent token replays. */
  readonly videoRequests: RecordedVideoRequest[]
  /** Unique provider task IDs created by non-duplicate video submissions. */
  readonly videoTaskIds: readonly string[]
  readonly close: () => Promise<void>
}

const IMAGE_SLOTS: readonly MockPngSlot[] = ['character', 'scene', 'shot1', 'shot2', 'shot3']

async function readImageEdit(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const contentType = request.headers['content-type']
  if (!contentType?.startsWith('multipart/form-data')) return undefined
  const form = await new Response(new Uint8Array(await buffer(request)), { headers: { 'content-type': contentType } }).formData()
  const images: string[] = []
  for (const item of form.getAll('image[]')) {
    if (typeof item === 'string') return undefined
    images.push(Buffer.from(await item.arrayBuffer()).toString('base64'))
  }
  return images.length ? { prompt: form.get('prompt'), model: form.get('model'), images } : undefined
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    // Malformed JSON payloads are surfaced as HTTP 400 by the caller handler.
    return undefined
  }
}

function sendJson(response: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify(payload))
}

function isAuthorized(request: IncomingMessage, apiKey: string): boolean {
  return request.headers.authorization === `Bearer ${apiKey}`
}

function serveMp4(request: IncomingMessage, response: ServerResponse, data: Buffer) {
  const rangeHeader = request.headers.range
  if (typeof rangeHeader === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader)
    if (!match) {
      response.writeHead(416, { 'content-range': `bytes */${data.length}` }).end()
      return
    }
    const start = match[1] ? Number(match[1]) : 0
    const end = match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= data.length) {
      response.writeHead(416, { 'content-range': `bytes */${data.length}` }).end()
      return
    }
    const slice = data.subarray(start, end + 1)
    response.writeHead(206, {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${data.length}`,
      'content-length': String(slice.length),
    })
    response.end(slice)
    return
  }
  response.writeHead(200, {
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'content-length': String(data.length),
  })
  response.end(data)
}

function imageSuccessPayload(slot: MockPngSlot) {
  return {
    created: MOCK_UPDATED_AT_SECONDS,
    data: [{ b64_json: MOCK_PNG_BASE64[slot] }],
    usage: { input_tokens: 16, output_tokens: 64, total_tokens: 80 },
  }
}

function normalizeLogicalOrigin(raw: string): string {
  const parsed = URL.parse(raw)
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`Invalid logicalOrigin for async provider replay: ${raw}`)
  }
  return parsed.origin
}

/**
 * Start an isolated loopback HTTP server replaying both BYOK image generation and async video generation
 * (Volcengine Ark Seedance wire format) plus local MP4 / tail-frame PNG output downloads.
 * Exposes compliant HTTPS logical URLs (`imageBaseUrl`, `videoBaseUrl`, `video_url`, `last_frame_url`)
 * and a `transport` that maps those logical URLs onto the local loopback server.
 * @param apiKey - Per-run bearer key required by all API endpoints.
 * @param options - Optional gating hooks and logical HTTPS origin.
 * @returns Loopback server handle with transport, recorded request arrays, and cleanup disposer.
 */
export async function startAsyncProviderReplay(
  apiKey: string,
  options: AsyncProviderReplayOptions = {},
): Promise<AsyncProviderReplayServer> {
  const logicalOrigin = normalizeLogicalOrigin(options.logicalOrigin ?? ASYNC_PROVIDER_LOGICAL_ORIGIN)
  const [sampleMp4, secondMp4] = await Promise.all([options.largeVideo ? loadLargeShotMp4() : loadSampleShotMp4(), loadSampleShotMp4(2)])
  const lastFramePng = getMockPngBuffer('lastFrame')
  const imageRequests: RecordedImageRequest[] = []
  const videoRequests: RecordedVideoRequest[] = []
  const videoTaskIds: string[] = []
  const imageTasksByToken = new Map<string, ImageTaskRecord>()
  const videoTasksById = new Map<string, VideoTaskRecord>()
  const videoTaskIdByToken = new Map<string, string>()
  const pollsBeforeSuccess = Math.max(0, options.videoPollsBeforeSuccess ?? 2)
  let videoSeq = 0
  let endpoint = ''

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const method = (request.method ?? 'GET').toUpperCase()

      if (method === 'GET' && url.pathname.startsWith(OUTPUTS_PREFIX)) {
        const fileName = url.pathname.slice(OUTPUTS_PREFIX.length)
        if (fileName.endsWith('.mp4')) {
          const clip = (options.videoClips ?? [1, 2])[Number(/(\d+)\.mp4$/.exec(fileName)?.[1]) - 1]
          serveMp4(request, response, clip === 2 ? secondMp4 : sampleMp4)
          return
        }
        if (fileName.endsWith('-last-frame.png')) {
          response.writeHead(200, {
            'content-type': 'image/png',
            'content-length': String(lastFramePng.length),
          })
          response.end(lastFramePng)
          return
        }
        response.writeHead(404).end()
        return
      }

      if (!isAuthorized(request, apiKey)) {
        sendJson(response, 401, { error: { code: 'Unauthorized', message: 'Invalid mock API key' } })
        return
      }

      const editing = url.pathname === '/v1/images/edits'
      if (method === 'POST' && (url.pathname === IMAGE_GENERATIONS_PATH || editing)) {
        const body = editing ? await readImageEdit(request) : await readJsonBody(request)
        if (!body) {
          sendJson(response, 400, { error: { code: 'InvalidRequest', message: 'Invalid image request' } })
          return
        }
        const rawToken = request.headers['x-hua-submission-token']
        const submissionToken = typeof rawToken === 'string' && rawToken.length > 0 ? rawToken : undefined
        const slot = IMAGE_SLOTS[imageRequests.length % IMAGE_SLOTS.length] ?? 'shot1'
        imageRequests.push({
          ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}),
          ...(typeof body.model === 'string' ? { model: body.model } : {}),
          ...(submissionToken ? { submissionToken } : {}),
          body,
        })
        if (submissionToken) {
          imageTasksByToken.set(submissionToken, { slot })
        }
        await options.beforeImage?.()
        sendJson(response, 200, imageSuccessPayload(slot))
        return
      }

      if (method === 'GET' && (url.pathname.startsWith(IMAGE_RECEIPT_PREFIX) || url.pathname.startsWith(IMAGE_POLL_PREFIX))) {
        const isPoll = url.pathname.startsWith(IMAGE_POLL_PREFIX)
        const token = decodeURIComponent(url.pathname.slice((isPoll ? IMAGE_POLL_PREFIX : IMAGE_RECEIPT_PREFIX).length))
        const record = imageTasksByToken.get(token)
        if (!record) {
          response.writeHead(404).end()
          return
        }
        if (isPoll) await options.beforeImagePoll?.()
        sendJson(response, 200, imageSuccessPayload(record.slot))
        return
      }

      if (method === 'POST' && url.pathname === VIDEO_TASKS_PATH) {
        const body = await readJsonBody(request)
        if (!body) {
          sendJson(response, 400, { error: { code: 'InvalidRequest', message: 'Invalid JSON body' } })
          return
        }
        const rawToken = request.headers['x-hua-submission-token']
        const submissionToken = typeof rawToken === 'string' && rawToken.length > 0 ? rawToken : undefined
        if (options.requireRegisteredImage && !JSON.stringify(body.content).includes('asset://')) {
          sendJson(response, 400, { error: { code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: 'Register the image' } })
          return
        }
        const returnLastFrame = body.return_last_frame === true
        const existingId = submissionToken ? videoTaskIdByToken.get(submissionToken) : undefined
        const duplicate = existingId !== undefined
        let taskId: string
        if (existingId) {
          taskId = existingId
        } else {
          videoSeq += 1
          taskId = `cgt-e2e-${String(videoSeq).padStart(3, '0')}`
          const duration = typeof body.duration === 'number' && Number.isFinite(body.duration) && body.duration > 0
            ? body.duration
            : 5
          const record: VideoTaskRecord = {
            id: taskId,
            ...(submissionToken ? { submissionToken } : {}),
            returnLastFrame,
            duration,
            pollCount: 0,
            cancelled: false,
          }
          videoTasksById.set(taskId, record)
          videoTaskIds.push(taskId)
          if (submissionToken) videoTaskIdByToken.set(submissionToken, taskId)
        }
        videoRequests.push({
          taskId,
          duplicate,
          ...(typeof body.model === 'string' ? { model: body.model } : {}),
          returnLastFrame,
          ...(submissionToken ? { submissionToken } : {}),
          body,
        })
        await options.beforeVideo?.()
        sendJson(response, 200, { id: taskId }, { 'x-request-id': `req-video-${taskId}` })
        return
      }

      if (method === 'GET' && url.pathname.startsWith(VIDEO_RECEIPT_PREFIX)) {
        const token = decodeURIComponent(url.pathname.slice(VIDEO_RECEIPT_PREFIX.length))
        const taskId = videoTaskIdByToken.get(token)
        const record = taskId ? videoTasksById.get(taskId) : undefined
        if (!record) {
          response.writeHead(404).end()
          return
        }
        sendJson(response, 200, buildVideoReply(record, logicalOrigin, pollsBeforeSuccess))
        return
      }

      if (url.pathname.startsWith(`${VIDEO_TASKS_PATH}/`)) {
        const taskId = decodeURIComponent(url.pathname.slice(VIDEO_TASKS_PATH.length + 1))
        const record = videoTasksById.get(taskId)
        if (!record) {
          sendJson(response, 404, { error: { code: 'NotFound', message: 'Mock video task not found' } })
          return
        }
        if (method === 'DELETE') {
          record.cancelled = true
          response.writeHead(204).end()
          return
        }
        if (method === 'GET') {
          const attempt = record.pollCount
          await options.beforeVideoPoll?.(taskId, attempt)
          if (record.cancelled) {
            sendJson(response, 200, { id: taskId, status: 'cancelled' })
            return
          }
          record.pollCount += 1
          sendJson(response, 200, buildVideoReply(record, logicalOrigin, pollsBeforeSuccess))
          return
        }
      }

      response.writeHead(404).end()
    })().catch(() => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(500).end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing loopback listener')
  endpoint = `http://127.0.0.1:${String(address.port)}`

  const mapLogicalUrl = (raw: string | URL): string => {
    const parsed = raw instanceof URL ? raw : new URL(raw)
    if (parsed.origin !== logicalOrigin) {
      throw new Error(`Unexpected replay request origin: ${parsed.origin} (expected ${logicalOrigin})`)
    }
    return `${endpoint}${parsed.pathname}${parsed.search}`
  }

  const transport: ReplayHttpTransport = {
    request(input, init) {
      if (input instanceof Request) {
        const mapped = mapLogicalUrl(input.url)
        return fetch(new Request(mapped, input), init)
      }
      return fetch(mapLogicalUrl(input), init)
    },
  }

  return {
    endpoint,
    logicalOrigin,
    imageBaseUrl: `${logicalOrigin}/v1`,
    videoBaseUrl: `${logicalOrigin}/api/v3`,
    mapLogicalUrl,
    transport,
    imageRequests,
    videoRequests,
    videoTaskIds,
    close: () => new Promise<void>(resolve => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

function buildVideoReply(record: VideoTaskRecord, logicalOrigin: string, pollsBeforeSuccess: number) {
  if (record.cancelled) {
    return { id: record.id, status: 'cancelled' }
  }
  if (record.pollCount <= 1 && pollsBeforeSuccess >= 2) {
    return { id: record.id, status: 'queued' }
  }
  if (record.pollCount <= pollsBeforeSuccess) {
    return { id: record.id, status: 'running' }
  }
  const encodedId = encodeURIComponent(record.id)
  return {
    id: record.id,
    status: 'succeeded',
    updated_at: MOCK_UPDATED_AT_SECONDS,
    execution_expires_after: 172_800,
    content: {
      video_url: `${logicalOrigin}${OUTPUTS_PREFIX}${encodedId}.mp4`,
      ...(record.returnLastFrame
        ? { last_frame_url: `${logicalOrigin}${OUTPUTS_PREFIX}${encodedId}-last-frame.png?x-expires=${MOCK_LAST_FRAME_EXPIRES_SECONDS}` }
        : {}),
    },
    duration: record.duration,
    usage: { completion_tokens: 90, total_tokens: 100 },
  }
}
