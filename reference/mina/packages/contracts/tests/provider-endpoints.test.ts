import { describe, expect, test } from 'bun:test'

import {
  defaultEndpointPath,
  endpointHost,
  endpointOperationsFor,
  endpointPathIssue,
  endpointsForCapability,
  endpointUrl,
  expandEndpointTemplate,
  providerEndpointsIssues,
  providerEndpointsSchema,
  suggestedQueryEndpoint,
} from '../src/schemas/provider-endpoints'

describe('provider endpoints', () => {
  test('lists each provider operation for the capability a connection serves', () => {
    expect(endpointOperationsFor('volcengine-ark', 'image')).toEqual(['imageGeneration'])
    expect(endpointOperationsFor('volcengine-ark', 'video')).toEqual(['videoCreate', 'videoQuery'])
    expect(endpointOperationsFor('openai-images')).toEqual(['imageGeneration', 'imageEdit'])
    expect(endpointOperationsFor('google-genai')).toEqual(['imageGeneration', 'videoCreate', 'videoQuery'])
  })

  test('shows the host and the path a request uses today, on the relay or the official API', () => {
    expect(endpointHost('volcengine-ark')).toBe('ark.cn-beijing.volces.com')
    expect(endpointHost('volcengine-ark', 'https://relay.example/volcengine/v3')).toBe('relay.example')
    expect(defaultEndpointPath('volcengine-ark', 'videoQuery')).toBe('/api/v3/contents/generations/tasks/{id}')
    expect(defaultEndpointPath('volcengine-ark', 'imageGeneration', 'https://relay.example/volcengine/v3/')).toBe('/volcengine/v3/images/generations')
    expect(defaultEndpointPath('google-genai', 'videoCreate')).toBe('/v1beta/models/{model}:predictLongRunning')
  })

  test('sends a custom path to the root of the address host, and everything else below the address', () => {
    const endpoints = { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' }
    expect(endpointUrl('volcengine-ark', 'videoQuery', 'https://relay.example/volcengine/v3/', endpoints, { id: 'cgt-1' }))
      .toBe('https://relay.example/v1/videos/generations/cgt-1')
    expect(endpointUrl('volcengine-ark', 'imageGeneration', 'https://relay.example/volcengine/v3', endpoints, { model: 'm' }))
      .toBe('https://relay.example/volcengine/v3/images/generations')
    expect(endpointUrl('google-genai', 'imageGeneration', 'https://g.example', {}, { model: 'gemini 3' }))
      .toBe('https://g.example/v1beta/models/gemini%203:generateContent')
  })

  test('fills placeholders, encoding values but keeping an operation name a path', () => {
    expect(expandEndpointTemplate('/v1beta/{id}', { id: 'models/veo/operations/abc' })).toBe('/v1beta/models/veo/operations/abc')
    expect(() => expandEndpointTemplate('/{model}', {})).toThrow()
  })

  test('accepts a relay task path and rejects what a request cannot use', () => {
    expect(endpointPathIssue('videoQuery', '/v1/videos/generations/{id}')).toBeUndefined()
    expect(endpointPathIssue('videoQuery', '/v1/videos/generations')).toBe('id_required')
    expect(endpointPathIssue('videoCreate', '/v1/videos/{id}')).toBe('placeholder')
    expect(endpointPathIssue('imageGeneration', '/v1/{prompt}')).toBe('placeholder')
    // A path can never name another server.
    expect(endpointPathIssue('imageGeneration', 'https://other.example/v1/images')).toBe('format')
    expect(endpointPathIssue('imageGeneration', '/v1/images?key=1')).toBe('format')
    expect(endpointPathIssue('imageGeneration', 'images/generations')).toBe('format')
  })

  test('keeps a submit path and its query path together', () => {
    expect(providerEndpointsIssues('volcengine-ark', { videoCreate: '/v1/videos/generations' })).toEqual({ videoQuery: 'pair' })
    expect(providerEndpointsIssues('volcengine-ark', { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' })).toEqual({})
    expect(providerEndpointsSchema('openai-images').safeParse({ videoCreate: '/v1/videos' }).success).toBe(false)
  })

  test('suggests the query path a relay usually serves beside its submit path', () => {
    expect(suggestedQueryEndpoint('volcengine-ark', '/v1/videos/generations/')).toBe('/v1/videos/generations/{id}')
    expect(suggestedQueryEndpoint('google-genai', '/gemini/v1beta/models/{model}:predictLongRunning')).toBe('/gemini/v1beta/{id}')
  })

  test('keeps only the operations of the connection capability', () => {
    expect(endpointsForCapability('volcengine-ark', { imageGeneration: '/images', videoCreate: '/v1/videos/generations' }, 'image'))
      .toEqual({ imageGeneration: '/images' })
  })
})
