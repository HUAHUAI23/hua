import { AltchaCaptchaButton } from './altcha-captcha-button'
import { useEffect, useId, useRef, useState } from 'react'
import type { AuthConfig } from '@mina/contracts/modules/accounts'
import { Button } from '@mina/ui/components/button'
import { useI18n, useMessages } from '../../../app/i18n-provider'

type CaptchaConfig = Extract<NonNullable<AuthConfig['smsCaptcha']>, { provider: 'aliyun' }>
interface CaptchaInstance { hide(): void }
interface CaptchaWindow extends Window {
  AliyunCaptchaConfig?: { region: 'cn' | 'sgp'; prefix: string }
  initAliyunCaptcha?: (options: {
    SceneId: string; mode: 'popup'; element: string; button: string; language: string
    success(token: string): void; getInstance(instance: CaptchaInstance): void
    onError(): void
  }) => void
}
let scriptPromise: Promise<void> | undefined

function loadCaptcha(config: CaptchaConfig): Promise<void> {
  const host = window as CaptchaWindow
  host.AliyunCaptchaConfig = { region: config.region, prefix: config.prefix }
  if (host.initAliyunCaptcha) return Promise.resolve()
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js'
      script.async = true
      const timeout = window.setTimeout(() => fail(), 15_000)
      const fail = () => {
        window.clearTimeout(timeout)
        script.remove()
        scriptPromise = undefined
        reject(new Error('CAPTCHA unavailable'))
      }
      script.onload = () => {
        window.clearTimeout(timeout)
        if (host.initAliyunCaptcha) resolve()
        else fail()
      }
      script.onerror = fail
      document.head.appendChild(script)
    })
  }
  return scriptPromise
}

/** V3 callback tokens go directly to the SMS endpoint for server verification. */
function AliyunCaptchaButton({ config, disabled, label, onVerified }: {
  config: CaptchaConfig; disabled: boolean; label: string; onVerified(token: string): void
}) {
  const m = useMessages()
  const { locale } = useI18n()
  const id = `sms-captcha-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`
  const [revision, setRevision] = useState(0)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const callback = useRef(onVerified)
  const blocked = useRef(disabled)
  useEffect(() => { callback.current = onVerified; blocked.current = disabled }, [onVerified, disabled])

  useEffect(() => {
    let disposed = false
    let completed = false
    let instance: CaptchaInstance | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    setReady(false)
    setFailed(false)
    void loadCaptcha(config).then(() => {
      if (disposed) return
      ;(window as CaptchaWindow).initAliyunCaptcha!({
        SceneId: config.sceneId, mode: 'popup', element: `#${id}-element`, button: `#${id}-button`,
        language: locale === 'zh-Hans' ? 'cn' : 'en',
        success: (token) => {
          if (disposed || completed || blocked.current) return
          completed = true
          setReady(false)
          callback.current(token)
          setRevision((value) => value + 1)
        },
        getInstance: (value) => {
          if (disposed) { value.hide(); return }
          instance = value
          timer = setTimeout(() => { if (!disposed) setReady(true) }, 2000)
        },
        onError: () => { if (!disposed) { setReady(false); setFailed(true) } },
      })
    }).catch(() => { if (!disposed) setFailed(true) })
    return () => { disposed = true; clearTimeout(timer); instance?.hide() }
  }, [config.sceneId, config.prefix, config.region, id, locale, revision])

  return <div className="grid gap-2">
    <div id={`${id}-element`} />
    <Button disabled={disabled || !ready} id={`${id}-button`} type="button" variant="outline">{label}</Button>
    {failed ? <button className="text-xs text-destructive" onClick={() => setRevision((value) => value + 1)} type="button">{m.auth_captcha_retry()}</button> : null}
  </div>
}

export function SmsCaptchaButton(props: { config: NonNullable<AuthConfig['smsCaptcha']>; disabled: boolean; label: string; onVerified(token: string): void }) {
  return props.config.provider === 'altcha'
    ? <AltchaCaptchaButton {...props} config={props.config} />
    : <AliyunCaptchaButton {...props} config={props.config} />
}
