import { describe, expect, it } from 'bun:test'
import {
  PRIVATE_CONTENT_CACHE_CONTROL,
  PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS,
  PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
} from './private-content-redirect'

describe('private content redirect caching', () => {
  it('keeps a redirect and its bytes for half an hour', () => {
    expect(PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS).toBe(1_800)
    expect(PRIVATE_CONTENT_CACHE_CONTROL).toBe('private, max-age=1800')
  })

  it('signs for at least five minutes longer than the browser keeps the redirect', () => {
    expect(PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS).toBe(2_100)
    expect(PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS - PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS).toBeGreaterThanOrEqual(300)
  })
})
