/** 生成服务按共用密钥分组，展开后仍可单独管理每项能力。 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ConnectionSettingsView, ConnectionVendorView } from '@hua/connections/types'
import { IconCheckOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AdvancedSettings, Button, RadioCards, type RadioCardOption } from '@hua/ui-kit/client'
import { kindLocaleKey } from './connection-form-domain.ts'
import { MediaReview } from './MediaReview.tsx'
import { healthNoticeKey, keyTail, pluginUnavailable } from './connection-list-domain.ts'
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

export interface ServiceNavigation {
  active: string | undefined
  open: (id: string | undefined) => void
}

/** @param props 服务摘要与详情。@returns 返回列表后保留尚未提交的备案表单。 */
export function ServiceRow({ name, summary, vendor, warning, children, actions, nav, id, t }: {
  name: string; summary: string; vendor?: ConnectionVendorView | undefined; warning?: string | undefined
  children: ReactNode; actions?: ReactNode; nav: ServiceNavigation; id: string; t: Translate
}) {
  const open = nav.active === id
  const [visited, visit] = useState(open)
  const trigger = useRef<HTMLButtonElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const previous = useRef(open)
  useEffect(() => {
    if (open) { visit(true); if (!back.current?.parentElement?.contains(document.activeElement)) back.current?.focus() }
    else if (previous.current && !nav.active) trigger.current?.focus()
    previous.current = open
  }, [open, nav.active])
  return <div className={styles.service} hidden={!!nav.active && !open}>
    <div hidden={open}>
      <button ref={trigger} className={styles.serviceRow} type="button" aria-expanded={open} onClick={() => { nav.open(id) }}>
        <Mark name={name} vendor={vendor} />
        <span className={styles.serviceIdentity}><strong>{name}</strong><span>{summary}</span></span>
        {warning && <span className={styles.serviceWarning}>{warning}</span>}
        <IconChevronRightOutlineRegular aria-hidden="true" size={16} />
      </button>
    </div>
    {(open || visited) && <div hidden={!open}>
      <div className={styles.serviceDetails}>
        <button type="button" className={styles.back} ref={back} onClick={() => { nav.open(undefined) }}>
          <IconChevronRightOutlineRegular aria-hidden="true" size={14} />{t('generationNav')}
        </button>
        <div className={styles.detailHeader}>
          <Mark name={name} vendor={vendor} />
          <h1 className={styles.title} id={open ? 'hua-settings-models-title' : undefined}>{name}</h1>
          {actions}
        </div>
        {children}
      </div>
    </div>}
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

interface ServiceListProps extends ConnectionListProps {
  children: ReactNode
  nav: ServiceNavigation
  onStop: (items: ConnectionSettingsView[]) => void
  onRemove: (items: ConnectionSettingsView[]) => void
}

/** @param props 已保存的生成能力、备案支持和云端入口。
 * @returns 每个服务只显示一行。
 */
export function ServiceList({ children, nav, onStop, onRemove, ...props }: ServiceListProps) {
  const { connections, vendors } = props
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
  return <div className={nav.active ? styles.activeService : styles.services}>
    {Array.from(groups, ([id, items]) => {
      const first = items[0]
      return first && <SavedService key={id} first={first} items={items} reviewIds={reviewIds} nav={nav}
        onStop={onStop} onRemove={onRemove} {...props} />
    })}
    {children}
  </div>
}

function SavedService({ first, items, reviewIds, nav, onStop, onRemove, ...props }: Omit<ServiceListProps, 'children'> & {
  first: ConnectionSettingsView
  items: ConnectionSettingsView[]
  reviewIds: readonly string[]
}) {
  const { vendors, t, focusId, review, reviewRevision, vendorRevision } = props
  const vendor = vendors.find(item => item.id === first.vendor)
  const kinds = ['image', 'video', 'audio'] as const
  const summary = kinds.filter(kind => items.some(item => item.kind === kind)).map(kind => t(kindLocaleKey(kind)))
  if (items.some(item => reviewIds.includes(item.id))) summary.push(t('serviceReview'))
  const available = items.find(item => !pluginUnavailable(item, vendors))
  const busy = !!props.busyId || items.some(item => props.tests[item.id]?.status === 'testing')
  const toggle = useCallback(() => { onStop(items) }, [items, onStop])
  const remove = useCallback(() => { onRemove(items) }, [items, onRemove])
  const change = useCallback(() => { if (available) props.onManage(available) }, [available, props.onManage])
  const actions = <>
    {available && <Button disabled={busy} onClick={toggle}>
      {t(items.some(item => item.enabled) ? 'extDisable' : 'extEnable')}
    </Button>}
    <Button variant="danger" disabled={busy} onClick={remove}>{t('extRemove')}</Button>
  </>
  return <ServiceRow name={first.upstream} id={first.serviceId ?? first.id} vendor={vendor} summary={summary.join(' · ')}
    warning={attention(items, props)} actions={actions} nav={nav} t={t}>
    <div className={styles.services}>
      <div className={styles.capability}>
        <strong>{t('serviceKey')}</strong>
        <span>{first.maskedSecret ? keyTail(first.maskedSecret) : t(first.credentialConfigured ? 'reviewSaved' : 'credentialMissing')}</span>
        {available && <Button disabled={busy} onClick={change}>{t('serviceChange')}</Button>}
      </div>
    </div>
    <div className={styles.services}>
      {items.map(item => {
        const offer = vendor?.offers.find(value => value.kind === item.kind)
        const names = offer?.models.filter(model => !item.models.length || item.models.includes(model.id)).map(model => model.name)
        const models = names?.length ? names : item.models
        const status = attention([item], props)
        return <div className={styles.capability} key={item.id}>
          <strong>{t(kindLocaleKey(item.kind))}</strong>
          <span title={models.join(' · ')}>{models.length > 2
            ? t('serviceModels').replace('{name}', () => models[0] ?? '').replace('{count}', String(models.length))
            : models.join(' · ')}</span>
          {status ? <span className={styles.serviceWarning}>{status}</span>
            : <IconCheckOutlineRegular size={16} aria-label={t('reviewReady')} />}
        </div>
      })}
      {review && items.map(item => item.kind === 'video' && item.enabled && !pluginUnavailable(item, vendors)
        ? <MediaReview key={JSON.stringify([item.id, item.baseUrl, item.format, item.vendor, vendorRevision])}
          connection={item} revision={reviewRevision} actions={review} t={t} /> : null)}
    </div>
    <AdvancedSettings t={t} defaultOpen={items.some(item => item.id === focusId)}>
      <ConnectionList {...props} review={undefined} connections={items} />
    </AdvancedSettings>
  </ServiceRow>
}
