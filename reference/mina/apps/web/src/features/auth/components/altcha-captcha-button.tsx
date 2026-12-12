import { useCallback, useEffect, useRef, useState } from 'react'
import type {} from 'altcha/types/react'
import type { AuthConfig } from '@mina/contracts/modules/accounts'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@mina/ui/components/dialog'
import { useI18n, useMessages } from '../../../app/i18n-provider'
import { webEnv } from '../../../config/env'

let widgetModule: Promise<unknown> | undefined
function loadWidget() {
  widgetModule ??= import('altcha').then(() => import('altcha/i18n/zh-cn')).catch(error => { widgetModule = undefined; throw error })
  return widgetModule
}

export function AltchaCaptchaButton({ config, disabled, label, onVerified }: {
  config: Extract<NonNullable<AuthConfig['smsCaptcha']>, { provider: 'altcha' }>
  disabled: boolean; label: string; onVerified(token: string): void
}) {
  const m = useMessages()
  const { locale } = useI18n()
  const [open, setOpen] = useState(false)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const latest = useRef({ disabled, onVerified, open })
  latest.current = { disabled, onVerified, open }
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setFailed(false)
    void loadWidget().then(() => { if (!cancelled) setReady(true) }).catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [open, revision])
  // The dialog portal can mount after the parent's effects, especially on reopen.
  // Bind to each widget as it mounts so its non-bubbling event is always observed.
  const bindWidget = useCallback((element: HTMLElement | null) => {
    if (!element) return
    let consumed = false
    const verified = (event: Event) => {
      const payload = (event as CustomEvent<{ payload?: string }>).detail?.payload
      if (!payload || consumed || latest.current.disabled || !latest.current.open) return
      consumed = true
      setOpen(false)
      latest.current.onVerified(payload)
    }
    element.addEventListener('verified', verified)
    return () => element.removeEventListener('verified', verified)
  }, [])

  const challengeUrl = `${webEnv.apiBaseUrl === '/' ? '' : webEnv.apiBaseUrl}${config.challengeUrl}`
  return <>
    <Button disabled={disabled} onClick={() => { setRevision(v => v + 1); setOpen(true) }} type="button" variant="outline">{label}</Button>
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{m.auth_captcha_title()}</DialogTitle><DialogDescription>{m.auth_captcha_hint()}</DialogDescription></DialogHeader>
        {ready ? <div key={revision}><altcha-widget auto="onload" challenge={challengeUrl} language={locale === 'zh-Hans' ? 'zh-cn' : 'en'} ref={bindWidget} type="native" style={{ '--altcha-max-width': '100%', '--altcha-border-radius': '0.625rem' }} /></div>
          : <p className="text-sm text-muted-foreground" role="status">{m.auth_captcha_loading()}</p>}
        {failed ? <Button onClick={() => setRevision(v => v + 1)} type="button" variant="outline">{m.auth_captcha_retry()}</Button> : null}
      </DialogContent>
    </Dialog>
  </>
}
