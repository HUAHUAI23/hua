import type { SecretKeys } from '../config.ts'
import type { CloudDatabase } from '../db/client.ts'
import { AlipayGateway } from '../payments/alipay/gateway.ts'
import { PaymentMethods } from '../payments/methods.ts'
import { SecretBox } from '../payments/secret-box.ts'
import { PaymentSettlement, type SettlementOptions } from '../payments/settlement.ts'
import { WechatGateway } from '../payments/wechat/gateway.ts'
import { orderSubjects } from './subjects.ts'

/** The production channels and the settlement of orders, shared by the API and the worker. */
export function createPayments(
  db: CloudDatabase,
  keys: SecretKeys,
  publicBaseUrl: string,
  options?: SettlementOptions,
) {
  // Channels are configured on the private listener, so these processes need no provider credentials.
  const methods = new PaymentMethods({
    gateways: { alipay: new AlipayGateway(), wechat: new WechatGateway() },
    credentials: new Map(),
    secrets: new SecretBox(keys.active, keys.keys),
    publicBaseUrl,
  })
  return { methods, settlement: new PaymentSettlement(db, methods, orderSubjects, options) }
}
