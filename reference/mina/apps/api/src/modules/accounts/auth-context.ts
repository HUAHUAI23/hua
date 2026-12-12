import type { UserRole } from '@mina/contracts/modules/accounts'

export interface AuthActor {
  accountId: string
  /**
   * The administrator whose support sign-in link opened this session, if any.
   * Present means "someone is acting as this user", which is what the
   * credential-changing endpoints check before refusing.
   */
  impersonatedByUserId?: string
  role: UserRole
  /** Read from the user row on every request, so granting or revoking takes effect at once. */
  aiProcessVisible?: boolean
  userId: string
}

/**
 * Whether this actor may read how AI work was produced: prompts, models, module routing and call
 * traces. Administrators always may; anyone else only once an administrator granted it. What a
 * turn cost is not part of this and is shown to everyone.
 */
export const canViewAiProcess = (actor: Pick<AuthActor, 'role' | 'aiProcessVisible'>): boolean =>
  actor.role === 'admin' || actor.aiProcessVisible === true

/** A support session may operate the account; it may never take it over. */
export const isImpersonated = (actor: AuthActor): boolean =>
  Boolean(actor.impersonatedByUserId)
