/** Verifies stable story-asset list and editor presentation fallbacks. */
import { describe, expect, test } from 'bun:test'
import type { StoryAssetImage, StoryAssetVariant } from '@mina/contracts/modules/story-assets'

import {
  defaultStoryAssetImage,
  defaultStoryAssetVariant,
  missingStoryAssetVariantCount,
  primaryStoryAssetImage,
  storyAssetImagesForVariant,
} from './story-asset-presentation'

const timestamp = '2026-09-01T00:00:00.000Z'
const variant = (
  id: string,
  sortOrder: number,
  isDefault = false,
): StoryAssetVariant => ({
  accountId: 'account_1',
  createdAt: timestamp,
  id,
  isDefault,
  refKey: `var_asset-${id}`,
  sortOrder,
  stateKey: id,
  storyAssetId: 'asset_1',
  title: id,
  updatedAt: timestamp,
})
const image = (
  id: string,
  variantId: string,
  sortOrder: number,
  isPrimary = false,
): StoryAssetImage => ({
  createdAt: timestamp,
  id,
  isPrimary,
  mediaObjectId: `media_${id}`,
  refKey: `img_${id}`,
  sortOrder,
  storyAssetId: 'asset_1',
  updatedAt: timestamp,
  variantId,
})

describe('story asset presentation', () => {
  test('prefers the explicit default variant and otherwise the lowest sort order', () => {
    expect(defaultStoryAssetVariant({ variants: [variant('late', 9), variant('default', 5, true)] })?.id).toBe('default')
    expect(defaultStoryAssetVariant({ variants: [variant('late', 9), variant('early', 1)] })?.id).toBe('early')
  })

  test('keeps images scoped and ordered, then selects the primary image', () => {
    const images = [
      image('late', 'base', 9),
      image('other', 'damaged', 0, true),
      image('primary', 'base', 5, true),
    ]
    expect(storyAssetImagesForVariant({ images }, 'base').map((item) => item.id)).toEqual(['primary', 'late'])
    expect(primaryStoryAssetImage({ images }, 'base')?.id).toBe('primary')
  })

  test('uses the first ordered image when no primary exists and counts missing states', () => {
    const asset = {
      images: [image('fallback', 'base', 2)],
      variants: [variant('base', 0, true), variant('damaged', 1)],
    }
    expect(defaultStoryAssetImage(asset)?.id).toBe('fallback')
    expect(missingStoryAssetVariantCount(asset)).toBe(1)
  })
})
