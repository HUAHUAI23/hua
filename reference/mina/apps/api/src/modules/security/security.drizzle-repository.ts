import { and, count, eq, gte, gt } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { accounts, authEvents, registrationIpBlocks, users } from '../../db/schema'
import type {
  AccountSecurityState,
  AuthEventInput,
  RegistrationIpBlock,
  RegistrationIpBlockInput,
  SecurityRepository,
} from './security.repository'

const toIso = (value: Date): string => value.toISOString()

export class DrizzleSecurityRepository implements SecurityRepository {
  constructor(private readonly db: MinaDbClient) {}

  async countRegistrationAttemptsByIp(ipAddress: string, sinceIso: string): Promise<number> {
    const [block] = await this.db.select({ resetAt: registrationIpBlocks.resetAt }).from(registrationIpBlocks).where(eq(registrationIpBlocks.ipAddress, ipAddress))
    const since = block?.resetAt && block.resetAt > new Date(sinceIso) ? block.resetAt : new Date(sinceIso)
    const [row] = await this.db
      .select({ count: count() })
      .from(authEvents)
      .where(
        and(
          eq(authEvents.ipAddress, ipAddress),
          eq(authEvents.kind, 'register_attempt'),
          gte(authEvents.createdAt, since),
        ),
      )
    return row?.count ?? 0
  }

  async createAuthEvent(input: AuthEventInput): Promise<void> {
    await this.db.insert(authEvents).values({
      accountId: input.accountId ?? null,
      city: input.city ?? null,
      country: input.country ?? null,
      createdAt: new Date(input.timestamp),
      id: input.id,
      identifier: input.identifier ?? null,
      ipAddress: input.ipAddress ?? null,
      kind: input.kind,
      metadata: input.metadata ?? null,
      region: input.region ?? null,
      userAgent: input.userAgent ?? null,
      userId: input.userId ?? null,
    })
  }

  async findActiveRegistrationIpBlock(ipAddress: string, nowIso: string): Promise<RegistrationIpBlock | undefined> {
    const [row] = await this.db
      .select()
      .from(registrationIpBlocks)
      .where(
        and(
          eq(registrationIpBlocks.ipAddress, ipAddress),
          gt(registrationIpBlocks.blockedUntil, new Date(nowIso)),
        ),
      )
      .limit(1)
    return row
      ? {
        blockedUntil: toIso(row.blockedUntil),
        ipAddress: row.ipAddress,
        reason: row.reason,
      }
      : undefined
  }

  async getAccountSecurityState(accountId: string): Promise<AccountSecurityState | undefined> {
    const [row] = await this.db
      .select({
        accountId: accounts.id,
        accountRiskStatus: accounts.riskStatus,
        accountStatus: accounts.status,
        ownerUserId: accounts.ownerUserId,
        userRiskStatus: users.riskStatus,
        userStatus: users.status,
      })
      .from(accounts)
      .innerJoin(users, eq(users.id, accounts.ownerUserId))
      .where(eq(accounts.id, accountId))
      .limit(1)
    return row
  }

  async upsertRegistrationIpBlock(input: RegistrationIpBlockInput): Promise<void> {
    await this.db
      .insert(registrationIpBlocks)
      .values({
        blockedUntil: new Date(input.blockedUntil),
        createdAt: new Date(input.timestamp),
        ipAddress: input.ipAddress,
        reason: input.reason,
        updatedAt: new Date(input.timestamp),
      })
      .onConflictDoUpdate({
        target: registrationIpBlocks.ipAddress,
        set: {
          blockedUntil: new Date(input.blockedUntil),
          reason: input.reason,
          updatedAt: new Date(input.timestamp),
        },
      })
  }
}
