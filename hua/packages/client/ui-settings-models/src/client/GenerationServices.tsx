/** 生成服务按共用密钥分组，展开后仍可单独管理每项能力。 */
import { useEffect, useState, type ReactNode } from 'react'
import type { ConnectionSettingsView, ConnectionVendorView } from '@hua/connections/types'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { RadioCards, type RadioCardOption } from '@hua/ui-kit/client'
import { kindLocaleKey } from './connection-form-domain.ts'
import { healthNoticeKey, pluginUnavailable } from './connection-list-domain.ts'
import { ConnectionList, type ConnectionListProps } from './ConnectionList.tsx'
import styles from './settings-models.module.css'

type Translate = ConnectionListProps['t']

/** 只用本地标识区分来源，名称相同的插件也能单独选择。 */
export const OTHER_RELAY = '/relay'

/** @param vendor 服务声明。
 * @param language 当前语言。
 * @returns 本地化的服务名称，未声明时沿用插件名称。
 */
export function serviceName(vendor: ConnectionVendorView, language: 'zh' | 'en'): string {
  return vendor.service?.label?.[language] ?? vendor.name
}

function Mark({ vendor, name }: { vendor?: ConnectionVendorView | undefined; name: string }) {
  return <span aria-hidden="true" className={styles.serviceMark} data-tone={vendor?.service?.tone}>
    {vendor?.icon ? <img alt="" height={32} src={vendor.icon} width={32} /> : Array.from(name)[0]}
  </span>
}

/** @param props 启用的图片和视频服务与当前选择。
 * @returns 官方与中转站两组来源。
 */
export function ServicePicker({ vendors, selected, choose, language, t }: {
  language: 'zh' | 'en'
  vendors: readonly ConnectionVendorView[]; selected: string; choose: (id: string) => void; t: Translate
}) {
  const official: RadioCardOption<string>[] = []
  const relays: RadioCardOption<string>[] = []
  for (const vendor of vendors) {
    const offers = vendor.offers.filter(item => item.kind === 'image' || item.kind === 'video')
    if (!offers.length) continue
    const label = serviceName(vendor, language)
    const group = vendor.service?.group === 'official' ? official : relays
    group.push({ value: vendor.id, label, icon: <Mark name={label} vendor={vendor} />,
      description: [...new Set(offers.map(item => item.families))].join(' · ') })
  }
  relays.push({ value: OTHER_RELAY, label: t('otherRelay'), icon: <Mark name="+" /> })
  return <>
    {official.length > 0 && <div className={styles.serviceChoices}>
      <span>{t('channelOfficial')}</span>
      <RadioCards aria-label={t('channelOfficial')} layout="row" options={official} value={selected} onChange={choose} />
    </div>}
    <div className={styles.serviceChoices}>
      <span>{t('serviceRelays')}</span>
      <RadioCards aria-label={t('serviceRelays')} layout="row" options={relays} value={selected} onChange={choose} />
    </div>
  </>
}

/** @param props 服务名、能力摘要、需处理的状态和管理入口。
 * @returns 可从键盘展开的服务行。
 */
export function ServiceRow({ name, summary, vendor, warning, children, focus }: {
  name: string; summary: string; vendor?: ConnectionVendorView | undefined; warning?: string | undefined
  children: ReactNode; focus?: string | undefined
}) {
  // 首次展开后保留备案表单，收起服务时不丢失尚未保存的输入。
  const [open, setOpen] = useState<boolean | undefined>(focus ? true : undefined)
  useEffect(() => { if (focus) setOpen(true) }, [focus])
  return <div className={styles.service}>
    <button className={styles.serviceRow} type="button" aria-expanded={!!open} onClick={() => { setOpen(!open) }}>
      <Mark name={name} vendor={vendor} />
      <span className={styles.serviceIdentity}><strong>{name}</strong><span>{summary}</span></span>
      {warning && <span className={styles.serviceWarning}>{warning}</span>}
      <IconChevronRightOutlineRegular aria-hidden="true" size={16} />
    </button>
    {open !== undefined && <div className={styles.serviceDetails} hidden={!open}>{children}</div>}
  </div>
}

function attention(items: readonly ConnectionSettingsView[], { t, vendors, tests }: ConnectionListProps) {
  if (items.some(item => pluginUnavailable(item, vendors))) return t('statusPluginOff')
  if (!items.some(item => item.enabled)) return t('serviceDisabled')
  for (const item of items) {
    if (!item.enabled) continue
    if (!item.credentialConfigured) return t('credentialMissing')
    const test = tests[item.id]
    if (test?.status === 'error') return t(test.messageKey === 'testAuth' ? 'serviceInvalidKey' : 'statusTestFailed')
    if (healthNoticeKey(item)) return t('serviceFailure')
  }
}

/** @param props 已保存的生成能力、备案支持和云端入口。
 * @returns 每个服务只显示一行。
 */
export function ServiceList({ children, ...props }: ConnectionListProps & {
  children: ReactNode
}) {
  const { connections, vendors, t, focusId } = props
  const { review, reviewRevision, vendorRevision } = props
  const [reviewIds, setReviewIds] = useState<readonly string[]>([])
  useEffect(() => {
    if (!review) return
    let active = true
    const videos = connections.filter(item => item.kind === 'video' && item.enabled && !pluginUnavailable(item, vendors))
    // 备案设置读取失败时，详情里提供错误信息和重试入口。
    void Promise.all(videos.map(item => review.settings(item.id).then(
      view => view.adapters.length ? [item.id] : [], () => [],
    ))).then(ids => { if (active) setReviewIds(ids.flat()) })
    return () => { active = false }
  }, [connections, review, reviewRevision, vendorRevision, vendors])
  const groups = Map.groupBy(connections, item => item.serviceId ?? item.id)
  return <div className={styles.services}>
    {Array.from(groups, ([id, items]) => {
      const first = items[0]
      if (!first) return null
      const vendor = vendors.find(item => item.id === first.vendor)
      const kinds = ['image', 'video', 'audio'] as const
      const summary = kinds.filter(kind => items.some(item => item.kind === kind)).map(kind => t(kindLocaleKey(kind)))
      if (items.some(item => reviewIds.includes(item.id))) summary.push(t('serviceReview'))
      return <ServiceRow name={first.upstream} key={id} vendor={vendor} summary={summary.join(' · ')}
        warning={attention(items, props)} focus={items.find(item => item.id === focusId)?.id}>
        <ConnectionList {...props} connections={items} />
      </ServiceRow>
    })}
    {children}
  </div>
}
