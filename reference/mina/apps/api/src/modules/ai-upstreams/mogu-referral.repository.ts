import type { MoguReferralSettings, SaveMoguReferralSettings } from '@mina/contracts/schemas/mogu-referral'

export interface MoguReferralRepository {
  settings(): Promise<MoguReferralSettings | undefined>
  saveSettings(input: SaveMoguReferralSettings, actorId: string): Promise<boolean>
  /** undefined: user missing; empty string: no code assigned. */
  userCode(userId: string): Promise<string | undefined>
  saveUserCode(userId: string, inviteCode: string, actorId: string): Promise<boolean>
  directInviterCode(inviteeUserId: string): Promise<string | undefined>
}
