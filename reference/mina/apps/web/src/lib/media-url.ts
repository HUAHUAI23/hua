import { webEnv } from '../config/env'

const mediaObjectUrlPattern = /^mina:\/\/media\/([^/?#]+)$/
const refreshableContentPath = (path: string): boolean =>
  /^\/api\/(?:admin|account\/storage|media-objects)\/.+\/content$/.test(path)
  || /^\/api\/market\/(?:listings|versions)\/[^/]+\/cover\/(?:card|hero)$/.test(path)
  || /^\/api\/workspace-promotions\/modal-image$/.test(path)
  || /^\/api\/style-library\/(?:admin\/)?[^/]+\/media\/[^/]+$/.test(path)

/** An API path as an absolute URL, wherever the API is served from. */
export const apiPath = (path: string): string => {
  const base = webEnv.apiBaseUrl === '/' ? window.location.origin : webEnv.apiBaseUrl
  return new URL(path, base).toString()
}

const withRefreshNonce = (url: string, refreshNonce: number | undefined): string => {
  if (!refreshNonce) {
    return url
  }
  const next = new URL(url)
  next.searchParams.set('_r', String(refreshNonce))
  return next.toString()
}

export const mediaObjectContentUrl = (mediaObjectId: string, refreshNonce?: number): string => {
  return withRefreshNonce(apiPath(`/api/media-objects/${encodeURIComponent(mediaObjectId)}/content`), refreshNonce)
}

export const storageObjectContentUrl = (objectId: string, userId?: string): string =>
  apiPath(userId
    ? `/api/admin/users/${encodeURIComponent(userId)}/storage/objects/${encodeURIComponent(objectId)}/content`
    : `/api/account/storage/objects/${encodeURIComponent(objectId)}/content`)

/**
 * The task media path the administration console may read. It is task-scoped by
 * design — the API only serves a resource that belongs to the named task — so
 * an operator can see what a run produced without gaining a general key to
 * another account's storage.
 */
export const adminTaskResourceContentUrl = (
  input: { refreshNonce?: number | undefined; resourceId: string; taskId: string },
): string =>
  withRefreshNonce(
    apiPath(`/api/admin/tasks/${encodeURIComponent(input.taskId)}/resources/${encodeURIComponent(input.resourceId)}/content`),
    input.refreshNonce,
  )

export const accountAvatarContentUrl = (
  input: { avatarUpdatedAt?: string | undefined; refreshNonce?: number | undefined } | undefined,
): string | undefined => {
  if (!input?.avatarUpdatedAt) {
    return undefined
  }
  const params = new URLSearchParams()
  params.set('v', input.avatarUpdatedAt)
  return withRefreshNonce(apiPath(`/api/account/avatar/content?${params.toString()}`), input.refreshNonce)
}

export const userAvatarContentUrl = (
  input: {
    avatarUpdatedAt?: string | undefined
    refreshNonce?: number | undefined
    resourceId?: string | undefined
    resourceType?: 'project' | 'workflow' | undefined
    userId?: string | undefined
  } | undefined,
): string | undefined => {
  if (!input?.avatarUpdatedAt || !input.userId || !input.resourceId || !input.resourceType) {
    return undefined
  }
  const params = new URLSearchParams()
  params.set('v', input.avatarUpdatedAt)
  params.set('resourceId', input.resourceId)
  params.set('resourceType', input.resourceType)
  return withRefreshNonce(apiPath(`/api/account/users/${encodeURIComponent(input.userId)}/avatar/content?${params.toString()}`), input.refreshNonce)
}

export const isProbablyPresignedStorageUrl = (value: string): boolean => {
  if (!/^https?:\/\//i.test(value)) {
    return false
  }
  try {
    const url = new URL(value)
    const keys = new Set([...url.searchParams.keys()].map((key) => key.toLowerCase()))
    const hasAny = (...names: string[]): boolean => names.some((name) => keys.has(name.toLowerCase()))
    const hasAll = (...names: string[]): boolean => names.every((name) => keys.has(name.toLowerCase()))
    const hasPrefix = (prefix: string): boolean => [...keys].some((key) => key.startsWith(prefix.toLowerCase()))

    return (
      hasPrefix('x-amz-') ||
      hasPrefix('x-goog-') ||
      hasAll('signature', 'key-pair-id') ||
      hasAll('ossaccesskeyid', 'signature', 'expires') ||
      (hasAll('sig', 'se') && hasAny('sp', 'sv', 'sr')) ||
      (hasAll('q-signature', 'q-ak') && hasAny('q-sign-time', 'q-key-time'))
    )
  } catch {
    return false
  }
}

export const previewUrlForMedia = (
  input: { mediaObjectId?: string | undefined; url: string } | undefined,
  refreshNonce?: number,
): string | undefined => {
  if (!input) {
    return undefined
  }
  if (input.mediaObjectId) {
    return mediaObjectContentUrl(input.mediaObjectId, refreshNonce)
  }
  const mediaObjectId = mediaObjectUrlPattern.exec(input.url)?.[1]
  if (mediaObjectId) {
    return mediaObjectContentUrl(mediaObjectId, refreshNonce)
  }
  if (input.url.startsWith('s3://')) {
    return undefined
  }
  if (isProbablyPresignedStorageUrl(input.url)) {
    return undefined
  }
  // Managed previews use the same private redirect and refresh policy as media content.
  if (input.url.startsWith('/api/') && refreshableContentPath(input.url.split(/[?#]/, 1)[0]!)) {
    return withRefreshNonce(apiPath(input.url), refreshNonce)
  }
  if (/^https?:\/\//i.test(input.url)) {
    try {
      const url = new URL(input.url)
      if (refreshableContentPath(url.pathname)) {
        return withRefreshNonce(input.url, refreshNonce)
      }
    } catch {
      return undefined
    }
  }
  return input.url
}
