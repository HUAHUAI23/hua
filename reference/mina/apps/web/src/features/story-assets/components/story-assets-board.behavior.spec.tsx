/** Exercises the accessible rendered contract of the shared story-asset board. */
import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AssetScope, StoryAsset } from '@mina/contracts/modules/story-assets'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { storyAssetKeys } from '../api/story-assets-keys'
import { StoryAssetsBoard } from './story-assets-board'

if (!globalThis.navigator?.languages) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'en', languages: ['en'] },
  })
}
const scope = { id: 'project_1', type: 'project' } satisfies AssetScope
const timestamp = '2026-09-01T00:00:00.000Z'
const asset = {
  accountId: 'account_1',
  aliases: ['Alice'],
  assetType: 'character',
  attributes: {},
  createdAt: timestamp,
  description: 'A detective in a charcoal coat.',
  id: 'asset_1',
  images: [{
    createdAt: timestamp,
    id: 'image_1',
    isPrimary: true,
    mediaObjectId: 'media_1',
    refKey: 'img_alice',
    sortOrder: 0,
    storyAssetId: 'asset_1',
    updatedAt: timestamp,
    variantId: 'variant_default',
  }],
  name: 'Alice',
  refKey: 'char_alice',
  scope,
  updatedAt: timestamp,
  variants: [{
    accountId: 'account_1',
    createdAt: timestamp,
    id: 'variant_default',
    isDefault: true,
    refKey: 'var_alice-default',
    sortOrder: 0,
    stateKey: 'default',
    storyAssetId: 'asset_1',
    title: 'Default',
    updatedAt: timestamp,
  }, {
    accountId: 'account_1',
    createdAt: timestamp,
    id: 'variant_rain',
    isDefault: false,
    refKey: 'var_alice-rain',
    sortOrder: 1,
    stateKey: 'rain',
    storyAssetId: 'asset_1',
    title: 'Rain',
    updatedAt: timestamp,
  }],
  voices: [],
} as StoryAsset

test('shared story asset board exposes compact management and direct-upload actions', () => {
  const originalWindow = globalThis.window
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { origin: 'http://mina.test' } },
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(storyAssetKeys.scope(scope), [asset])

  try {
    const html = renderToStaticMarkup(
      <I18nProvider>
        <QueryClientProvider client={queryClient}>
          <StoryAssetsBoard scope={scope} surface="page" />
        </QueryClientProvider>
      </I18nProvider>,
    )

    expect(html).toContain('Alice')
    expect(html).toContain('Manage')
    expect(html).toContain('aria-label="Add image · Alice"')
    expect(html).toContain('Hover to enlarge')
    expect(html).toContain('1 state(s) have no reference image')
    expect(html).not.toContain('role="dialog"')
  } finally {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  }
})
