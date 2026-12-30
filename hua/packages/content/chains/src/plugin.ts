/** 注册模块迁移和 Host 服务。 */
import type { Context } from '@deepseek-ai/cordis'
import { registerRestartProbe } from '@hua/restart-guard'
import { z } from 'zod'
import { CHAIN_MIGRATIONS } from './migrations.ts'
import { ChainsController } from './controller.ts'
import { localChains } from './local.ts'
import { chainDefinitions } from './registry.ts'
import { ChainJobs } from './jobs.ts'
import { createChains } from './provider.ts'
import { routesSchema } from './spend.ts'
import { ChainStore, readChainReservations, recoverChainUsage } from './store.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host 应用与恢复共用的本机存储，首次提交回执后发通知。 */
    chainStore: ChainStore
  }
}

/** Host 通过 Cordis 管理迁移登记的生命周期。 */
export const name = 'hua-chains'
/** 本地存储依赖。 */
export const inject = ['huaDb']

/** @param ctx - 已安装 huaDb 的 Host 上下文。 */
export function apply(ctx: Context, config: object = {}): void {
  const spendConfig = routesSchema.parse(config)
  const { routes } = spendConfig
  ctx.effect(() => ctx.huaDb.registerMigrations('chains', CHAIN_MIGRATIONS), 'chain migrations')
  registerRestartProbe(ctx, 'chain', () => ctx.huaDb.read(db => ({
    count: z.int().parse(db.get("SELECT COUNT(*) AS count FROM chain_runs WHERE state='running'")?.count),
  })))
  ctx.provide('promptProtocols', (chain, locale) => {
    const definition = chainDefinitions.find(item => item.promptKey === chain)
    return definition && localChains.resolve(definition.key, locale).protocols
  })
  ctx.inject(['huaUsage'], scope => {
    scope.effect(() => scope.huaUsage.registerReservations(readChainReservations), 'chain reservations')
  })
  ctx.inject(['chainJobs', 'huaUsage'], scope => {
    try {
      scope.huaDb.transaction(recoverChainUsage)
    } catch (cause) {
      // 整批回滚后仍按运行预留差额，下次启动用相同调用键重试。
      scope.logger(name).warn('链用量补账失败，已保留待结算费用', { cause })
    }
  })
  ctx.provide('chainStore', new ChainStore(ctx.huaDb, event => { ctx.emit('hua/chains/applied', event) }))
  const dependencies = ['canvas', 'chainJobs', 'documents', 'storyAssets', 'styleProfiles', 'generation']
  if (routes.length) dependencies.push('llm', 'sessions', 'connections', 'promptPacks', 'huaUsage')
  if (routes.some(route => route.vision)) dependencies.push('mediaStore', 'mediaDerive', 'attachments')
  ctx.inject(dependencies, scope => {
    const { chains, chainPreview, chainSpend, playbookChains } = createChains(scope, spendConfig)
    scope.provide('chains', chains)
    scope.provide('chainPreview', chainPreview)
    scope.provide('chainSpend', chainSpend)
    scope.provide('playbookChains', playbookChains)
  })
  ctx.inject(['canvas', 'chains', 'chainPreview'], scope => { new ChainsController(scope) })
  ctx.inject(['jobs'], scope => {
    const jobs = new ChainJobs(scope)
    scope.effect(() => () => { jobs.dispose() }, 'chain jobs')
    scope.provide('chainJobs', jobs)
  })
}
