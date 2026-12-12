import {
  InviteCodeSchema,
  type AccountInvitationListQuery,
  type AccountInvitationListResponse,
  type AccountInviteOverview,
  type InvitationChannel,
  type InvitePolicyConfig,
  type PublicInvite,
} from '@mina/contracts/modules/growth'

import type { RequestClientContext } from '../../lib/http/request-client'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { DrizzleInvitesRepository } from './invites.repository'

interface InviteRegistration {
  accountId: string
  userId: string
  inviteCode?: string | undefined
  /** How the code reached the form. Attribution only; a missing value reads as a link. */
  inviteChannel?: InvitationChannel | undefined
  /** True when the account was created with a verified phone number. */
  phoneVerified: boolean
  ipAddress?: string | undefined
}

/** Settlements per sweep batch; a sweep runs only when an administrator turns growth on. */
const STRANDED_BATCH = 200

/**
 * Invitation relationships and their rewards, kept apart: every valid code records who
 * brought whom, with its risk facts, whatever the reward policy says. The policy then
 * decides the reward alone. Nothing here sits on a generation path: the work happens at
 * registration and phone verification, both rare and rate limited, and a failure never
 * fails the registration it rides on.
 */
export class InvitesService {
  constructor(
    private readonly repository: DrizzleInvitesRepository,
    private readonly policy: () => InvitePolicyConfig,
    private readonly onAllowanceGrown: (accountId: string) => void = () => undefined,
    private readonly logger: Pick<AppLogger, 'warn' | 'error'> = appLogger,
    /** The growth switch: while off, codes are ignored and no invitation is recorded or paid. */
    private readonly enabled: () => boolean = () => true,
    /** Throttles anonymous code lookups, which name the inviter: a typed code is a guess. */
    private readonly throttleLookup: (client: RequestClientContext) => Promise<void> = async () => undefined,
  ) {}

  async overview(accountId: string): Promise<AccountInviteOverview> {
    const [code, summary] = await Promise.all([this.repository.codeFor(accountId), this.repository.overview(accountId)])
    const { enabled, inviterReward, inviteeReward, rewardTrigger, rewardValidDays } = this.policy()
    return { code, policy: { enabled, inviterReward, inviteeReward, rewardTrigger, rewardValidDays }, ...summary }
  }

  list(accountId: string, query: AccountInvitationListQuery): Promise<AccountInvitationListResponse> {
    return this.repository.list(accountId, query)
  }

  async rotate(accountId: string): Promise<AccountInviteOverview> {
    await this.repository.rotate(accountId)
    return this.overview(accountId)
  }

  /** A code is valid while growth is on, whether or not invitations currently pay. */
  async publicInvite(rawCode: string, client: RequestClientContext = {}): Promise<PublicInvite> {
    const code = InviteCodeSchema.safeParse(rawCode)
    if (!this.enabled() || !code.success) return { valid: false }
    await this.throttleLookup(client)
    const inviter = await this.repository.findInviter(code.data)
    if (!inviter) return { valid: false }
    const policy = this.policy()
    return {
      valid: true,
      ...(inviter.name ? { inviterName: inviter.name } : {}),
      ...(policy.enabled ? { inviteeReward: policy.inviteeReward, rewardTrigger: policy.rewardTrigger } : {}),
    }
  }

  /**
   * Pays the invitations whose trigger fired while growth was off, when the hook that
   * would have settled them did not run. Called when an administrator turns growth on.
   */
  async settleStranded(): Promise<void> {
    if (!this.enabled()) return
    try {
      for (;;) {
        const ids = await this.repository.strandedPending(STRANDED_BATCH)
        for (const id of ids) await this.#settle(id)
        if (ids.length < STRANDED_BATCH) return
      }
    } catch (error) {
      this.logger.error({ error }, 'Settling invitations stranded while growth was off failed.')
    }
  }

  async onRegistered(input: InviteRegistration): Promise<void> {
    if (!this.enabled() || !input.inviteCode) return
    try {
      await this.#record(input)
    } catch (error) {
      this.logger.error({ error, userId: input.userId }, 'Recording an invitation failed.')
    }
  }

  /** A verified phone is what a `phone_verified` invitation was waiting for. */
  async onPhoneVerified(userId: string): Promise<void> {
    if (!this.enabled()) return
    try {
      const invitation = await this.repository.pendingForInvitee(userId)
      if (invitation) await this.#settle(invitation.id)
    } catch (error) {
      this.logger.error({ error, userId }, 'Settling an invitation after phone verification failed.')
    }
  }

  async #record(input: InviteRegistration): Promise<void> {
    const code = InviteCodeSchema.safeParse(input.inviteCode ?? '')
    if (!code.success) return
    const inviter = await this.repository.findInviter(code.data)
    if (!inviter || inviter.accountId === input.accountId) return
    const policy = this.policy()
    // Facts first, decisions second: the address check runs even when nothing is paid,
    // because a promoter paid per head off-platform is exactly who registers their own alts.
    const sameIp = input.ipAddress ? await this.repository.sharesAddress(inviter.ownerUserId, input.ipAddress) : false
    const rewardStatus = !policy.enabled ? 'none' as const : policy.rejectSameIp && sameIp ? 'rejected' as const : 'pending' as const
    const invitation = await this.repository.createInvitation({
      inviterAccountId: inviter.accountId,
      inviteeUserId: input.userId,
      inviteeAccountId: input.accountId,
      channel: input.inviteChannel ?? 'link',
      inviteCode: code.data,
      sameIp,
      rewardStatus,
      ...(rewardStatus === 'rejected' ? { rejectReason: 'same_ip' as const } : {}),
      policy,
    })
    if (invitation?.rewardStatus === 'pending' && (policy.rewardTrigger === 'registration' || input.phoneVerified)) {
      await this.#settle(invitation.id)
    }
  }

  async #settle(invitationId: string): Promise<void> {
    const settled = await this.repository.settle(invitationId)
    if (!settled) return
    this.onAllowanceGrown(settled.inviterAccountId)
    this.onAllowanceGrown(settled.inviteeAccountId)
  }
}
