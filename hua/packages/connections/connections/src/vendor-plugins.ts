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
  /** 指向该厂商的已保存生图、生视频连接。 */
  readonly connectionIds: readonly string[]
}

/**
 * 保存每个插件最近一次注册的厂商声明。
 * @param db - 连接模块所在的数据库。
 * @returns 写入与读取声明的操作。
 */
export function createVendorPluginStore(db: HuaDb) {
  const seen = new Set<string>()
  return {
    /**
     * 本次运行中插件首次注册时清掉它以前声明的厂商。
     * @param module - 插件模块名。
     * @param id - 刚注册成功的厂商。
     * @param vendors - 持有该注册的注册表。
     */
    remember(module: string, id: string, vendors: GenerationVendors): void {
      const registration = vendors.get(id)
      if (!registration) return
      const offers = (['image', 'video'] as const).flatMap((kind) => {
        const offer = registration.vendor.offers[kind]
        return offer ? [{ kind, families: offer.families }] : []
      })
      const declaration = {
        name: registration.vendor.name,
        ...(registration.icon && { icon: registration.icon }),
        kinds: offers.map(offer => offer.kind),
        families: [...new Set(offers.map(offer => offer.families))],
      }
      db.transaction((tx) => {
        if (!seen.has(module)) tx.run('DELETE FROM hua_vendor_plugins WHERE module = ?', [module])
        tx.run('INSERT INTO hua_vendor_plugins (module, vendor_id, record_json) VALUES (?, ?, ?) ON CONFLICT(module, vendor_id) DO UPDATE SET record_json=excluded.record_json',
          [module, id, JSON.stringify(declaration)])
      })
      seen.add(module)
    },
    /**
     * @param connections - 当前已保存的连接。
     * @param vendors - 用于识别未写厂商的连接。
     * @returns 按模块和厂商排序的声明。
     */
    list(connections: readonly ConnectionRecord[], vendors: GenerationVendors): readonly VendorPluginView[] {
      const owned = connections.flatMap(record => record.source === 'byok' && (record.kind === 'image' || record.kind === 'video')
        ? [{ id: record.id, vendor: record.vendor ?? vendors.resolve(record)?.vendor.id ?? connectionVendorId(record) }]
        : [])
      return db.read(tx => tx.all('SELECT module, vendor_id, record_json FROM hua_vendor_plugins ORDER BY module, vendor_id'))
        .map((row) => {
          const id = String(row.vendor_id)
          const { icon, ...declaration } = DeclarationSchema.parse(JSON.parse(String(row.record_json)))
          return {
            module: String(row.module), id, ...declaration, ...(icon && { icon }),
            connectionIds: owned.filter(item => item.vendor === id).map(item => item.id),
          }
        })
    },
  }
}
