import type { RiskStatus, UserStatus } from '@mina/contracts/modules/accounts'

import type { RequestClientContext } from '../../lib/http/request-client'

export type AuthEventKind =
  | 'register_attempt'
  | 'register_success'
  | 'register_blocked'
  | 'login_success'
  | 'login_failure'
  | 'login_locked'
  | 'ip_blocked'
  | 'admin_moderation'

export interface AccountSecurityState {
  accountId: string
  accountStatus: UserStatus
  accountRiskStatus: RiskStatus
  ownerUserId: string
  userRiskStatus: RiskStatus
  userStatus: UserStatus
}

export interface AuthEventInput extends RequestClientContext {
  accountId?: string
  id: string
  identifier?: string
  kind: AuthEventKind
  metadata?: Record<string, unknown>
  timestamp: string
  userId?: string
}

export interface RegistrationIpBlock {
  blockedUntil: string
  ipAddress: string
  reason: string
}

export interface RegistrationIpBlockInput {
  blockedUntil: string
  ipAddress: string
  reason: string
  timestamp: string
}

export interface SecurityRepository {
  countRegistrationAttemptsByIp(ipAddress: string, sinceIso: string): Promise<number>
  createAuthEvent(input: AuthEventInput): Promise<void>
  findActiveRegistrationIpBlock(ipAddress: string, nowIso: string): Promise<RegistrationIpBlock | undefined>
  getAccountSecurityState(accountId: string): Promise<AccountSecurityState | undefined>
  upsertRegistrationIpBlock(input: RegistrationIpBlockInput): Promise<void>
}
