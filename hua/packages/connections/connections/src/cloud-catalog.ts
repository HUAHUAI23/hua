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
 * 立即读取当前模型目录，之后跟随更新。
 *
 * 目录为空或内容未变时不通知。内容不符合 {@link CloudCatalogModelsSchema} 时记录警告，调用方沿用上一份模型。
 * @param ctx - 用于记录警告的 Host 上下文。
 * @param catalog - 已验签目录。
 * @param apply - 接收目录中的全部模型。首次调用抛出的错误交给调用方，之后的错误记录警告，等下次目录变化再试。
 * @returns 停止跟随的函数。
 */
export function followCloudModels(
  ctx: Context,
  catalog: CloudCatalogSource,
  apply: (models: readonly CloudCatalogModel[]) => void,
): () => void {
  const logger = ctx.logger('hua-connections')
  const controller = new AbortController()
  let applied: unknown
  const update = ({ entries }: CloudCatalogState): void => {
    const data = entries.models?.data
    if (data === undefined || data === applied) return
    applied = data
    const parsed = CloudCatalogModelsSchema.safeParse(data)
    if (parsed.success) apply(parsed.data.models)
    else logger.warn('Cloud model catalog has unsupported fields; keeping the previous models')
  }
  const follow = async (): Promise<void> => {
    for await (const state of catalog.watch(controller.signal)) {
      if (controller.signal.aborted) return
      try {
        update(state)
      } catch (error) {
        applied = undefined
        logger.warn('Cloud model update failed; retrying on the next catalog change', { error })
      }
    }
  }
  update(catalog.getState())
  void follow().catch((error: unknown) => { logger.warn('Cloud model catalog watch stopped', { error }) })
  return () => { controller.abort() }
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
    const connections = new Map<CloudSupportedKind, CloudConnectionRegistration>()
    const release = (): void => {
      for (const dispose of connections.values()) dispose()
    }
    try {
      for (const kind of CLOUD_SUPPORTED_KINDS) {
        connections.set(kind, ctx.connections.registerCloudConnection({
          kind, gatewayBaseUrl: options.gatewayBaseUrl, models: [],
        }))
      }
      const stop = followCloudModels(ctx, options.catalog, (models) => {
        for (const [kind, connection] of connections) {
          connection.updateModels(models.filter(model => model.kind === kind).map(model => model.id))
        }
      })
      return () => {
        stop()
        release()
      }
    } catch (error) {
      release()
      throw error
    }
  }, 'hua-connections.cloud')
}
