import type {
  AccountSecurityState,
  AuthEventInput,
  RegistrationIpBlock,
  RegistrationIpBlockInput,
  SecurityRepository,
} from '../../../modules/security/security.repository'
import { clone } from '../shared/clone'

export class FakeSecurityRepository implements SecurityRepository {
  readonly authEvents: AuthEventInput[] = []
  readonly #blocks = new Map<string, RegistrationIpBlock>()
  readonly #states = new Map<string, AccountSecurityState>()

  async countRegistrationAttemptsByIp(ipAddress: string, sinceIso: string): Promise<number> {
    const since = Date.parse(sinceIso)
    return this.authEvents.filter(
      (event) =>
        event.kind === 'register_attempt' &&
        event.ipAddress === ipAddress &&
        Date.parse(event.timestamp) >= since,
    ).length
  }

  async createAuthEvent(input: AuthEventInput): Promise<void> {
    this.authEvents.push(clone(input))
  }

  async findActiveRegistrationIpBlock(ipAddress: string, nowIso: string): Promise<RegistrationIpBlock | undefined> {
    const block = this.#blocks.get(ipAddress)
    return block && Date.parse(block.blockedUntil) > Date.parse(nowIso) ? clone(block) : undefined
  }

  async getAccountSecurityState(accountId: string): Promise<AccountSecurityState | undefined> {
    return this.#states.get(accountId) ?? {
      accountId,
      accountRiskStatus: 'normal',
      accountStatus: 'active',
      ownerUserId: 'user',
      userRiskStatus: 'normal',
      userStatus: 'active',
    }
  }

  setAccountSecurityState(state: AccountSecurityState): void {
    this.#states.set(state.accountId, clone(state))
  }

  async upsertRegistrationIpBlock(input: RegistrationIpBlockInput): Promise<void> {
    this.#blocks.set(input.ipAddress, {
      blockedUntil: input.blockedUntil,
      ipAddress: input.ipAddress,
      reason: input.reason,
    })
  }
}
