/** 自备密钥的生成服务按模型分别保存整数百分比。 */
import { GenerationError } from '@hua/generation'
import type { ConnectionId } from '@hua/ids'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ConnectionRecord } from './index.ts'

/**
 * 按列表顺序补全插件新增的模型。若没有非零比例，首项承担全部请求。
 * @param records - 同一列表中的连接，含停用、熔断和插件暂时下线的服务。
 * @param vendors - 当前注册的模型和中转渠道。
 * @returns 仅包含需要补全比例的连接及其完整比例。
 */
export function resolveShares(records: readonly ConnectionRecord[], vendors: GenerationVendors): Map<ConnectionId, Record<string, number>> {
  const first = new Map<string, ConnectionRecord>()
  const assigned = new Set<string>()
  const changes = new Map<ConnectionId, Record<string, number>>()
  function set(record: ConnectionRecord, key: string, share: number) {
    const shares = changes.get(record.id) ?? { ...record.modelShares }
    shares[key] = share
    changes.set(record.id, shares)
  }
  for (const record of records) {
    if (!record.serviceId) continue
    for (const [key, share] of Object.entries(record.modelShares ?? {})) {
      if (share) assigned.add(key)
    }
    const keys = record.models.length ? record.models : vendors.get(record.vendor)?.keys ?? []
    for (const key of keys) {
      if (!vendors.serves(record, key)) continue
      if (!first.has(key)) first.set(key, record)
      if (record.modelShares?.[key] === undefined) set(record, key, 0)
    }
  }
  for (const [key, record] of first) {
    if (!assigned.has(key)) set(record, key, 100)
  }
  return changes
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
    const standby = rest[0]
    if (!edit.percent || !standby) throw new GenerationError('请先调高另一项服务的比例', 'HUA_GEN_INVALID_CONFIG')
    for (const item of rest) result.set(item.id, item === standby ? remaining : 0)
    return result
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
