/** Adapt the offline regression data to the production compiler inputs. */
import { ShotIdSchema } from '@hua/contracts'
import type { AssetId, VariantId } from '@hua/story-assets/types'
import { parseShotEnvelope, type ReferenceSnapshot, type ShotReferenceInput } from '../../src/index.ts'
import type { CompilerFixtureCase, FixtureShotInput } from './types.ts'

type MediaId = ReferenceSnapshot['voices'][number]['mediaId']

/**
 * @param fixture Scoped assets and uploads.
 * @param input Episode bindings for this shot.
 * @returns Host manifest using the fixture's synthetic IDs.
 */
export function snapshot(fixture: CompilerFixtureCase, input: FixtureShotInput): ReferenceSnapshot {
  const voices = fixture.assets.flatMap(asset => asset.voiceRefKey && asset.voiceMediaId
    ? [{ refKey: asset.voiceRefKey, mediaId: asset.voiceMediaId as MediaId, authorized: true }] : [])
  return {
    assets: fixture.assets.map(asset => ({
      id: asset.id as AssetId, refKey: asset.refKey, defaultVariantId: asset.defaultVariantId as VariantId,
      variants: asset.variants.map(variant => ({ ...variant, id: variant.id as VariantId })),
      images: asset.images.map(image => ({
        ...image, variantId: image.variantId as VariantId, mediaId: image.mediaId as MediaId,
      })),
    })),
    uploads: fixture.uploads.map(upload => ({ ...upload, mediaId: upload.mediaId as MediaId })),
    voices,
    episodeVariantBindings: (input.episodeVariantBindings ?? []).map(binding => ({
      assetId: binding.assetId as AssetId, variantId: binding.variantId as VariantId,
      ...(binding.shotId && { shotId: ShotIdSchema.parse(binding.shotId) }),
    })),
  }
}

/**
 * @param fixture Ordered storyboard drafts.
 * @param ordinal Zero-based position in the fixture.
 * @returns Parsed shot and its preceding IDs.
 */
export function fixtureShot(fixture: CompilerFixtureCase, ordinal: number): ShotReferenceInput {
  const { input } = fixture.shots[ordinal]!
  const parsed = parseShotEnvelope(input.rawEnvelope)
  if (!parsed.ok) throw new Error(parsed.code)
  return {
    ...parsed.value,
    shotId: ShotIdSchema.parse(input.shotId),
    sourceShotBody: input.sourceShotBody,
    precedingShotIds: new Set(fixture.shots.slice(0, ordinal).map(item => ShotIdSchema.parse(item.input.shotId))),
    ...(input.continuesFromShotId && { continuesFromShotId: ShotIdSchema.parse(input.continuesFromShotId) }),
  }
}
