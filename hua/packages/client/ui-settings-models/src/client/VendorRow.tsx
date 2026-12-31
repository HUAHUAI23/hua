/** 插件页的一行厂商。内置厂商列表与用户厂商插件的详情页共用。 */
import { useCallback, type ReactNode } from 'react'
import type { VendorPluginView } from '@hua/connections/types'
import type { ReviewedVendor } from '@hua/media-review/types'
import { Button } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import { vendorDescription, vendorFocusOf, type VendorFocus } from './vendor-plugins-domain.ts'
import styles from './settings-models.module.css'

/** 一行厂商要显示的内容。 */
export interface VendorRowProps {
  readonly name: string
  readonly icon?: string | undefined
  /** 这一行代表的声明；插件从未注册过时为空，不显示连接状态。 */
  readonly vendors: readonly VendorPluginView[]
  readonly reviewers: readonly ReviewedVendor[]
  readonly enabled: boolean
  /** 名称后的启停开关。 */
  readonly toggle?: ReactNode
  readonly open: (focus: VendorFocus) => void
  /** 启用插件，生效后打开新增连接。 */
  readonly enable: (focus: VendorFocus) => void
  /** 开关操作进行中或需要先处理上一次结果。 */
  readonly busy: boolean
  readonly t: (key: ModelsSettingsLocaleKey) => string
}

export function VendorRow({ name, icon, vendors, reviewers, enabled, toggle, open, enable, busy, t }: VendorRowProps) {
  const description = vendorDescription(vendors, reviewers, t)
  const focus = vendorFocusOf(vendors)
  const connections = new Set(vendors.flatMap(vendor => vendor.connectionIds)).size
  // 停用的厂商不在新增连接的列表里，没有连接时要先启用。
  const needsEnable = !connections && !enabled
  let action: ModelsSettingsLocaleKey = 'vendorManage'
  if (!connections) action = enabled ? 'vendorConnect' : 'vendorEnableConnect'
  const run = useCallback(() => {
    if (focus) (needsEnable ? enable : open)(focus)
  }, [enable, focus, needsEnable, open])
  return <li className={styles.vendorRow} data-enabled={enabled}>
    <span className={styles.vendorIcon} aria-hidden="true">
      {icon ? <img alt="" src={icon} /> : Array.from(name)[0]}
    </span>
    <div className={styles.vendorText}>
      <div className={styles.vendorTitle}>
        <h4 className={styles.vendorName}>{name}</h4>
        {toggle}
      </div>
      {description && <p className={styles.rowMeta}>{description}</p>}
      {focus && <p className={styles.rowMeta} data-vendor-status>
        {connections ? t('vendorConnections').replace('{count}', () => String(connections))
          : t(needsEnable ? 'vendorNotConnectedOff' : 'vendorNotConnected')}
      </p>}
    </div>
    {focus && <Button aria-label={`${t(action)} · ${name}`} disabled={needsEnable && busy} onClick={run}>{t(action)}</Button>}
  </li>
}
