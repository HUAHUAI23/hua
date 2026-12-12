/**
 * What the market needs from the rest of the platform. The two workbenches never import the
 * market, and the market never imports them: the composition root adapts each side.
 */
import type {
  MarketContent,
  MarketCoverage,
  MarketKind,
  MarketLocale,
  MarketSourcePackage,
} from '@mina/contracts/modules/market'

import type { MinaDbTransaction } from '../../db/client'

export interface MarketPackSnapshot {
  name: string
  description: string
  locale: MarketLocale
  content: MarketContent
  coverage: MarketCoverage
  moduleCount: number
  structureTag: string
  /** The listing this package was copied from, recorded for reviewers. */
  originListingId?: string
}

export interface CreateShellInput {
  accountId: string
  listingId: string
  /** Null on a trial shell. */
  purchaseId: string | null
  trial: boolean
  name: string
  locale: MarketLocale
}

/** One workbench's packages, seen by the market. */
export interface MarketPackSource {
  readonly kind: MarketKind
  /** The seller's own packages with prompts; never shells, never the platform's. */
  listSources(accountId: string): Promise<MarketSourcePackage[]>
  /** The package's prompts as they are now, or undefined when it cannot be listed. */
  snapshot(accountId: string, packageId: string): Promise<MarketPackSnapshot | undefined>
  /** The buyer's package standing for a licence, created in the purchase's transaction. Returns its id. */
  createShell(tx: MinaDbTransaction, input: CreateShellInput): Promise<string>
  /** The live (not removed) shells of these purchases, by purchase id. */
  liveShells(accountId: string, purchaseIds: readonly string[]): Promise<Map<string, string>>
  /** The account's trial shell of a listing, if one exists. */
  trialShell(accountId: string, listingId: string): Promise<string | undefined>
  /** Revoked licences: shells stop being active or default, so runs fall back to the platform. */
  retireShells(tx: MinaDbTransaction, purchaseIds: readonly string[]): Promise<void>
  /** A public package copied into a personal one, with its origin recorded. Returns the new package id. */
  fork(accountId: string, input: { name: string; content: MarketContent; listingId: string; versionId: string }): Promise<string>
  /** The structure tag a package written today would carry; content with another tag may not fit. */
  currentStructureTag(locale: MarketLocale): string
}

export interface MarketTrialSessions {
  /** Creates the trial script (screenwriting) or conversation (studio) using the trial shell. */
  createScriptTrial(input: { accountId: string; userId: string; listingId: string; shellId: string; title: string; locale: MarketLocale }): Promise<string>
  createStudioTrial(input: { accountId: string; userId: string; listingId: string; title: string }): Promise<string>
  /** Permanently removes up to `limit` trial scripts and up to `limit` trial conversations created before the cutoff; returns how many went. */
  removeExpired(cutoff: Date, limit: number): Promise<number>
}

export interface MarketMembershipReader {
  /** Whether the account has an active membership now. */
  isMember(accountId: string): Promise<boolean>
  /** Whether using a package needs a membership at all (the membership gate is on). */
  membershipRequired(): boolean
}

export interface MarketCoverMedia {
  /** Rejects anything but the seller's own ready image of purpose `market_cover`. */
  assertCover(accountId: string, mediaObjectId: string): Promise<void>
  readUrl(ownerAccountId: string, mediaObjectId: string): Promise<string>
  /** Deletes a cover image for good, file and record. */
  discard(ownerAccountId: string, mediaObjectId: string): Promise<void>
}

export interface MarketRiskReader {
  /** Risk facts between a buyer and a seller: shared sign-up IP, an invitation between them. */
  flags(buyerAccountId: string, sellerAccountId: string): Promise<Array<'same_ip' | 'invite_relation'>>
}
