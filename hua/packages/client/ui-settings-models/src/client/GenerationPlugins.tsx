/** 插件页按宿主清单展示内置厂商。停用时模型和连接目录已不含该厂商。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginEntryId, PluginInfo, ChangeResult } from '@deepseek-ai/dsh-api-remotes/client'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button } from '@hua/ui-kit/client'
import styles from './settings-models.module.css'

/** 同一份插件清单和持久化开关供桌面版与浏览器版使用。 */
export interface GenerationPluginActions {
  list(): Promise<readonly PluginInfo[]>
  change(id: PluginEntryId, enabled: boolean): Promise<ChangeResult['application']>
  subscribe(refresh: () => void): () => void
}

type Props = PropsRuntime<'plugins.item'> & PropsLocale<'settings.huaModels'> & InjectFace<{ actions: GenerationPluginActions }>

/** @param props 插件页提供的视图与宿主操作。
 * @returns 厂商卡片摘要或独立的启停开关。
 */
export function GenerationPlugins(props: Props) {
  if (props.view === 'summary') return props.t('generationPluginsHint')
  return <Providers actions={props.actions} t={props.t} />
}

function Providers({ actions, t }: Pick<Props, 'actions' | 't'>) {
  const [rows, setRows] = useState<readonly PluginInfo[]>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [restart, setRestart] = useState(false)
  const revision = useRef(0)
  const refresh = useCallback(() => {
    const current = ++revision.current
    void actions.list().then(result => {
      if (current === revision.current) setRows(result)
    }, () => { if (current === revision.current) setFailed(true) })
  }, [actions])
  useEffect(() => {
    const stop = actions.subscribe(refresh)
    refresh()
    return () => { revision.current++; stop() }
  }, [actions, refresh])
  const retry = useCallback(() => { setFailed(false); refresh() }, [refresh])
  const change = useCallback((id: PluginEntryId, enabled: boolean) => {
    setBusy(true)
    setFailed(false)
    void actions.change(id, enabled).then(result => {
      if (result === 'restart-required') setRestart(true)
      else if (result !== 'applied') setFailed(true)
    }, () => { setFailed(true) }).finally(() => { setBusy(false); refresh() })
  }, [actions, refresh])
  return (
    <section className={styles.section} aria-label={t('generationPlugins')} aria-busy={busy}>
      {!rows && !failed && <p role="status">{t('loading')}</p>}
      {rows?.map(row => (
        <Provider key={row.entryId} row={row} disabled={busy || failed || restart} change={change} />
      ))}
      {restart && <p role="status">{t('generationPluginsRestart')}</p>}
      {failed && <div className={styles.inlineBanner} role="alert">
        <span>{t('generationPluginsFailed')}</span>
        <Button disabled={busy} onClick={retry}>{t('retry')}</Button>
      </div>}
    </section>
  )
}

function Provider({ row, disabled, change }: {
  row: PluginInfo
  disabled: boolean
  change: (id: PluginEntryId, enabled: boolean) => void
}) {
  const description = row.meta?.description
  const label = (typeof description === 'string' ? description : description?.en) || row.moduleName
  const toggle = useCallback((enabled: boolean) => { change(row.entryId, enabled) }, [change, row.entryId])
  return <div className={styles.pageHeader}>
    <span>{label}</span>
    <Switch checked={row.enabled} label={label} disabled={disabled} onChange={toggle} />
  </div>
}
