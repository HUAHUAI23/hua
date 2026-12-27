import { VOLCENGINE_ARK_FORMAT } from '@hua/provider-callers'
import { sql } from 'drizzle-orm'
import type { ReserveServices } from '../../../api/src/billing/reserve.ts'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import { readOnlineAccess } from '../../../api/src/growth/periods.ts'
import type { loadGatewayConfig } from '../config.ts'
import type { Authorization, GatewayKind } from '../contracts/cloud-api.ts'
import { GatewayHttpError } from './errors.ts'

type CatalogConfig = Pick<ReturnType<typeof loadGatewayConfig>, 'models' | 'media' | 'bucket' | 'workerToken' | 'origins'>

/** Apply the same channel and deployment requirements to catalog publication and admission. */
export class ModelAccess {
  constructor(
    private readonly db: CloudDatabase,
    private readonly config: CatalogConfig,
  ) {}

  private unavailable() {
    if (!this.config.bucket) return 'Media storage is not configured'
    if (!this.config.workerToken) return 'Media worker is not configured'
    if (!this.config.origins.size) return 'Media output origins are not configured'
    return undefined
  }

  private async channels(db: Pick<CloudDatabase, 'execute'>) {
    const rows = await db.execute<{ model_key: string }>(sql`
      SELECT DISTINCT m.model_key FROM gateway.ai_model_capabilities m
      JOIN gateway.platform_ai_channels c ON c.channel_id = m.channel_id
      WHERE c.enabled AND c.format = ${VOLCENGINE_ARK_FORMAT}`)
    return new Set(rows.map(row => row.model_key))
  }

  /** @returns Model IDs to include in the next signed catalog. */
  async listModels() {
    const models = [...this.config.models.keys()]
    if (this.unavailable() || !this.config.media.size) return models
    const channels = await this.channels(this.db)
    for (const [model, { tiers }] of this.config.media) {
      if (tiers.size && channels.has(model)) models.push(model)
    }
    return models
  }

  private async tiers(db: Pick<CloudDatabase, 'execute'>, kind: string, model: string) {
    if (kind === 'llm') return this.config.models.get(model)?.tiers
    const entry = this.config.media.get(model)
    if (entry?.kind !== kind) return undefined
    const reason = this.unavailable()
    if (reason || !(await this.channels(db)).has(model)) {
      throw new GatewayHttpError('HUA_GW_NO_CHANNEL', reason ?? 'No enabled channel serves this media model')
    }
    return entry.tiers
  }

  /**
   * Decide before the call is queued.
   * @param accountId - Authenticated account.
   * @param kind - Requested capability.
   * @param model - Logical model.
   * @returns Limits of the account. Rejects with 403 when the tier does not include the model.
   */
  readonly authorize = async (accountId: string, kind: GatewayKind, model: string): Promise<Authorization> => {
    const tiers = await this.tiers(this.db, kind, model)
    const { tier, concurrency, version } = await readOnlineAccess(this.db, accountId)
    const priority = tiers?.get(tier)
    if (!tiers && kind !== 'llm') {
      throw new GatewayHttpError('HUA_GW_NO_CHANNEL', 'This media model is not configured for the requested kind')
    }
    if (priority === undefined) {
      throw new GatewayHttpError('HUA_GW_NOT_ENTITLED', 'The account is not entitled to this model')
    }
    return { models: [model], tier, concurrency, priority, entitlementVersion: version }
  }

  /** Check again in the transaction that freezes credits, because membership can change while the call waits. */
  readonly entitlement: ReserveServices['entitlement'] = async (tx, accountId, { model, taskKind }) => {
    const { tier, version } = await readOnlineAccess(tx, accountId)
    return (await this.tiers(tx, taskKind, model))?.has(tier) ? { tier, version } : null
  }
}
