import type { MembershipImportBatch, MembershipImportBatchList, MembershipImportExecute, MembershipImportIssue } from '@mina/contracts/modules/growth'

export interface MembershipImportAccount {
  phone: string
  accountId: string
  displayName: string | null
  tierId: string | null
  tierName: string | null
  expiresAt: Date | null
  available: boolean
}

export interface MembershipImportRepository {
  tier(id: string): Promise<{ id: string; name: string } | undefined>
  match(phones: string[]): Promise<MembershipImportAccount[]>
  create(actorId: string, input: MembershipImportExecute, hash: string): Promise<string>
  get(id: string): Promise<MembershipImportBatch | undefined>
  list(cursor?: string): Promise<MembershipImportBatchList>
  /** One bounded transaction. Retries serialize on the batch and account rows. */
  run(id: string): Promise<string[]>
}

export function accountIssue(matches: MembershipImportAccount[]): MembershipImportIssue | undefined {
  if (!matches.length) return 'user_not_found'
  if (matches.length !== 1 || !matches[0]!.available) return 'account_unavailable'
  if (matches[0]!.tierId && !matches[0]!.expiresAt) return 'permanent_membership'
  return undefined
}
