import { useEffect, useRef } from 'react'
import { RotateCw, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@mina/ui/components/button'

import { useMessages } from './i18n-provider'
import { hasChunkLoadFailure, subscribeChunkLoadFailure } from './chunk-recovery'

const toastId = 'mina-app-update'
const checkIntervalMs = 2 * 60_000
const remindAfterMs = 15 * 60_000

/** A persistent snackbar; checking versions never refreshes the page or clears drafts. */
export function AppUpdateNotifier() {
  const m = useMessages()
  const deferred = useRef<{ version: string; until: number } | undefined>(undefined)

  useEffect(() => {
    let disposed = false, checking = false
    let shown: string | undefined, latest: string | undefined

    const show = (version: string) => {
      if (disposed || shown === version || (deferred.current?.version === version && deferred.current.until > Date.now())) return
      shown = version
      const update = version !== 'chunk-failed'
      toast.custom(() => <section key={version} aria-label={m.app_update_notice()} role="status"
        className="mina-update-card w-full min-w-0 sm:w-[22rem] rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-floating">
        <div className="flex min-w-0 items-start gap-3">
          {update
            // Two plates: the running version behind, the new one settling onto it in ink, cut from it by a ring
            // in the card's colour. Its arrow then rises and docks under the bar.
            ? <span aria-hidden="true" className="relative mr-1 mt-1 size-9 shrink-0">
              <span className="absolute inset-0 translate-x-1 -translate-y-1 rounded-xl bg-foreground/15" />
              <span className="mina-update-plate relative grid size-full place-items-center rounded-xl bg-foreground text-background shadow-[0_0_0_2px_var(--popover)]">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="size-4">
                  <path d="M3.5 2.75h9" />
                  <g className="mina-update-arrow"><path d="M8 13.25v-7.5" /><path d="m4.75 9 3.25-3.25L11.25 9" /></g>
                </svg>
              </span>
            </span>
            : <span aria-hidden="true" className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-foreground-secondary">
              <TriangleAlert className="size-4" />
            </span>}
          <div className="min-w-0 flex-1 pt-1">
            <p className="m-0 text-sm font-semibold leading-5 tracking-tight">{update ? m.app_update_ready() : m.app_update_load_failed()}</p>
            <p className="m-0 mt-0.5 text-caption leading-5 text-foreground-secondary">{update ? m.app_update_description() : m.app_update_load_failed_description()}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
          <Button variant="ghost" className="text-caption text-muted-foreground hover:text-foreground" onClick={() => {
            deferred.current = { version, until: Date.now() + remindAfterMs }
            shown = undefined
            toast.dismiss(toastId)
          }}>{m.app_update_later()}</Button>
          <Button className="group/refresh gap-1.5 pl-2.5 text-caption" onClick={() => window.location.reload()}>
            <RotateCw aria-hidden="true" className="size-3.5 transition-transform duration-500 ease-out group-hover/refresh:rotate-180" />
            {update ? m.app_update_refresh() : m.app_update_retry()}
          </Button>
        </div>
      </section>, {
        id: toastId,
        className: 'mina-update-toast',
        duration: Infinity,
        dismissible: false,
        position: 'bottom-right',
        unstyled: true,
      })
    }

    if (import.meta.env.DEV) {
      let previewCount = 0
      // `detail: 'chunk-failed'` previews the load-failure notice instead.
      const preview = (event?: Event) => {
        shown = undefined
        deferred.current = undefined
        // Remount the card to replay its entrance without stacking notifications.
        show(event instanceof CustomEvent && event.detail === 'chunk-failed' ? 'chunk-failed' : `development-preview-${++previewCount}`)
      }
      window.addEventListener('mina:preview-app-update', preview)
      // Let StrictMode's setup/cleanup pass finish before displaying a toast.
      const initialPreview = new URLSearchParams(window.location.search).get('previewUpdate') === '1'
        ? window.setTimeout(() => preview(), 0) : undefined
      return () => {
        disposed = true
        window.clearTimeout(initialPreview)
        window.removeEventListener('mina:preview-app-update', preview)
        if (shown) toast.dismiss(toastId)
      }
    }

    const check = async () => {
      if (disposed || checking || document.visibilityState !== 'visible' || !navigator.onLine) return
      checking = true
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}version.json`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return
        const data: unknown = await response.json()
        if (!data || typeof data !== 'object' || !('version' in data) || typeof data.version !== 'string'
          || !/^[a-zA-Z0-9._-]{1,100}$/.test(data.version) || data.version === __MINA_WEB_VERSION__) return
        latest = data.version
        show(latest)
      } catch {
        // An offline tab, an old deployment without this file, or a failed check is not an update.
      } finally { checking = false }
    }
    const checkOnReturn = () => { void check() }
    const onChunkFailure = () => { show(latest ?? 'chunk-failed'); void check() }
    const unsubscribe = subscribeChunkLoadFailure(onChunkFailure)
    if (hasChunkLoadFailure()) onChunkFailure()
    void check()
    const timer = window.setInterval(() => {
      void check()
      if (hasChunkLoadFailure() && !latest) show('chunk-failed')
    }, checkIntervalMs)
    window.addEventListener('focus', checkOnReturn)
    window.addEventListener('online', checkOnReturn)
    document.addEventListener('visibilitychange', checkOnReturn)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', checkOnReturn)
      window.removeEventListener('online', checkOnReturn)
      document.removeEventListener('visibilitychange', checkOnReturn)
      unsubscribe()
      toast.dismiss(toastId)
    }
  }, [m])

  return null
}
