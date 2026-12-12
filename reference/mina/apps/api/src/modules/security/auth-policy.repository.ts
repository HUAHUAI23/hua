import type { AuthPolicy } from '@mina/contracts/modules/admin'

export interface AuthPolicyRecord { policy: AuthPolicy; revision: number; updatedAt: string }
export interface AuthControlUser {
  id: string; phone: string | null; username: string | null; email: string | null
  passwordLockedUntil: string | null; failedLoginCount: number; ips: string[]
}
export interface AuthControlAudit { actorId: string; reason: string; action: string; userId?: string; ip?: string }
export interface AuthPolicyRepository {
  readPolicy(): Promise<AuthPolicyRecord | undefined>
  savePolicy(policy: AuthPolicy, revision: number, audit: AuthControlAudit): Promise<boolean>
  readLimits(keys: string[], now: Date): Promise<{ key: string; count: number; expiresAt: string }[]>
  findUser(id: string): Promise<AuthControlUser | undefined>
  readIp(ip: string, since: Date, now: Date): Promise<{ blockedUntil: string | null; attempts: number }>
  reset(keys: string[], audit: AuthControlAudit, passwordUserId?: string, registrationIp?: string): Promise<void>
  recentChanges(): Promise<{ id: string; at: string; actorId: string | null; reason: string; action: string }[]>
}
