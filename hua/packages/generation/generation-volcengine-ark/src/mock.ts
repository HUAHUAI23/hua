/** Offline fixture transport for Volcengine Ark Seedream and Seedance callers. */

import { randomUUID } from 'node:crypto'
import type { HttpTransport, ProviderMediaResolver, ProviderTaskMedia } from '@hua/provider-callers'

/** Base URL used exclusively for offline fixture replay. */
export const VOLCENGINE_ARK_MOCK_BASE_URL = 'https://ark.mock.invalid/api/v3'

/** Minimal 1x1 transparent PNG payload for deterministic Seedream mock responses. */
export const VOLCENGINE_ARK_MOCK_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const MOCK_UPDATED_AT_SECONDS = 1_800_000_000
const MOCK_LAST_FRAME_EXPIRES_SECONDS = 1_800_086_300
const IMAGE_GENERATIONS_PATH = '/api/v3/images/generations'
const VIDEO_TASKS_PATH = '/api/v3/contents/generations/tasks'

interface MockVideoTaskState {
  pollCount: number
  cancelled: boolean
  readonly returnLastFrame: boolean
  readonly duration: number
}

// 模拟任务号只携带还原结果所需的参数。重载后直接交付，不依赖上次实例的轮询次数。
function restoredVideo(id: string): MockVideoTaskState | undefined {
  const match = /^cgt-mock-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}-(\d+)-([01])$/.exec(id)
  if (!match) return undefined
  const duration = Number(match[1])
  if (!Number.isSafeInteger(duration) || duration < 1) return undefined
  return { duration, returnLastFrame: match[2] === '1', cancelled: false, pollCount: 2 }
}

/** Instance-scoped offline replay fixtures for Volcengine Ark HTTP calls. */
export interface VolcengineArkMockFixture {
  readonly baseUrl: string
  readonly transport: HttpTransport
  readonly resolveMedia: ProviderMediaResolver
  readonly dispose: () => void
}

function parseRequestBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== 'string' || body.trim().length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    // Non-JSON bodies fall back to empty metadata so the caller's own validation remains authoritative.
    return {}
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {}
}

function extractUrlAndMethod(input: RequestInfo | URL, init?: RequestInit): {
  readonly url: URL
  readonly method: string
  readonly signal?: AbortSignal
  readonly body?: BodyInit | null
} {
  if (input instanceof Request) {
    return {
      url: new URL(input.url),
      method: (init?.method ?? input.method).toUpperCase(),
      signal: init?.signal ?? input.signal,
      ...(init?.body !== undefined ? { body: init.body } : {}),
    }
  }
  return {
    url: input instanceof URL ? input : new URL(input),
    method: (init?.method ?? 'GET').toUpperCase(),
    ...(init?.signal ? { signal: init.signal } : {}),
    ...(init?.body !== undefined ? { body: init.body } : {}),
  }
}

function mockImageResponse(payload: Record<string, unknown>): Response {
  const headers = { 'x-request-id': 'req-ark-mock-image' }
  if (payload.layer_decomposition === true) {
    return Response.json({
      data: [
        {
          b64_json: VOLCENGINE_ARK_MOCK_PNG_BASE64,
          output_format: 'png',
          size: '2048x2048',
          z_index: 0,
        },
        {
          b64_json: VOLCENGINE_ARK_MOCK_PNG_BASE64,
          output_format: 'png',
          size: '2048x2048',
          z_index: 1,
          bounding_box: { x: 0, y: 0, width: 1, height: 1 },
        },
      ],
      usage: { generated_images: 2, output_tokens: 2048, total_tokens: 2048 },
    }, { headers })
  }
  if (payload.output_format === 'jpeg') {
    return Response.json({
      data: [
        {
          url: 'https://ark.mock.invalid/outputs/seedream-mock.jpg',
          output_format: 'jpeg',
          size: '2048x2048',
        },
      ],
      usage: { generated_images: 1, output_tokens: 1024, total_tokens: 1024 },
    }, { headers })
  }
  return Response.json({
    data: [
      {
        b64_json: VOLCENGINE_ARK_MOCK_PNG_BASE64,
        output_format: 'png',
        size: '2048x2048',
      },
    ],
    usage: { generated_images: 1, output_tokens: 1024, total_tokens: 1024 },
  }, { headers })
}

function mockMediaUrl(media: ProviderTaskMedia, signal?: AbortSignal): string {
  signal?.throwIfAborted()
  if (media.kind === 'image') {
    return `data:image/png;base64,${VOLCENGINE_ARK_MOCK_PNG_BASE64}`
  }
  const extension = media.kind === 'video' ? 'mp4' : 'mp3'
  return `https://ark.mock.invalid/media/${encodeURIComponent(media.mediaObjectId)}.${extension}`
}

/**
 * Create an isolated offline fixture transport for Volcengine Ark Seedream and Seedance calls.
 * @returns An instance-scoped fixture transport, mock base URL, media resolver, and disposer.
 */
export function createVolcengineArkMockFixture(): VolcengineArkMockFixture {
  const tasks = new Map<string, MockVideoTaskState>()

  const handleRequest = (input: RequestInfo | URL, init?: RequestInit): Response => {
    const { url, method, signal, body } = extractUrlAndMethod(input, init)
    signal?.throwIfAborted()
    const payload = parseRequestBody(body)

    if (method === 'POST' && url.pathname === IMAGE_GENERATIONS_PATH) {
      return mockImageResponse(payload)
    }

    if (method === 'POST' && url.pathname === VIDEO_TASKS_PATH) {
      const duration = typeof payload.duration === 'number' && Number.isSafeInteger(payload.duration) && payload.duration > 0
        ? payload.duration
        : 5
      const returnLastFrame = payload.return_last_frame === true
      const id = `cgt-mock-${randomUUID()}-${duration}-${Number(returnLastFrame)}`
      tasks.set(id, { pollCount: 0, cancelled: false, returnLastFrame, duration })
      return Response.json({ id }, { headers: { 'x-request-id': `req-ark-mock-${id}` } })
    }

    if (url.pathname.startsWith(`${VIDEO_TASKS_PATH}/`)) {
      const taskId = url.pathname.slice(VIDEO_TASKS_PATH.length + 1)
      const state = tasks.get(taskId) ?? restoredVideo(taskId)
      if (!state) {
        return Response.json(
          { error: { code: 'NotFound', message: 'Mock Ark task not found' } },
          { status: 404 },
        )
      }
      if (method === 'DELETE') {
        state.cancelled = true
        tasks.set(taskId, state)
        return new Response(null, { status: 204 })
      }
      if (method === 'GET') {
        if (state.cancelled) {
          return Response.json({ id: taskId, status: 'cancelled' })
        }
        if (state.pollCount === 0) {
          state.pollCount = 1
          return Response.json({ id: taskId, status: 'queued' })
        }
        if (state.pollCount === 1) {
          state.pollCount = 2
          return Response.json({ id: taskId, status: 'running' })
        }
        return Response.json({
          id: taskId,
          status: 'succeeded',
          updated_at: MOCK_UPDATED_AT_SECONDS,
          execution_expires_after: 172_800,
          content: {
            video_url: `https://ark.mock.invalid/outputs/${encodeURIComponent(taskId)}.mp4`,
            ...(state.returnLastFrame
              ? {
                  last_frame_url: `https://ark.mock.invalid/outputs/${encodeURIComponent(taskId)}-last-frame.jpg?x-expires=${MOCK_LAST_FRAME_EXPIRES_SECONDS}`,
                }
              : {}),
          },
          duration: state.duration,
          usage: { completion_tokens: 90, total_tokens: 100 },
        })
      }
    }

    return Response.json(
      { error: { code: 'InvalidEndpoint', message: 'Unsupported mock Ark endpoint' } },
      { status: 404 },
    )
  }

  const transport: HttpTransport = {
    request(input, init) {
      return Promise.resolve().then(() => handleRequest(input, init))
    },
  }

  return {
    baseUrl: VOLCENGINE_ARK_MOCK_BASE_URL,
    transport,
    resolveMedia: mockMediaUrl,
    dispose() {
      tasks.clear()
    },
  }
}
