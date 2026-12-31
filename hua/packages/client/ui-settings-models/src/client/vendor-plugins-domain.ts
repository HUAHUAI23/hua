/** 插件页厂商行的数据整理。只读公开声明，不按厂商名区分。 */
import type { VendorPluginView } from '@hua/connections/types'
import type { ReviewedVendor } from '@hua/media-review/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** 设置页要定位的厂商。带连接 ID 时定位到该连接，否则为厂商新增连接。 */
export interface VendorFocus {
  readonly vendorId: string
  readonly connectionId?: string
}

const KIND_LABELS = { image: 'vendorKindImage', video: 'vendorKindVideo' } as const

/**
 * 一句话说明厂商提供什么。
 * @param vendors - 一行代表的厂商声明。
 * @param reviewers - 支持素材备案的插件厂商。
 * @param t - 当前语言文案。
 * @returns 用途与模型系列；没有声明时为空字符串。
 */
export function vendorDescription(
  vendors: readonly VendorPluginView[],
  reviewers: readonly ReviewedVendor[],
  t: (key: ModelsSettingsLocaleKey) => string,
): string {
  if (!vendors.length) return ''
  const kinds = (['image', 'video'] as const).filter(kind => vendors.some(vendor => vendor.kinds.includes(kind)))
    .map(kind => t(KIND_LABELS[kind]))
  if (vendors.some(vendor => reviewers.some(item => item.module === vendor.module && item.id === vendor.id))) kinds.push(t('vendorKindReview'))
  const provides = t('vendorProvides').replace('{kinds}', () => kinds.join(t('vendorKindSeparator')))
  return [provides, ...new Set(vendors.flatMap(vendor => vendor.families))].join(' · ')
}

/**
 * 「去连接」与「管理连接」的目标。
 * @param vendors - 一行代表的厂商声明。
 * @returns 已有连接时指向第一个连接，否则指向第一个厂商；没有声明时省略。
 */
export function vendorFocusOf(vendors: readonly VendorPluginView[]): VendorFocus | undefined {
  for (const vendor of vendors) {
    const [connectionId] = vendor.connectionIds
    if (connectionId !== undefined) return { vendorId: vendor.id, connectionId }
  }
  return vendors[0] && { vendorId: vendors[0].id }
}
