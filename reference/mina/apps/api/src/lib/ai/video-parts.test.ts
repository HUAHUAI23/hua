import { describe, expect, test } from 'bun:test'
import { APICallError } from 'ai'

import { isVideoFetchFailure, isVideoInputRejection, rewriteVideoParts, videoPart } from './video-parts'

describe('video parts', () => {
  test('a marked text part becomes a video_url part; other bodies are untouched', () => {
    const part = videoPart('https://example.test/clip.mp4', 'reference R1–R4')
    expect(part.text).toBe('[video: reference R1–R4]')
    // What the openai-compatible provider puts on the wire: the options spread onto the part.
    const body = { model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'task' }, { type: 'text', text: part.text, minaVideo: 'https://example.test/clip.mp4' }] }] }
    expect(rewriteVideoParts(body) as unknown).toEqual({ model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'task' }, { type: 'video_url', video_url: { url: 'https://example.test/clip.mp4' } }] }] })
    const plain = { model: 'm', messages: [{ role: 'user', content: 'hello' }] }
    expect(rewriteVideoParts(plain)).toBe(plain)
  })

  test('a refusal of video input is told apart from a video that could not be fetched', () => {
    const refusal = new APICallError({ message: 'Bad Request', url: 'u', requestBodyValues: {}, statusCode: 400, responseBody: '{"error":{"message":"Invalid content type: video_url is not supported for this model"}}' })
    const fetch = new APICallError({ message: 'Bad Request', url: 'u', requestBodyValues: {}, statusCode: 400, responseBody: '{"error":{"message":"Failed to download video from url: timeout"}}' })
    const tooLarge = new APICallError({ message: 'Payload Too Large', url: 'u', requestBodyValues: {}, statusCode: 413, responseBody: '' })
    const outage = new APICallError({ message: 'Service Unavailable', url: 'u', requestBodyValues: {}, statusCode: 503, responseBody: 'video service busy, not supported now' })
    expect(isVideoInputRejection(refusal)).toBe(true)
    expect(isVideoInputRejection(fetch)).toBe(false)
    expect(isVideoFetchFailure(fetch)).toBe(true)
    expect(isVideoFetchFailure(tooLarge)).toBe(true)
    expect(isVideoInputRejection(outage)).toBe(false)
    // Wrapped as the chat runtime wraps it: the upstream's words live in the debug message.
    expect(isVideoInputRejection({ classification: { debugMessage: 'Provider said: video input is unsupported (400)' }, message: 'failed' })).toBe(true)
  })
})
