import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTheme } from 'next-themes'
import { X } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@mina/ui/components/dialog'

import { useLocation, useNavigate } from '@tanstack/react-router'
import { useI18n } from '../../../app/i18n-provider'
import { apiPath } from '../../../lib/media-url'
import { useAuth } from '../../auth/components/auth-provider'
import { getWorkspacePromotions, workspacePromotionKeys } from '../api/workspace-promotions.client'
import { cooldownMs, isWorkspacePromotionPath } from '../domain/visibility'
import { WorkspacePromotionBanner } from './workspace-promotion-banner'
import { posterCloseClass, WorkspacePromotionPoster } from './workspace-promotion-poster'

const STORAGE_PREFIX = 'mina.workspace-promotion'
const readDeadline = (key: string): number => {
  try { return Number(window.localStorage.getItem(key) ?? 0) || 0 } catch { return 0 }
}
const writeDeadline = (key: string, deadline: number): void => {
  try { window.localStorage.setItem(key, String(deadline)) } catch { /* Browser storage is a convenience, not a requirement. */ }
}

export function WorkspacePromotionsLayer() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { messages: m, locale } = useI18n()
  const { user, isAuthenticated } = useAuth()
  const { resolvedTheme } = useTheme()
  const eligible = isAuthenticated && isWorkspacePromotionPath(pathname)
  const query = useQuery({ queryKey: workspacePromotionKeys.public(), queryFn: getWorkspacePromotions, enabled: eligible, staleTime: 60_000 })
  const [modalOpen, setModalOpen] = useState(false)
  const [modalKey, setModalKey] = useState<string>()
  const [bannerDismissed, setBannerDismissed] = useState(false)

  const identity = user?.id ?? 'anonymous'
  const revision = query.data?.revision ?? 0
  const modal = query.data?.modal ?? null
  const banner = query.data?.banner ?? null
  const destination = (value: 'membership' | 'credit_top_up') => value === 'membership' ? '/account/membership' : '/account/billing'
  const localizedLabel = (copy: { labelZhHans: string; labelEn: string }) => locale === 'zh-Hans' ? copy.labelZhHans : copy.labelEn
  const modalStorageKey = `${STORAGE_PREFIX}:modal:${identity}:${revision}`
  const bannerStorageKey = `${STORAGE_PREFIX}:banner:${identity}:${revision}`

  useEffect(() => {
    if (!eligible || !modal) { setModalOpen(false); return }
    if (modalOpen) return
    const dismissedUntil = readDeadline(modalStorageKey)
    const show = () => {
      setModalKey(modalStorageKey)
      setModalOpen(true)
    }
    if (dismissedUntil <= Date.now()) { show(); return }
    const timer = window.setTimeout(show, dismissedUntil - Date.now())
    return () => window.clearTimeout(timer)
  }, [eligible, modal, modalOpen, modalStorageKey])
  useEffect(() => {
    if (!eligible || !banner) { setBannerDismissed(false); return }
    const dismissedUntil = readDeadline(bannerStorageKey)
    if (dismissedUntil <= Date.now()) { setBannerDismissed(false); return }
    setBannerDismissed(true)
    const timer = window.setTimeout(() => setBannerDismissed(false), dismissedUntil - Date.now())
    return () => window.clearTimeout(timer)
  }, [eligible, banner, bannerStorageKey, bannerDismissed])

  const dismissModal = () => {
    if (!modal || !modalKey) return
    writeDeadline(modalKey, Date.now() + cooldownMs(modal.cooldown))
    setModalOpen(false)
  }
  const dismissBanner = () => {
    if (!banner) return
    writeDeadline(bannerStorageKey, Date.now() + cooldownMs(banner.cooldown))
    setBannerDismissed(true)
  }
  const go = (target: 'membership' | 'credit_top_up') => {
    dismissModal()
    void navigate({ href: destination(target) })
  }
  const goFromBanner = (target: 'membership' | 'credit_top_up') => {
    dismissBanner()
    void navigate({ href: destination(target) })
  }

  if (!eligible || query.isPending || query.isError) return null

  return <>
    {banner && !bannerDismissed ? <div className="pointer-events-none fixed inset-x-2 top-2 z-40 flex justify-center sm:inset-x-auto sm:right-5 sm:top-4">
      <WorkspacePromotionBanner label={localizedLabel(banner.copy)} onAction={() => goFromBanner(banner.destination)} onDismiss={dismissBanner} closeLabel={m.workspace_promo_close()} />
    </div> : null}
    {modal ? <Dialog open={modalOpen} onOpenChange={open => { if (!open) dismissModal() }}>
      <DialogContent aria-describedby="workspace-promotion-description" showCloseButton={false}
        // Focus the frame rather than the action, so a campaign never opens with its button already ringed.
        onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus() }}
        className="mina-promo-poster w-[min(42rem,calc(100vw-2rem),calc((88dvh-2.25rem)*4/3+0.75rem))] max-w-none gap-0 rounded-none border-0 bg-transparent p-0 shadow-none sm:max-w-none">
        <DialogTitle className="sr-only">{m.workspace_promo_modal_user_title()}</DialogTitle>
        <DialogDescription id="workspace-promotion-description" className="sr-only">{m.workspace_promo_modal_user_description()}</DialogDescription>
        <WorkspacePromotionPoster imageUrl={apiPath(resolvedTheme === 'dark' ? modal.imageUrls.dark : modal.imageUrls.light)}
          label={localizedLabel(modal.copy)} onAction={() => go(modal.destination)}
          close={<DialogClose className={posterCloseClass} aria-label={m.workspace_promo_close()} title={m.workspace_promo_close()}><X aria-hidden="true" className="size-4" /></DialogClose>} />
      </DialogContent>
    </Dialog> : null}
  </>
}
