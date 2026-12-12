import type { Context } from 'hono'

/**
 * A private image or video is served as a redirect to a signed storage URL. The browser keeps
 * the redirect and the bytes for the cache window, so a page left open does not download the
 * same picture again until it expires. The signature must outlive the cached redirect, or a
 * cached redirect would lead to an expired URL; the margin covers clock skew and a redirect
 * cached at the very end of its window.
 */
export const PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS = 1_800
export const PRIVATE_CONTENT_SIGNATURE_MARGIN_SECONDS = 300
export const PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS = PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS + PRIVATE_CONTENT_SIGNATURE_MARGIN_SECONDS
export const PRIVATE_CONTENT_CACHE_CONTROL = `private, max-age=${PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS}`
export const PRIVATE_CONTENT_VARY = 'Authorization, Cookie'

export const setPrivateContentRedirectHeaders = (c: Context): void => {
  c.header('Cache-Control', PRIVATE_CONTENT_CACHE_CONTROL)
  c.header('Vary', PRIVATE_CONTENT_VARY)
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
}
