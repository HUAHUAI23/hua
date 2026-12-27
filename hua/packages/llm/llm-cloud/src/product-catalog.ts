/** 产品 Host 用同一份在线目录更新对话、图片与视频的只读连接。 */
import type { Context } from '@deepseek-ai/cordis'
import { CloudCatalogModelsSchema, provideCloudConnections, type CloudCatalogModel } from '@hua/connections'
import type { CatalogCache } from '@hua/entitlement'
import { readCloudLlmModels } from './catalog.ts'
import { HUA_CLOUD_LLM_PROVIDER, type CloudLlmCatalogModel } from './protocol.ts'

/**
 * 保留连接供在途任务恢复。账号离线、退出或目录失效时清空可选模型。
 * @param ctx - 产品 Host 的云端插件作用域。
 * @param cache - 当前环境已验签的目录。
 * @returns 只列出当前计费来源可用的对话模型。
 */
export function bindProductCatalog(ctx: Context, cache: CatalogCache): () => readonly CloudLlmCatalogModel[] {
  const account = ctx.huaAccount
  const empty = { models: [] }
  let previous: unknown
  let verified: readonly CloudCatalogModel[] = []
  let chat: readonly CloudLlmCatalogModel[] = []
  let data: { models: readonly CloudCatalogModel[] } = empty
  const refresh = () => {
    const state = cache.getState()
    const current = state.entries.models?.data
    if (current !== previous) {
      previous = current
      const parsed = CloudCatalogModelsSchema.safeParse(current)
      const next = parsed.success && readCloudLlmModels(parsed.data.models)
      if (parsed.success && next) {
        verified = parsed.data.models
        chat = next
      } else if (current !== undefined) {
        ctx.logger('hua-llm-cloud').warn('Invalid cloud model catalog, keeping the previous models')
      }
    }
    const available = account.state().phase === 'signed-in' && state.current && current !== undefined
    if (!available) data = empty
    else if (data.models !== verified) data = { models: verified }
    return { entries: { models: { data } } }
  }
  const notify = () => { ctx.emit('llm/models-updated', HUA_CLOUD_LLM_PROVIDER) }
  provideCloudConnections(ctx, {
    gatewayBaseUrl: account.gatewayBaseUrl,
    catalog: {
      getState: refresh,
      async *watch(signal) {
        let changed = Promise.withResolvers<void>()
        const wake = () => { changed.resolve() }
        const follow = async (stream: AsyncIterable<unknown>) => {
          for await (const _state of stream) wake()
        }
        signal.addEventListener('abort', wake, { once: true })
        const lifetime = new AbortController()
        const watching = AbortSignal.any([signal, lifetime.signal])
        const watches = Promise.all([follow(account.watch(watching)), follow(cache.watch(watching))])
        void watches.catch(() => {
          lifetime.abort()
          wake()
        })
        try {
          for (;;) {
            await changed.promise
            changed = Promise.withResolvers<void>()
            if (watching.aborted) {
              if (!signal.aborted) {
                data = empty
                yield { entries: { models: { data } } }
                notify()
              }
              break
            }
            const before = data
            yield refresh()
            if (before !== data) notify()
          }
        } finally {
          signal.removeEventListener('abort', wake)
          lifetime.abort()
          await watches
        }
      },
    },
  })
  ctx.on('hua/connections/source-changed', ({ kind }) => { if (kind === 'llm') notify() })
  return () => data !== empty && ctx.connections.sourceFor('llm') === 'cloud' ? chat : []
}
