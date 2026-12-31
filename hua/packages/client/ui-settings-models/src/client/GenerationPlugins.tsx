/** 插件页的生成厂商：内置厂商按宿主清单启停，用户厂商插件在详情页用同样的行。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginEntryId, PluginInfo, ChangeResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { PluginPackageRef, PluginRowRef } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { VendorPluginView } from '@hua/connections/types'
import type { ReviewedVendor } from '@hua/media-review/types'
import { Button } from '@hua/ui-kit/client'
import { VendorRow } from './VendorRow.tsx'
import type { VendorFocus } from './vendor-plugins-domain.ts'
import styles from './settings-models.module.css'

/** 内置厂商插件条目的 patch ID 前缀。 */
export const BUILT_IN_VENDOR_PREFIX = 'hua-generation-vendor-'

/** 插件清单里的本地化文字。 */
type LocalizedText = NonNullable<NonNullable<PluginInfo['meta']>['title']>

/** 厂商行读取的声明、跳转与停用确认。 */
export interface VendorActions {
  readonly vendors: () => Promise<readonly VendorPluginView[]>
  /** 支持素材备案的插件厂商。 */
  readonly reviewers: () => Promise<readonly ReviewedVendor[]>
  /** 打开设置里的生成模型页。 */
  readonly open: (focus: VendorFocus) => void
  readonly subscribe: (refresh: () => void) => () => void
  /** 停用前确认受影响的任务；false 时保持启用。 */
  readonly confirmStop: (modules: readonly string[], name?: string) => Promise<boolean>
}

/** 同一份插件清单和持久化开关供桌面版与浏览器版使用。 */
export interface GenerationPluginActions extends VendorActions {
  readonly list: () => Promise<readonly PluginInfo[]>
  readonly change: (id: PluginEntryId, enabled: boolean) => Promise<ChangeResult['application']>
  readonly resolveText: (text: LocalizedText) => string
}

/** 用户插件详情页按整包和组件启停。 */
export interface VendorBundleActions extends VendorActions {
  readonly switchRow: (bundle: PluginPackageRef, row: PluginRowRef, enabled: boolean) => Promise<ChangeResult['application']>
}

type Props = PropsRuntime<'plugins.item'> & PropsLocale<'settings.huaModels'> & InjectFace<{ actions: GenerationPluginActions }>
type BundleProps = PropsRuntime<'plugins.detail.section'> & PropsLocale<'settings.huaModels'> & InjectFace<{ actions: VendorBundleActions }>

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

/** 厂商开关：停用先确认，结果决定是否提示重启或失败。 */
function useVendorSwitch(actions: VendorActions, refresh: () => void, setFailed: (failed: boolean) => void) {
  const [busy, setBusy] = useState(false)
  const [restart, setRestart] = useState(false)
  const run = useCallback(async (
    enabled: boolean, modules: readonly string[], name: string | undefined, apply: () => Promise<ChangeResult['application']>,
  ) => {
    setBusy(true)
    setFailed(false)
    try {
      if (!enabled && !await actions.confirmStop(modules, name)) return false
      const result = await apply()
      if (result === 'restart-required') setRestart(true)
      else if (result !== 'applied') setFailed(true)
      return result === 'applied'
    } catch (_switchFailure) {
      // 读取、计数或启停失败时保持原状，由调用处显示重试。
      setFailed(true)
      return false
    } finally {
      setBusy(false)
      refresh()
    }
  }, [actions, refresh, setFailed])
  return { busy, restart, run }
}

type VendorSwitch = ReturnType<typeof useVendorSwitch>

/** @param props 插件页提供的视图与宿主操作。
 * @returns 厂商卡片摘要，或每个厂商一行的启停列表。
 */
export function GenerationPlugins(props: Props) {
  if (props.view === 'summary') return props.t('generationPluginsHint')
  return <Providers actions={props.actions} t={props.t} />
}

function Providers({ actions, t }: Pick<Props, 'actions' | 't'>) {
  const load = useCallback(async () => {
    const [rows, vendors, reviewers] = await Promise.all([actions.list(), actions.vendors(), actions.reviewers()])
    return { rows, vendors, reviewers }
  }, [actions])
  const { data, failed, refresh, retry, setFailed } = useLive(load, actions.subscribe)
  const { busy, restart, run } = useVendorSwitch(actions, refresh, setFailed)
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
            run={run}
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
    </section>
  )
}

function Provider({ row, vendors, reviewers, disabled, run, actions, t }: {
  row: PluginInfo
  vendors: readonly VendorPluginView[]
  reviewers: readonly ReviewedVendor[]
  disabled: boolean
  run: VendorSwitch['run']
  actions: GenerationPluginActions
  t: Props['t']
}) {
  const { title, description, icon } = row.meta ?? {}
  // 插件带了本地化标题时用它；否则用厂商声明的名称。
  const name = typeof title === 'object' ? actions.resolveText(title)
    : vendors[0]?.name ?? (description === undefined ? row.moduleName : actions.resolveText(description))
  const change = useCallback(
    (enabled: boolean) => run(enabled, [row.moduleName], name, () => actions.change(row.entryId, enabled)),
    [actions, name, row.entryId, row.moduleName, run],
  )
  const toggle = useCallback((enabled: boolean) => { void change(enabled) }, [change])
  const enable = useCallback((focus: VendorFocus) => {
    void change(true).then(applied => { if (applied) actions.open(focus) })
  }, [actions, change])
  return <VendorRow
    name={name}
    icon={vendors[0]?.icon ?? icon}
    vendors={vendors}
    reviewers={reviewers}
    enabled={row.enabled}
    toggle={<Switch checked={row.enabled} label={name} disabled={disabled} onChange={toggle} />}
    open={actions.open}
    enable={enable}
    busy={disabled}
    t={t}
  />
}

/**
 * 用户厂商插件详情页上的厂商行，每行启停注册它的插件组件。
 * @param props 详情页主体与宿主操作。
 * @returns 插件没有注册过厂商时为空。
 */
export function VendorBundleSection(props: BundleProps) {
  const { subject, actions, t } = props
  if (subject.kind !== 'bundle') return null
  const rows = subject.pkg.rows.filter(row => !row.rowId.startsWith(BUILT_IN_VENDOR_PREFIX))
  if (!rows.length) return null
  return <BundleVendors bundle={subject.pkg} rows={rows} actions={actions} t={t} />
}

function BundleVendors({ bundle, rows, actions, t }: {
  bundle: PluginPackageRef
  rows: readonly PluginRowRef[]
  actions: VendorBundleActions
  t: Props['t']
}) {
  const load = useCallback(async () => {
    const [vendors, reviewers] = await Promise.all([actions.vendors(), actions.reviewers()])
    return { vendors, reviewers }
  }, [actions])
  const { data, failed, refresh, retry } = useLive(load, actions.subscribe)
  const [switchFailed, setSwitchFailed] = useState(false)
  const { busy, restart, run } = useVendorSwitch(actions, refresh, setSwitchFailed)
  const retrySwitch = useCallback(() => { setSwitchFailed(false); refresh() }, [refresh])
  if (failed) return <div className={styles.inlineBanner} role="alert">
    <span>{t('vendorLoadFailed')}</span>
    <Button onClick={retry}>{t('retry')}</Button>
  </div>
  const listed = data?.vendors.flatMap(vendor => {
    const row = rows.find(item => item.moduleName === vendor.module)
    return row ? [{ vendor, row }] : []
  })
  if (!data || !listed?.length) return null
  return <section className={styles.vendors} aria-label={t('vendorSection')} aria-busy={busy}>
    <h4 className={styles.sectionTitle}>{t('vendorSection')}</h4>
    <ul className={styles.vendorCard}>
      {listed.map(item => <BundleVendor
        key={`${item.vendor.module}/${item.vendor.id}`}
        vendor={item.vendor}
        bundle={bundle}
        row={item.row}
        reviewers={data.reviewers}
        disabled={busy || switchFailed || restart}
        run={run}
        actions={actions}
        t={t}
      />)}
    </ul>
    {restart && <p role="status">{t('generationPluginsRestart')}</p>}
    {switchFailed && <div className={styles.inlineBanner} role="alert">
      <span>{t('generationPluginsFailed')}</span>
      <Button disabled={busy} onClick={retrySwitch}>{t('retry')}</Button>
    </div>}
  </section>
}

function BundleVendor({ vendor, bundle, row, reviewers, disabled, run, actions, t }: {
  vendor: VendorPluginView
  bundle: PluginPackageRef
  row: PluginRowRef
  reviewers: readonly ReviewedVendor[]
  disabled: boolean
  run: VendorSwitch['run']
  actions: VendorBundleActions
  t: Props['t']
}) {
  const enabled = bundle.enabled && row.enabled
  const change = useCallback(
    (next: boolean) => run(next, [row.moduleName], undefined, () => actions.switchRow(bundle, row, next)),
    [actions, bundle, row, run],
  )
  const toggle = useCallback((next: boolean) => { void change(next) }, [change])
  const enable = useCallback((focus: VendorFocus) => {
    void change(true).then(applied => { if (applied) actions.open(focus) })
  }, [actions, change])
  return <VendorRow
    name={vendor.name}
    icon={vendor.icon}
    vendors={[vendor]}
    reviewers={reviewers}
    enabled={enabled}
    toggle={<Switch checked={enabled} label={vendor.name} disabled={disabled} onChange={toggle} />}
    open={actions.open}
    enable={enable}
    busy={disabled}
    t={t}
  />
}
