import type { SecretKeys } from '../config.ts'
import type { CloudDatabase } from '../db/client.ts'
import type { CloudEnvironment } from '../environment.ts'
import { AlipayGateway } from '../payments/alipay/gateway.ts'
import { PaymentMethods } from '../payments/methods.ts'
import { SecretBox } from '../payments/secret-box.ts'
import { PaymentSettlement, type SettlementOptions } from '../payments/settlement.ts'
import { WechatGateway } from '../payments/wechat/gateway.ts'
import { orderSubjects } from './subjects.ts'

/** The production channels and the settlement of orders, shared by the API and the worker. */
export function createPayments(
  db: CloudDatabase,
  { environment, paymentKeys: keys, publicBaseUrl }: {
    readonly environment: CloudEnvironment
    readonly paymentKeys: SecretKeys
    readonly publicBaseUrl: string
  },
  options?: SettlementOptions,
  /** Only the operator command that configures channels needs any. */
  credentials: ReadonlyMap<string, object> = new Map(),
) {
  const methods = new PaymentMethods({
    gateways: { alipay: new AlipayGateway({ sandbox: environment !== 'production' }), wechat: new WechatGateway() },
    credentials,
    secrets: new SecretBox(keys.active, keys.keys),
    publicBaseUrl,
  })
  return { methods, settlement: new PaymentSettlement(db, methods, orderSubjects, options) }
}
