import type { UserRole } from '@mina/contracts/modules/accounts'

/**
 * What a signed-in person may do in the administration area. Operators run growth, the creative
 * market and content; administrators also run accounts, AI services and platform security.
 */
export interface AdminAccess {
  /** Growth, creative market and content pages. */
  operate: boolean
  /** Accounts, AI and models, platform and security pages, and everything operators can do. */
  administer: boolean
}

export const adminAccessOf = (role: UserRole | undefined): AdminAccess => ({
  operate: role === 'admin' || role === 'operator',
  administer: role === 'admin',
})

/** Where the administration area opens: the first page this person may use. */
export const adminHomePath = (access: AdminAccess): string => access.administer ? '/admin/users' : '/admin/orders'
