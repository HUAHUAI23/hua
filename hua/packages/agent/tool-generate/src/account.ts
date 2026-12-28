/** 用量、账号与账单只读工具，沿用设置页面的 Host 控制器。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type InferValue } from '@deepseek-ai/dsh-tools'
import type { AccountPhase } from '@hua/account'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { KnownOrderStatusSchema, OrderQuerySchema, TransactionTypeSchema, UsageQuerySchema } from '@hua/contracts/cloud'
import type {} from '@hua/entitlement'

const read = { sideEffect: 'read', kind: 'instant', produces: [] } as const
const schema = { type: 'json' } as const
const output = { schema, render: (_: object, value: InferValue<typeof schema>) => huaToolText(JSON.stringify(value)) }
const time = {
  from: { type: 'integer', description: '起始 Unix 毫秒（含）' },
  to: { type: 'integer', description: '结束 Unix 毫秒（不含）' },
} as const
const page = {
  limit: { type: 'integer', description: '每页 1 至 100 条' },
  cursor: { type: 'string', description: '沿用上页 nextCursor，为 null 时已读完' },
} as const
const refresh = { type: 'boolean', description: '设为 true 时请求刷新权益和余额' } as const
const phases: Record<AccountPhase, string> = {
  'not-connected': '未接入云端', loading: '正在读取登录状态', 'signed-out': '未登录，请本人在设置中登录',
  authorizing: '等待本人完成登录', 'signed-in': '已登录', offline: '离线，仅可参考缓存', error: '账号异常，请在设置中检查登录状态',
}

async function query(signal: AbortSignal, action: () => object | Promise<object>) {
  try {
    const value = await action()
    signal.throwIfAborted()
    // Host 的只读数组和可选字段按 Remote 的 JSON 表示交给工具。
    return JSON.parse(JSON.stringify(value)) as InferValue<typeof schema>
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ToolArgsError) throw error
    const code = error instanceof HarnessError ? error.code : 'HUA_BILLING_QUERY_FAILED'
    if (code === 'HUA_ACCOUNT_UNAVAILABLE') throw new HarnessError('账号离线或云端不可用，请联网后重试。', code, { cause: error })
    const message = code === 'HUA_ACCOUNT_NOT_SIGNED_IN' || code === 'HUA_ACCOUNT_LOGIN_EXPIRED'
      ? '未登录或登录已过期，请本人在设置中登录。'
      : '查询失败，请检查网络和账号状态后重试。'
    throw new HarnessError(message, code, { cause: error })
  }
}

function ensureAccount(ctx: Context, accountId: string | null) {
  if (ctx.huaAccount.state().accountId !== accountId) throw new HarnessError('账号已切换', 'HUA_ACCOUNT_NOT_SIGNED_IN')
}

async function snapshot(ctx: Context, latest: boolean | undefined, signal: AbortSignal) {
  const { phase, accountId } = ctx.huaAccount.state()
  const status = phases[phase]
  if (phase !== 'signed-in' && phase !== 'offline') return { phase, status, stale: true }
  const view = latest ? await ctx.huaEntitlements.refresh(signal) : ctx.huaEntitlements.state()
  ensureAccount(ctx, accountId)
  const offline = phase === 'offline' || view.offline
  const stale = offline || view.state !== 'valid' || view.error !== null
  return { phase, status, offline, stale, state: view.state, error: view.error, view }
}

/** @param ctx - 生成插件所在的 Host 上下文。 */
export function registerAccountTools(ctx: Context): void {
  ctx.inject(['huaUsage'], scope => {
    scope.huaTools.register(defineHuaTool({
      name: 'read_usage', hua: read, output,
      description: '按时间、模型和来源汇总本机调用、用量与分币种参考费用。daily 为 true 时包含每日调用与图片、视频产出。云端实际扣额查 list_transactions。',
      parameters: { ...time, daily: { type: 'boolean' }, modelKey: { type: 'string' }, source: { type: 'string', enum: ['byok', 'cloud'] } },
      execute(args, exec) {
        return query(exec.signal, () => {
          if ((args.from ?? 0) < 0 || (args.to ?? Infinity) < (args.from ?? 0) || args.modelKey === '') {
            throw new ToolArgsError(['请使用非负的起止毫秒时间，结束不得早于开始，模型键不能为空。'])
          }
          return scope.huaUsage.breakdown(args)
        })
      },
    }))
  })
  ctx.inject(['huaAccount'], scope => {
    scope.huaTools.register(defineHuaTool({
      name: 'read_account', hua: read, output, parameters: {},
      description: '查看登录、离线状态与账号错误。登录由本人在设置中完成。',
      execute() {
        const { phase, error } = scope.huaAccount.state()
        return Promise.resolve({ phase, status: phases[phase], error })
      },
    }))
  })
  ctx.inject(['huaAccount', 'huaEntitlements'], registerBilling)
}

function registerBilling(ctx: Context) {
  ctx.huaTools.register(defineHuaTool({
    name: 'read_balance', hua: read, output, parameters: { refresh },
    description: '查询可用、冻结和本月已用的云端额度，asOf 为同步时间（Unix 毫秒）。stale 为真时仅供参考。',
    execute({ refresh }, { signal }) {
      return query(signal, async () => {
        const { view, ...info } = await snapshot(ctx, refresh, signal)
        return { ...info, balance: view?.balance ?? null, stale: info.stale || !view?.balance || view.balanceStale }
      })
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'read_membership', hua: read, output, parameters: { refresh },
    description: '查询会员等级和实际周期（Unix 毫秒），endsAt 为到期时间。离线或过期缓存不能确认当前期限。',
    execute({ refresh }, { signal }) {
      return query(signal, async () => {
        const accountId = ctx.huaAccount.state().accountId
        const { view, ...info } = await snapshot(ctx, refresh, signal)
        const membership = view && !info.offline ? (await ctx.huaEntitlements.offers(signal)).membership : null
        ensureAccount(ctx, accountId)
        return { ...info, plan: view?.plan ?? null, membership, cacheExpiresAt: view?.expiresAt ?? null }
      })
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'list_plans', hua: read, output, parameters: {},
    description: '查看公开会员方案、加购包和价格（priceMinor 为人民币分），未登录也能查。购买由本人完成。',
    execute(_, { signal }) {
      return query(signal, async () => ({ items: (await ctx.huaEntitlements.offers(signal)).items }))
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'list_transactions', hua: read, output,
    description: '按时间、模型和类型分页查询云端账变，delta 和 balanceAfter 单位为额度。返回明细和 nextCursor。',
    parameters: { ...time, ...page, model: { type: 'string' }, type: { type: 'string', enum: TransactionTypeSchema.options } },
    execute(args, { signal }) {
      return query(signal, () => {
        const parsed = UsageQuerySchema.safeParse(args)
        if (!parsed.success) throw new ToolArgsError(['请检查模型、分页参数和起止时间，开始须早于结束。'])
        return ctx.huaEntitlements.transactions(parsed.data, signal)
      })
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'list_orders', hua: read, output,
    description: '按单号或状态分页查订单、付款与到账状态及金额（amountMinor 为人民币分）。付款由本人完成。',
    parameters: { ...page, orderId: { type: 'string' }, status: { type: 'string', enum: KnownOrderStatusSchema.options } },
    execute(args, { signal }) {
      return query(signal, async () => {
        const parsed = OrderQuerySchema.safeParse(args)
        if (!parsed.success) throw new ToolArgsError(['请检查订单号、状态和分页参数。'])
        const { items, nextCursor } = await ctx.huaEntitlements.orders(parsed.data, signal)
        return {
          nextCursor,
          items: items.map(({ orderId, productId, amountMinor, currency, status, paymentStatus, grantStatus, expiresAt }) =>
            ({ orderId, productId, amountMinor, currency, status, paymentStatus, grantStatus, expiresAt })),
        }
      })
    },
  }))
}
