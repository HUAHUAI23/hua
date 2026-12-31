/** 生成厂商插件的公开声明。插件停用后厂商从注册表移除，插件页仍要显示名称、用途和已有连接。 */
import type { HuaDb } from '@hua/db'
import { z } from 'zod'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ConnectionRecord } from './index.ts'
import { connectionVendorId } from './vendors.ts'

const DeclarationSchema = z.object({
  name: z.string(),
  icon: z.string().optional(),
  kinds: z.array(z.enum(['image', 'video'])),
  families: z.array(z.string()),
  video: z.object({ formats: z.array(z.string()), baseUrl: z.string() }).optional(),
})

/** 插件页一行厂商所需的声明与连接。 */
export interface VendorPluginView {
  /** 注册厂商的插件模块名，与插件清单的 `moduleName` 一致。 */
  readonly module: string
  readonly id: string
  readonly name: string
  readonly icon?: string
  readonly kinds: readonly ('image' | 'video')[]
  readonly families: readonly string[]
  /** 生视频连接使用的协议和默认地址，备案适配器据此声明是否适用。 */
  readonly video?: { readonly formats: readonly string[]; readonly baseUrl: string }
  /** 该模块当前持有这个厂商的注册。 */
  readonly active: boolean
  /** 指向该厂商的已保存生图、生视频连接。 */
  readonly connectionIds: readonly string[]
}

/**
 * 保存插件注册的厂商声明。同一模块中已不在注册表里的旧声明一并清掉。
 * @param db - 连接模块所在的数据库。
 * @param module - 插件模块名。
 * @param id - 刚注册成功的厂商。
 * @param vendors - 持有该注册的注册表。
 */
export function rememberVendorPlugin(db: HuaDb, module: string, id: string, vendors: GenerationVendors): void {
  const registration = vendors.get(id)
  if (!registration) return
  const offers = (['image', 'video'] as const).flatMap((kind) => {
    const offer = registration.vendor.offers[kind]
    return offer ? [{ kind, families: offer.families }] : []
  })
  const { video } = registration.vendor.offers
  const declaration = {
    name: registration.vendor.name,
    ...(registration.icon && { icon: registration.icon }),
    kinds: offers.map(offer => offer.kind),
    families: [...new Set(offers.map(offer => offer.families))],
    ...(video && { video: { formats: [video.format, ...(video.relayFormat ? [video.relayFormat] : [])], baseUrl: video.baseUrl } }),
  }
  db.transaction((tx) => {
    for (const row of tx.all('SELECT vendor_id FROM hua_vendor_plugins WHERE module = ?', [module])) {
      const previous = String(row.vendor_id)
      if (!vendors.get(previous)) tx.run('DELETE FROM hua_vendor_plugins WHERE module = ? AND vendor_id = ?', [module, previous])
    }
    tx.run('INSERT INTO hua_vendor_plugins (module, vendor_id, record_json) VALUES (?, ?, ?) ON CONFLICT(module, vendor_id) DO UPDATE SET record_json=excluded.record_json',
      [module, id, JSON.stringify(declaration)])
  })
}

/**
 * 列出保存过的厂商声明与指向它们的连接。
 * @param db - 连接模块所在的数据库。
 * @param connections - 当前已保存的连接。
 * @param vendors - 用于识别未写厂商的连接。
 * @param owners - 当前注册的厂商 ID 及其插件模块。
 * @returns 按模块和厂商排序的声明。
 */
export function listVendorPlugins(
  db: HuaDb, connections: readonly ConnectionRecord[], vendors: GenerationVendors, owners: ReadonlyMap<string, string>,
): readonly VendorPluginView[] {
  const owned = connections.flatMap(record => record.source === 'byok' && (record.kind === 'image' || record.kind === 'video')
    ? [{ id: record.id, vendor: record.vendor ?? vendors.resolve(record)?.vendor.id ?? connectionVendorId(record) }]
    : [])
  return db.read(tx => tx.all('SELECT module, vendor_id, record_json FROM hua_vendor_plugins ORDER BY module, vendor_id'))
    .map((row) => {
      const id = String(row.vendor_id)
      const module = String(row.module)
      const { icon, video, ...declaration } = DeclarationSchema.parse(JSON.parse(String(row.record_json)))
      return {
        module, id, ...declaration, ...(icon && { icon }), ...(video && { video }), active: owners.get(id) === module,
        connectionIds: owned.filter(item => item.vendor === id).map(item => item.id),
      }
    })
}
