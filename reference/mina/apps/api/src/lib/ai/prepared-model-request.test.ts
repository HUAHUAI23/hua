import { expect, test } from 'bun:test'
import { measureModelInput, prepareModelRequest } from './prepared-model-request'

test('C01: media changes the input digest without copying binary data or URLs into measurements', () => {
  const measure = (image: Uint8Array | ArrayBuffer | URL | string, file: Uint8Array = new Uint8Array([1])) =>
    measureModelInput({ system: 'Read', messages: [{ role: 'user', content: [
      { type: 'image', image }, { type: 'file', data: file, mediaType: 'audio/wav' },
    ] }] })
  const a = measure(new Uint8Array([1, 2]))
  const b = measure(new Uint8Array([1, 3]))
  const c = measure(new Uint8Array([1, 2]), new Uint8Array([2]))
  expect(a.fingerprint).toBe(measure(new Uint8Array([1, 2]).buffer).fingerprint)
  expect(new Set([a.fingerprint, b.fingerprint, c.fingerprint]).size).toBe(3)
  expect(a.composition.media).toBe(2)
  const secret = measure(new URL('https://media.invalid/path?sig=private'))
  expect(JSON.stringify(secret)).not.toContain('private')
  expect(secret.fingerprint).not.toBe(measure(new URL('https://media.invalid/path?sig=changed')).fingerprint)
  expect(secret.requestCharacters).toBe(a.requestCharacters)
  expect(measure('data:image/png;base64,' + 'a'.repeat(100_000)).estimatedInputTokens).toBe(a.estimatedInputTokens)
})

test('C01: the full native schema and tool choice affect the request independently of diagnostic limits', () => {
  const request = { model: 'model', provider: 'fixture', system: 'Read', messages: [] }
  const tool = { name: 'inspect', description: 'd'.repeat(20_000), inputSchema: { type: 'object' } }
  const prepared = prepareModelRequest({ ...request, tools: [tool], limits: { maxInputCharacters: 20_000 } })
  expect(prepared.composition.tools).toBeGreaterThan(20_000)
  expect(prepared.estimatedInputTokens).toBeGreaterThan(prepareModelRequest(request).estimatedInputTokens)
  expect(() => prepared.budget()).toThrow('AI_CONTEXT_TOO_LARGE')
  expect(prepareModelRequest({ ...request, tools: [{ ...tool, description: tool.description + 'x' }] }).fingerprint)
    .not.toBe(prepared.fingerprint)
  expect(prepareModelRequest({ ...request, tools: [tool], toolChoice: 'required' }).fingerprint).not.toBe(prepared.fingerprint)
})
