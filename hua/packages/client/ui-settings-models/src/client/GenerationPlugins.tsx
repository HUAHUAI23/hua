/** 插件页的生成厂商：内置厂商按宿主清单启停，用户厂商插件在详情页用同样的行。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginEntryId, PluginInfo, ChangeResult } from '@deepseek-ai/dsh-api-remotes/client'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { VendorPluginView } from '@hua/connections/types'
import type { ReviewedVendor } from '@hua/media-review/types'
import { Button, Dialog } from '@hua/ui-kit/client'
import { VendorRow } from './VendorRow.tsx'
import type { VendorFocus } from './vendor-plugins-domain.ts'
import styles from './settings-models.module.css'

/** 内置厂商插件条目的 patch ID 前缀。 */
export const BUILT_IN_VENDOR_PREFIX = 'hua-generation-vendor-'

/** 插件清单里的本地化文字。 */
type LocalizedText = NonNullable<NonNullable<PluginInfo['meta']>['title']>

/** 厂商行读取的声明与跳转。 */
export interface VendorActions {
  readonly vendors: () => Promise<readonly VendorPluginView[]>
  /** 支持素材备案的插件厂商。 */
  readonly reviewers: () => Promise<readonly ReviewedVendor[]>
  /** 打开设置里的生成模型页。 */
  readonly open: (focus: VendorFocus) => void
  readonly subscribe: (refresh: () => void) => () => void
}

/** 同一份插件清单和持久化开关供桌面版与浏览器版使用。 */
export interface GenerationPluginActions extends VendorActions {
  readonly list: () => Promise<readonly PluginInfo[]>
  readonly change: (id: PluginEntryId, enabled: boolean) => Promise<ChangeResult['application']>
  /** 停用这些厂商会暂停的任务数。 */
  readonly pausedBy: (vendorIds: readonly string[]) => Promise<number>
  readonly resolveText: (text: LocalizedText) => string
}

type Props = PropsRuntime<'plugins.item'> & PropsLocale<'settings.huaModels'> & InjectFace<{ actions: GenerationPluginActions }>
type BundleProps = PropsRuntime<'plugins.detail.section'> & PropsLocale<'settings.huaModels'> & InjectFace<{ actions: VendorActions }>

/** 读取一份随订阅刷新的数据，只采用最后一次读取的结果。 */
function useLive<T>(load: () => Promise<T>, subscribe: VendorActions['subscribe']) {
  const [data, setData] = useState<T>()
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const refresh = useCallback(() => {
    const current = ++revision.current
    void load().then(result => {
      if (current === revision.current) setData(() => result)
    }, () => { if (current === revision.current) setFailed(true) })
  }, [load])
  useEffect(() => {
    const stop = subscribe(refresh)
    refresh()
    return () => { revision.current++; stop() }
  }, [refresh, subscribe])
  const retry = useCallback(() => { setFailed(false); refresh() }, [refresh])
  return { data, failed, refresh, retry, setFailed }
}

/** @param props 插件页提供的视图与宿主操作。
 * @returns 厂商卡片摘要，或每个厂商一行的启停列表。
 */
export function GenerationPlugins(props: Props) {
  if (props.view === 'summary') return props.t('generationPluginsHint')
  return <Providers actions={props.actions} t={props.t} />
}

interface PendingDisable {
  readonly id: PluginEntryId
  readonly name: string
  readonly tasks: number
}

function Providers({ actions, t }: Pick<Props, 'actions' | 't'>) {
  const load = useCallback(async () => {
    const [rows, vendors, reviewers] = await Promise.all([actions.list(), actions.vendors(), actions.reviewers()])
    return { rows, vendors, reviewers }
  }, [actions])
  const { data, failed, refresh, retry, setFailed } = useLive(load, actions.subscribe)
  const [busy, setBusy] = useState(false)
  const [restart, setRestart] = useState(false)
  const [pending, setPending] = useState<PendingDisable>()
  const apply = useCallback((id: PluginEntryId, enabled: boolean) => {
    setBusy(true)
    setFailed(false)
    void actions.change(id, enabled).then(result => {
      if (result === 'restart-required') setRestart(true)
      else if (result !== 'applied') setFailed(true)
    }, () => { setFailed(true) }).finally(() => { setBusy(false); refresh() })
  }, [actions, refresh, setFailed])
  /** 停用前先数进行中的任务，有任务时等确认。 */
  const change = useCallback((id: PluginEntryId, enabled: boolean, name: string, vendorIds: readonly string[]) => {
    if (enabled) { apply(id, true); return }
    setBusy(true)
    setFailed(false)
    void actions.pausedBy(vendorIds).then(tasks => {
      if (!tasks) { apply(id, false); return }
      setBusy(false)
      setPending({ id, name, tasks })
    }, () => { setBusy(false); setFailed(true) })
  }, [actions, apply, setFailed])
  const cancel = useCallback(() => { setPending(undefined) }, [])
  const confirm = useCallback(() => {
    if (!pending) return
    setPending(undefined)
    apply(pending.id, false)
  }, [apply, pending])
  return (
    <section className={styles.vendors} aria-label={t('generationPlugins')} aria-busy={busy}>
      {!data && !failed && <p role="status">{t('loading')}</p>}
      {!!data?.rows.length && <ul className={styles.vendorCard}>
        {data.rows.map(row => (
          <Provider
            key={row.entryId}
            row={row}
            vendors={data.vendors.filter(vendor => vendor.module === row.moduleName)}
            reviewers={data.reviewers}
            disabled={busy || failed || restart}
            change={change}
            actions={actions}
            t={t}
          />
        ))}
      </ul>}
      {restart && <p role="status">{t('generationPluginsRestart')}</p>}
      {failed && <div className={styles.inlineBanner} role="alert">
        <span>{t('generationPluginsFailed')}</span>
        <Button disabled={busy} onClick={retry}>{t('retry')}</Button>
      </div>}
      {pending && <Dialog
        size="sm"
        t={t}
        title={t('vendorDisableTitle').replace('{name}', () => pending.name)}
        description={t('vendorDisableTasks').replace('{count}', () => String(pending.tasks))}
        onClose={cancel}
        footer={<>
          <Button data-modal-autofocus="" onClick={cancel}>{t('kitCancel')}</Button>
          <Button onClick={confirm} variant="primary">{t('vendorDisable')}</Button>
        </>}
      />}
    </section>
  )
}

function Provider({ row, vendors, reviewers, disabled, change, actions, t }: {
  row: PluginInfo
  vendors: readonly VendorPluginView[]
  reviewers: readonly ReviewedVendor[]
  disabled: boolean
  change: (id: PluginEntryId, enabled: boolean, name: string, vendorIds: readonly string[]) => void
  actions: GenerationPluginActions
  t: Props['t']
}) {
  const { title, description, icon } = row.meta ?? {}
  // 插件带了本地化标题时用它；否则用厂商声明的名称。
  const name = typeof title === 'object' ? actions.resolveText(title)
    : vendors[0]?.name ?? (description === undefined ? row.moduleName : actions.resolveText(description))
  const toggle = useCallback((enabled: boolean) => {
    change(row.entryId, enabled, name, vendors.map(vendor => vendor.id))
  }, [change, name, row.entryId, vendors])
  return <VendorRow
    name={name}
    icon={vendors[0]?.icon ?? icon}
    vendors={vendors}
    reviewers={reviewers}
    enabled={row.enabled}
    toggle={<Switch checked={row.enabled} label={name} disabled={disabled} onChange={toggle} />}
    open={actions.open}
    t={t}
  />
}

/**
 * 用户厂商插件详情页上的厂商行。启停用页面顶部的插件开关。
 * @param props 详情页主体与宿主操作。
 * @returns 插件没有注册过厂商时为空。
 */
export function VendorBundleSection(props: BundleProps) {
  const { subject, actions, t } = props
  if (subject.kind !== 'bundle') return null
  const rows = subject.pkg.rows.filter(row => !row.rowId.startsWith(BUILT_IN_VENDOR_PREFIX))
  if (!rows.length) return null
  return <BundleVendors rows={rows} enabled={subject.pkg.enabled} actions={actions} t={t} />
}

function BundleVendors({ rows, enabled, actions, t }: {
  rows: readonly { readonly moduleName: string; readonly enabled: boolean }[]
  enabled: boolean
  actions: VendorActions
  t: Props['t']
}) {
  const load = useCallback(async () => {
    const [vendors, reviewers] = await Promise.all([actions.vendors(), actions.reviewers()])
    return { vendors, reviewers }
  }, [actions])
  const { data, failed, retry } = useLive(load, actions.subscribe)
  if (failed) return <div className={styles.inlineBanner} role="alert">
    <span>{t('vendorLoadFailed')}</span>
    <Button onClick={retry}>{t('retry')}</Button>
  </div>
  const listed = data?.vendors.flatMap(vendor => {
    const row = rows.find(item => item.moduleName === vendor.module)
    return row ? [{ vendor, enabled: enabled && row.enabled }] : []
  })
  if (!data || !listed?.length) return null
  return <section className={styles.vendors} aria-label={t('vendorSection')}>
    <h4 className={styles.sectionTitle}>{t('vendorSection')}</h4>
    <ul className={styles.vendorCard}>
      {listed.map(item => <VendorRow
        key={`${item.vendor.module}/${item.vendor.id}`}
        name={item.vendor.name}
        icon={item.vendor.icon}
        vendors={[item.vendor]}
        reviewers={data.reviewers}
        enabled={item.enabled}
        open={actions.open}
        t={t}
      />)}
    </ul>
  </section>
}
