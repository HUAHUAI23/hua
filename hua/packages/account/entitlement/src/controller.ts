/** Client 读取权益快照与会员价格的 Remote 控制器。 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { MembershipAndPlans } from '@hua/contracts/cloud'
import type { CloudEntitlements } from './service.ts'
import type { EntitlementView } from './types.ts'

/** 一页取全部可售商品：运营商品数量远小于服务端单页上限。 */
const PLAN_PAGE_SIZE = 100

declare module '@deepseek-ai/cordis' {
  interface Context { huaEntitlements: EntitlementsRemoteController }
}

/** 只发布脱敏快照与商品价格，不接收任何改变账务的命令。 */
export class EntitlementsRemoteController extends TypertRemoteService {
  constructor(ctx: Context, private readonly entitlements: CloudEntitlements) {
    super(ctx, 'huaEntitlements', { namespace: 'huaEntitlements' })
  }

  /** 当前快照，不访问网络。 */
  @Remote('state')
  state(): EntitlementView { return this.entitlements.getState() }

  /** 重新读取当前账号的权益与余额。 */
  @Remote('refresh')
  refresh(signal: AbortSignal): Promise<EntitlementView> { return this.entitlements.refresh(signal) }

  /** 可售商品与价格；已登录时另带会员周期与生效中的加购。 */
  @Remote('offers')
  offers(signal: AbortSignal): Promise<MembershipAndPlans> {
    return this.entitlements.offers(signal, { limit: PLAN_PAGE_SIZE })
  }

  /** 先返回当前快照，后续返回变化。 */
  @Remote({ mode: 'stream' })
  watch(signal: AbortSignal): AsyncIterable<EntitlementView> { return this.entitlements.watch(signal) }
}
