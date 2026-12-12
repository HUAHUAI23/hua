/**
 * Cover images leave storage as soon as nothing shows them: replaced in a draft, dropped with a
 * discarded draft, or left behind when a newer version goes live. The images are the seller's own
 * files, so each one deleted frees the seller's space at once.
 */
import { appLogger } from '../../lib/logger/logger'
import type { MarketRepository } from './market.repository'
import type { MarketCoverMedia } from './ports'

type CoverPair = { cardMediaId: string; heroMediaId: string }
type VersionCovers = { coverCardMediaId: string; coverHeroMediaId: string }

export const coverIds = (cover: CoverPair | undefined): string[] => cover ? [cover.cardMediaId, cover.heroMediaId] : []
export const versionCoverIds = (version: VersionCovers | undefined): string[] => version ? [version.coverCardMediaId, version.coverHeroMediaId] : []

/**
 * Deletes those of `candidates` nothing shows any more. Runs after the change that let them go has
 * committed and never fails it: an image that could not be deleted is only logged.
 */
export async function releaseCovers(repository: MarketRepository, media: MarketCoverMedia, ownerAccountId: string, candidates: readonly string[]): Promise<void> {
  if (!candidates.length) return
  try {
    for (const id of await repository.unusedCovers([...new Set(candidates)])) {
      await media.discard(ownerAccountId, id).catch(error => appLogger.warn({ err: error, mediaObjectId: id }, 'A market cover nothing shows could not be deleted.'))
    }
  } catch (error) {
    appLogger.warn({ err: error, ownerAccountId }, 'Unused market covers could not be released.')
  }
}
