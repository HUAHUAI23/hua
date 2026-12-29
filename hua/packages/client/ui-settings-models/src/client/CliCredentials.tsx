/** 桌面版命令行的系统授权。浏览器和旧版桌面壳不提供此入口。 */
import { useCallback, useEffect, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Permission = 'enabled' | 'disabled' | 'unavailable'
interface Bridge {
  get(): Promise<Permission>
  set(enabled: boolean): Promise<Permission>
}

/**
 * @param props - 当前语言的模型设置文案。
 * @returns 只显示主进程已确认的状态。钥匙串不可用时仍能撤销已有授权。
 */
export function CliCredentials({ t }: { t: (key: ModelsSettingsLocaleKey) => string }) {
  const desktop = (globalThis as typeof globalThis & { dshDesktop?: { cliCredentials?: Bridge } }).dshDesktop
  const bridge = desktop?.cliCredentials
  const [permission, setPermission] = useState<Permission>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!bridge) return
    let current = true
    void bridge.get().then(
      result => { if (current) setPermission(result) },
      () => { if (current) setPermission('unavailable') },
    )
    return () => { current = false }
  }, [bridge])

  const request = useCallback((enabled?: boolean): void => {
    if (busy || !bridge) return
    setBusy(true)
    const operation = enabled === undefined ? bridge.get() : bridge.set(enabled)
    void operation.then(setPermission, () => { setPermission('unavailable') }).finally(() => { setBusy(false) })
  }, [bridge, busy])
  const retry = useCallback(() => { request() }, [request])
  const revoke = useCallback(() => { request(false) }, [request])
  if (!bridge) return null
  return (
    <section className={styles.section} aria-labelledby="hua-cli-credentials-title" aria-busy={busy || !permission}>
      <div className={styles.pageHeader}>
        <h2 className={styles.sectionTitle} id="hua-cli-credentials-title">{t('cliCredentials')}</h2>
        {permission !== 'unavailable' && <Switch
          checked={permission === 'enabled'}
          disabled={busy || !permission}
          label={t('cliCredentials')}
          describedBy="hua-cli-credentials-risk"
          onChange={request}
        />}
      </div>
      <p className={styles.listIntro} id="hua-cli-credentials-risk">{t('cliCredentialsRisk')}</p>
      {permission === 'unavailable' && <div className={styles.inlineBanner} role="alert">
        <span>{t('cliCredentialsError')}</span>
        <Button disabled={busy} onClick={retry}>{t('retry')}</Button>
        <Button disabled={busy} onClick={revoke}>{t('cliCredentialsRevoke')}</Button>
      </div>}
    </section>
  )
}
