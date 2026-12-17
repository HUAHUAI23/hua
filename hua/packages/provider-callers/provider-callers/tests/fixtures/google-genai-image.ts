/** Redacted Google GenAI image HTTP recordings for deterministic offline replay. */

export const GOOGLE_TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

export interface GoogleGenaiRecording {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body: string
}

export const googleGenaiImageRecordings = {
  baseUrl: 'https://generativelanguage.example.test/v1beta',
  responses: {
    imagenSuccess: {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-request-id': 'google-image-ok-01' },
      body: JSON.stringify({
        predictions: [{ bytesBase64Encoded: GOOGLE_TINY_PNG_BASE64, mimeType: 'image/png' }],
      }),
    },
    geminiSuccess: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        candidates: [{
          content: { parts: [
            { text: 'Generated image' },
            { inlineData: { mimeType: 'image/jpeg', data: GOOGLE_TINY_PNG_BASE64 } },
          ] },
          finishReason: 'STOP',
        }],
        usageMetadata: { candidatesTokenCount: 12, promptTokenCount: 4, totalTokenCount: 16 },
      }),
    },
    safetyFiltered: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        promptFeedback: { blockReason: 'SAFETY' },
        candidates: [{ finishReason: 'SAFETY' }],
      }),
    },
    unauthenticated: {
      status: 401,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'redacted authentication detail' } }),
    },
    unauthorized: {
      status: 403,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'redacted authorization detail' } }),
    },
    rateLimited: {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '3' },
      body: JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'redacted quota detail' } }),
    },
    serverError: {
      status: 503,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'redacted server detail' } }),
    },
  } satisfies Record<string, GoogleGenaiRecording>,
} as const

export type GoogleGenaiResponseName = keyof typeof googleGenaiImageRecordings.responses

/** Recreate one sanitized HTTP response from the fixture recordings. */
export function replayGoogleGenaiResponse(name: GoogleGenaiResponseName): Response {
  const recording = googleGenaiImageRecordings.responses[name]
  return new Response(recording.body, { status: recording.status, headers: recording.headers })
}
