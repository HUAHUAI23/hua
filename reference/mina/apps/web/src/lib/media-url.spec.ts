import { describe, expect, test } from 'bun:test'

import {
  accountAvatarContentUrl,
  isProbablyPresignedStorageUrl,
  mediaObjectContentUrl,
  previewUrlForMedia,
  storageObjectContentUrl,
  userAvatarContentUrl,
} from './media-url'

const originalWindow = globalThis.window
const localStorageStore = new Map<string, string>()

const installBrowserWindow = (): void => {
  localStorageStore.clear()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        origin: 'https://app.example.test',
      },
      localStorage: {
        getItem: (key: string) => localStorageStore.get(key) ?? null,
        removeItem: (key: string) => {
          localStorageStore.delete(key)
        },
        setItem: (key: string, value: string) => {
          localStorageStore.set(key, value)
        },
      },
    },
  })
}

const restoreWindow = (): void => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: originalWindow,
  })
}

const withBrowserWindow = (run: () => void): void => {
  installBrowserWindow()
  try {
    run()
  } finally {
    restoreWindow()
  }
}

test('storage preview URLs preserve account scope, encode ids and refresh without credentials', () => {
  withBrowserWindow(() => {
    const owner = storageObjectContentUrl('image/id')
    const admin = storageObjectContentUrl('image/id', 'user/id')
    expect(new URL(owner).pathname).toBe('/api/account/storage/objects/image%2Fid/content')
    expect(new URL(admin).pathname).toBe('/api/admin/users/user%2Fid/storage/objects/image%2Fid/content')
    expect(previewUrlForMedia({ url: admin }, 1)).toBe(`${admin}?_r=1`)
    expect(previewUrlForMedia({ url: owner }, 2)).toBe(`${owner}?_r=2`)
  })
})

describe('media URL helpers', () => {
  test('style media retries refresh public and admin redirects without losing query parameters', () => withBrowserWindow(() => {
    for (const scope of ['', 'admin/']) {
      const path = `/api/style-library/${scope}style_1/media/image_1?v=cover`
      const first = new URL(previewUrlForMedia({ url: path })!)
      const retried = new URL(previewUrlForMedia({ url: path }, 2)!)
      expect(first.origin).toBe('https://app.example.test')
      expect(first.searchParams.get('_r')).toBeNull()
      expect(retried.searchParams.get('v')).toBe('cover')
      expect(retried.searchParams.get('_r')).toBe('2')
      expect(previewUrlForMedia({ url: first.toString() }, 1)).toBe(`${first}&_r=1`)
    }
  }))

  test('market cover retries get fresh redirects while retaining their cover version', () => withBrowserWindow(() => {
    for (const scope of ['listings', 'versions']) {
      for (const variant of ['card', 'hero']) {
        const path = `/api/market/${scope}/item/cover/${variant}?v=media_1`
        const first = new URL(previewUrlForMedia({ url: path })!)
        const retried = new URL(previewUrlForMedia({ url: path }, 2)!)
        expect(first.origin).toBe('https://app.example.test')
        expect(first.searchParams.get('_r')).toBeNull()
        expect(retried.searchParams.get('v')).toBe('media_1')
        expect(retried.searchParams.get('_r')).toBe('2')
        expect(previewUrlForMedia({ url: first.toString() }, 1)).toBe(`${first}&_r=1`)
      }
    }
    expect(previewUrlForMedia({ url: '/api/media-objects/draft_cover/content' }, 1)).toBe('https://app.example.test/api/media-objects/draft_cover/content?_r=1')
    expect(previewUrlForMedia({ url: 'https://images.test/photo.png?v=1' }, 1)).toBe('https://images.test/photo.png?v=1')
  }))

  test('ignores malformed HTTP media URLs', () => {
    expect(previewUrlForMedia({ url: 'https://' }, 1)).toBeUndefined()
  })

  test('returns stable media content URLs without exposing auth tokens', () => withBrowserWindow(() => {
    localStorageStore.set(
      'mina.auth.session',
      JSON.stringify({
        session: {
          expiresAt: '2999-01-01T00:00:00.000Z',
          id: 'session_1',
          token: 'token value token value token value',
          userId: 'user_1',
        },
        user: {
          createdAt: '2026-06-09T00:00:00.000Z',
          email: 'user@example.test',
          id: 'user_1',
          role: 'user',
          updatedAt: '2026-06-09T00:00:00.000Z',
        },
      }),
    )

    const url = new URL(mediaObjectContentUrl('media/1', 2))

    expect(url.origin).toBe('https://app.example.test')
    expect(url.pathname).toBe('/api/media-objects/media%2F1/content')
    expect(url.searchParams.get('token')).toBeNull()
    expect(url.searchParams.get('_r')).toBe('2')
  }))

  test('returns account avatar content URLs only when an avatar version exists', () => withBrowserWindow(() => {
    expect(accountAvatarContentUrl(undefined)).toBeUndefined()
    expect(accountAvatarContentUrl({})).toBeUndefined()

    const url = new URL(accountAvatarContentUrl({ avatarUpdatedAt: '2026-06-09T00:00:00.000Z', refreshNonce: 1 }) ?? '')

    expect(url.pathname).toBe('/api/account/avatar/content')
    expect(url.searchParams.get('v')).toBe('2026-06-09T00:00:00.000Z')
    expect(url.searchParams.get('token')).toBeNull()
    expect(url.searchParams.get('_r')).toBe('1')
  }))

  test('returns collaborator user avatar URLs only when user, avatar version, and resource scope exist', () => withBrowserWindow(() => {
    expect(userAvatarContentUrl(undefined)).toBeUndefined()
    expect(userAvatarContentUrl({ avatarUpdatedAt: '2026-06-09T00:00:00.000Z' })).toBeUndefined()
    expect(userAvatarContentUrl({ userId: 'user_1' })).toBeUndefined()
    expect(userAvatarContentUrl({
      avatarUpdatedAt: '2026-06-09T00:00:00.000Z',
      userId: 'user_1',
    })).toBeUndefined()

    const url = new URL(userAvatarContentUrl({
      avatarUpdatedAt: '2026-06-09T00:00:00.000Z',
      refreshNonce: 2,
      resourceId: 'workflow/1',
      resourceType: 'workflow',
      userId: 'user/1',
    }) ?? '')

    expect(url.pathname).toBe('/api/account/users/user%2F1/avatar/content')
    expect(url.searchParams.get('v')).toBe('2026-06-09T00:00:00.000Z')
    expect(url.searchParams.get('resourceId')).toBe('workflow/1')
    expect(url.searchParams.get('resourceType')).toBe('workflow')
    expect(url.searchParams.get('token')).toBeNull()
    expect(url.searchParams.get('_r')).toBe('2')
  }))

  test('normalizes managed media resources to stable content URLs', () => withBrowserWindow(() => {
    expect(new URL(previewUrlForMedia({ mediaObjectId: 'media_1', url: 's3://bucket/key' }) ?? '').pathname).toBe(
      '/api/media-objects/media_1/content',
    )
    expect(new URL(previewUrlForMedia({ url: 'mina://media/media_2' }) ?? '').pathname).toBe(
      '/api/media-objects/media_2/content',
    )
  }))

  test('does not render probable direct presigned storage URLs as previews', () => withBrowserWindow(() => {
    const s3Url = 'https://bucket.s3.amazonaws.com/key?X-Amz-Credential=a&X-Amz-Signature=b&X-Amz-Expires=300'
    const r2Url = 'https://example.r2.cloudflarestorage.com/key?X-Amz-Signature=b'
    const cloudFrontUrl = 'https://cdn.example.test/key?Expires=1780980000&Signature=s&Key-Pair-Id=kp'
    const gcsUrl = 'https://storage.googleapis.com/bucket/key?X-Goog-Credential=a&X-Goog-Signature=b'
    const azureUrl = 'https://account.blob.core.windows.net/container/key?sv=2026-01-01&se=2999-01-01&sp=r&sig=s'
    const cosUrl = 'https://bucket.cos.ap-shanghai.myqcloud.com/key?q-ak=a&q-signature=s&q-sign-time=1;2'

    expect(isProbablyPresignedStorageUrl(s3Url)).toBe(true)
    expect(isProbablyPresignedStorageUrl(cloudFrontUrl)).toBe(true)
    expect(isProbablyPresignedStorageUrl(gcsUrl)).toBe(true)
    expect(isProbablyPresignedStorageUrl(azureUrl)).toBe(true)
    expect(isProbablyPresignedStorageUrl(cosUrl)).toBe(true)
    expect(isProbablyPresignedStorageUrl('https://cdn.example.test/image.png?width=200')).toBe(false)
    expect(previewUrlForMedia({ url: s3Url })).toBeUndefined()
    expect(previewUrlForMedia({ url: r2Url })).toBeUndefined()
    expect(previewUrlForMedia({ url: cloudFrontUrl })).toBeUndefined()
    expect(previewUrlForMedia({ url: 's3://bucket/key' })).toBeUndefined()
  }))
})
