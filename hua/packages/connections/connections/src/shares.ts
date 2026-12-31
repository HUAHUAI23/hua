/** 自备密钥的生成服务按模型分别保存整数百分比。 */
import { GenerationError } from '@hua/generation'
import type { ConnectionId } from '@hua/ids'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ConnectionRecord } from './index.ts'

/**
 * 新模型由最早提供它的服务承担，停用或插件暂时缺失不释放原比例。
 * @param record - 即将保存的能力。
 * @param saved - 已保存的同类能力，按列表顺序排列。
 * @param vendors - 当前注册的模型和中转渠道。
 * @returns 本能力的各模型配置。
 */
export function initialShares(record: ConnectionRecord, saved: readonly ConnectionRecord[], vendors: GenerationVendors): Record<string, number> {
  const prior = saved.find(item => item.id === record.id)
  const shares = Object.fromEntries(Object.entries(prior?.modelShares ?? {})
    .filter(([key]) => !record.models.length || record.models.includes(key)))
  const keys = record.models.length ? record.models : vendors.get(record.vendor)?.keys ?? []
  for (const key of keys) {
    if (!key.startsWith(record.kind + '/') || shares[key] !== undefined) continue
    shares[key] = saved.some(item => item.id !== record.id && item.modelShares?.[key] !== undefined
      && (!item.models.length || item.models.includes(key))) ? 0 : 100
  }
  return shares
}

/**
 * 用最大余数法分配整数百分比，余数相同时按列表顺序补齐。
 * @param members - 同模型的服务，含停用和冷却中的服务。
 * @param model - 模型键。
 * @param edit - 用户指定的连接及其新比例。
 * @returns 各连接的比例。
 */
export function distribute(members: readonly ConnectionRecord[], model: string, edit: { id: ConnectionId; percent: number }): Map<ConnectionId, number> {
  const result = new Map<ConnectionId, number>([[edit.id, edit.percent]])
  const rest = members.filter(item => item.id !== edit.id)
  const remaining = 100 - edit.percent
  const total = rest.reduce((sum, item) => sum + (item.modelShares?.[model] ?? 0), 0)
  if (!total && remaining) {
    throw new GenerationError('请先调高另一项服务的比例', 'HUA_GEN_INVALID_CONFIG')
  }
  let extra = remaining
  const fractions = rest.map(({ id, modelShares }) => {
    const numerator = remaining * (modelShares?.[model] ?? 0)
    const percent = total ? Math.floor(numerator / total) : 0
    result.set(id, percent)
    extra -= percent
    return { id, percent, remainder: total ? numerator % total : 0 }
  })
  for (const { id, percent } of fractions.sort((a, b) => b.remainder - a.remainder).slice(0, extra)) {
    result.set(id, percent + 1)
  }
  return result
}
