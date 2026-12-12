import { describe, expect, test } from 'bun:test'

import { workspacePromotionImagesWithThemes } from './upgrade-workspace-promotion-images'

describe('workspace promotion image upgrade', () => {
  test('moves the legacy image to the light theme and leaves dark empty', () => {
    const image = { output: { mediaObjectId: 'output', ownerAccountId: 'account' }, source: { mediaObjectId: 'source', ownerAccountId: 'account' }, crop: { x: 0, y: 0, width: 800, height: 1_000 } }
    const result = workspacePromotionImagesWithThemes({ modal: { enabled: true, image } })
    expect(result.changed).toBe(true)
    expect(result.config).toEqual({ modal: { enabled: true, images: { light: image, dark: null } } })
  })

  test('does not rewrite an already migrated setting', () => {
    const value = { modal: { enabled: true, images: { light: null, dark: null } } }
    expect(workspacePromotionImagesWithThemes(value)).toEqual({ config: value, changed: false })
  })
})
