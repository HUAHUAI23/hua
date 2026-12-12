import type {
  AdminImpersonationGrant,
  AdminImpersonationLink,
  CreateAdminImpersonationLinkInput,
} from '@mina/contracts/modules/admin'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { createSessionToken, hashSessionToken } from '../accounts/session-token'
import type { SecurityService } from '../security/security.service'
import type { AdminImpersonationRepository } from './admin-impersonation.repository'
import type { AdminUsersRepository } from './admin-users.repository'

const MS_PER_MINUTE = 60_000

const userNotFound = (): HttpError =>
  new HttpError(404, 'ADMIN_USER_NOT_FOUND', {
    fallbackMessage: 'User not found.',
    messageKey: 'api_error_admin_user_not_found',
  })

const blockedTargetForbidden = (): HttpError =>
  new HttpError(409, 'ADMIN_IMPERSONATION_TARGET_BLOCKED', {
    fallbackMessage: 'A blocked account cannot be entered. Lift the ban first.',
    messageKey: 'api_error_admin_impersonation_target_blocked',
  })

const grantNotFound = (): HttpError =>
  new HttpError(404, 'ADMIN_IMPERSONATION_LINK_NOT_FOUND', {
    fallbackMessage: 'This sign-in link no longer exists.',
    messageKey: 'api_error_admin_impersonation_link_not_found',
  })

/**
 * Support sign-in links: an administrator issues a one-time URL that signs the
 * holder in as a given user, so a support question can be answered from the
 * screen the user is actually looking at.
 *
 * The link is a credential, and this service treats it as one — a single use,
 * a short redemption window, only the hash stored, a mandatory reason, and an
 * audit event on the target account both when the link is issued and when it is
 * opened. What the resulting session may *do* is narrowed in `AccountsService`,
 * which refuses credential changes while it is in force.
 */
export class AdminImpersonationService {
  constructor(
    private readonly repository: AdminImpersonationRepository,
    private readonly users: AdminUsersRepository,
    private readonly securityService?: SecurityService,
  ) {}

  async createLink(
    actor: AuthActor,
    userId: string,
    input: CreateAdminImpersonationLinkInput,
    at = new Date(),
  ): Promise<AdminImpersonationLink> {
    assertAdmin(actor)
    const user = await this.users.findUserSummary(userId)
    if (!user) {
      throw userNotFound()
    }
    if (user.status === 'blocked') {
      throw blockedTargetForbidden()
    }

    const token = createSessionToken()
    const grant = await this.repository.createGrant({
      createdByUserId: actor.userId,
      expiresAt: new Date(at.getTime() + input.expiresInMinutes * MS_PER_MINUTE).toISOString(),
      id: `imp_${crypto.randomUUID()}`,
      now: at.toISOString(),
      reason: input.reason,
      targetUserId: userId,
      tokenHash: hashSessionToken(token),
    })

    await this.securityService?.recordAuthEvent({
      kind: 'admin_moderation',
      metadata: {
        actorUserId: actor.userId,
        adminAction: 'impersonation_link_created',
        expiresAt: grant.expiresAt,
        grantId: grant.id,
        reason: input.reason,
      },
      userId,
    })

    // The only time the token leaves the server. Nothing stores it afterwards.
    return { ...grant, token }
  }

  async listActiveLinks(
    actor: AuthActor,
    userId: string,
    at = new Date(),
  ): Promise<AdminImpersonationGrant[]> {
    assertAdmin(actor)
    return this.repository.listActiveGrants(userId, at.toISOString())
  }

  async revokeLink(
    actor: AuthActor,
    userId: string,
    grantId: string,
    at = new Date(),
  ): Promise<void> {
    assertAdmin(actor)
    const revoked = await this.repository.revokeGrant({
      grantId,
      nowIso: at.toISOString(),
      targetUserId: userId,
    })
    if (!revoked) {
      throw grantNotFound()
    }
    await this.securityService?.recordAuthEvent({
      kind: 'admin_moderation',
      metadata: { actorUserId: actor.userId, adminAction: 'impersonation_link_revoked', grantId },
      userId,
    })
  }
}
