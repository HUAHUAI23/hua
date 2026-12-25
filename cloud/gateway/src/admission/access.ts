import type { ReserveServices } from '../../../api/src/billing/reserve.ts'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { readOnlineAccess } from '../../../api/src/growth/periods.ts'
import type { GatewayModel } from '../config.ts'
import type { Authorization, GatewayKind } from '../contracts/cloud-api.ts'
import { GatewayHttpError } from './errors.ts'

/**
 * Admits accounts to the configured chat models by their live membership tier.
 * Media models are refused until the gateway can submit media tasks.
 */
export class ModelAccess {
  constructor(
    private readonly db: CloudDatabase,
    private readonly models: ReadonlyMap<string, GatewayModel>,
  ) {}

  /**
   * Decide before the call is queued.
   * @param accountId - Authenticated account.
   * @param kind - Requested capability.
   * @param model - Logical model.
   * @returns Limits of the account. Rejects with 403 when the tier does not include the model.
   */
  readonly authorize = async (accountId: string, kind: GatewayKind, model: string): Promise<Authorization> => {
    const tiers = kind === 'llm' ? this.models.get(model)?.tiers : undefined
    const { tier, concurrency, version } = await readOnlineAccess(this.db, accountId)
    const priority = tiers?.get(tier)
    if (priority === undefined) {
      throw new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'The account is not entitled to this model')
    }
    return { models: [model], tier, concurrency, priority, entitlementVersion: version }
  }

  /** Check again in the transaction that freezes credits, because membership can change while the call waits. */
  readonly entitlement: ReserveServices['entitlement'] = async (tx, accountId, { model, taskKind }) => {
    const { tier, version } = await readOnlineAccess(tx, accountId)
    return taskKind === 'llm' && this.models.get(model)?.tiers.has(tier) ? { tier, version } : null
  }
}
