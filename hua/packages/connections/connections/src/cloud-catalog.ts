/** 用已验签的公共模型目录维护只读云端连接（CLD-CLIENT §3.3）。 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { CLOUD_SUPPORTED_KINDS, type CloudConnectionRegistration, type CloudSupportedKind } from './cloud.ts'

/**
 * `models` 目录制品的字段。`kind` 决定模型归入哪条云端连接，
 * 缺失或当前版本不认识时不提供该模型，其余字段原样保留给各能力的使用方。
 */
export const CloudCatalogModelsSchema = z.looseObject({
  models: z.array(z.looseObject({
    id: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    kind: z.string().optional(),
  })).max(1_000),
})

/** 目录中的一个公开模型。 */
export type CloudCatalogModel = z.output<typeof CloudCatalogModelsSchema>['models'][number]

interface CloudCatalogState {
  readonly entries: { readonly models?: { readonly data: unknown } }
}

/** 只提供已验签内容的目录，由 `@hua/entitlement` 的 `CatalogCache` 实现。 */
export interface CloudCatalogSource {
  getState(): CloudCatalogState
  watch(signal: AbortSignal): AsyncIterable<CloudCatalogState>
}

/** {@link provideCloudConnections} 的可信输入。 */
export interface CloudConnectionsOptions {
  readonly catalog: CloudCatalogSource
  /** Host 配置中已校验的网关地址，不接受用户输入。 */
  readonly gatewayBaseUrl: string
}

/**
 * 为对话、图片和视频各注册一条只读云端连接，并随目录更新模型列表。
 *
 * 目录为空或模型下架时连接仍保留，在途任务可继续按原连接轮询和取消。
 * 目录内容不符合 {@link CloudCatalogModelsSchema} 或更新失败时，保留上一份模型列表并记录警告。
 * @param ctx - 提供 `connections` 的 Host 上下文，卸载时注销全部连接。
 * @param options - 已验签目录与可信网关地址。
 * @returns 停止跟随目录并注销连接的函数。
 */
export function provideCloudConnections(ctx: Context, options: CloudConnectionsOptions): () => Promise<void> {
  return ctx.effect(() => {
    const logger = ctx.logger('hua-connections')
    const controller = new AbortController()
    const connections = new Map<CloudSupportedKind, CloudConnectionRegistration>()
    let applied: unknown
    const release = (): void => {
      controller.abort()
      for (const dispose of connections.values()) dispose()
    }
    const update = ({ entries }: CloudCatalogState): void => {
      const data = entries.models?.data
      if (data === undefined || data === applied) return
      applied = data
      const parsed = CloudCatalogModelsSchema.safeParse(data)
      if (!parsed.success) {
        logger.warn('Cloud model catalog has unsupported fields; keeping the previous models')
        return
      }
      for (const [kind, connection] of connections) {
        connection.updateModels(parsed.data.models.filter(model => model.kind === kind).map(model => model.id))
      }
    }
    const follow = async (): Promise<void> => {
      for await (const state of options.catalog.watch(controller.signal)) {
        if (controller.signal.aborted) return
        try {
          update(state)
        } catch (error) {
          applied = undefined
          logger.warn('Cloud model update failed; retrying on the next catalog change', { error })
        }
      }
    }
    try {
      for (const kind of CLOUD_SUPPORTED_KINDS) {
        connections.set(kind, ctx.connections.registerCloudConnection({
          kind, gatewayBaseUrl: options.gatewayBaseUrl, models: [],
        }))
      }
      update(options.catalog.getState())
    } catch (error) {
      release()
      throw error
    }
    void follow().catch((error: unknown) => { logger.warn('Cloud model catalog watch stopped', { error }) })
    return release
  }, 'hua-connections.cloud')
}
