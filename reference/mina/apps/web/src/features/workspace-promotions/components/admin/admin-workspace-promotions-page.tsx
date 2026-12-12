import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  WorkspacePromotionCooldown,
  WorkspacePromotionDestination,
  WorkspacePromotionCrop,
  WorkspacePromotionTheme,
  WorkspacePromotionsConfig,
  SaveWorkspacePromotionsConfig,
} from '@mina/contracts/modules/workspace-promotions'
import { formatDateTime } from '@mina/i18n'
import { Image, ImagePlus, Loader2, Moon, PanelTop, RotateCcw, Sun, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useTheme } from 'next-themes'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'
import {
  getAdminWorkspacePromotions,
  getWorkspacePromotionSource,
  saveAdminWorkspacePromotions,
  uploadWorkspacePromotionImage,
  workspacePromotionImageUrl,
  workspacePromotionKeys,
} from '../../api/workspace-promotions.client'
import { PromotionCropDialog, type PromotionCropResult } from './promotion-crop-dialog'
import { WorkspacePromotionBanner } from '../workspace-promotion-banner'
import { posterCloseClass, WorkspacePromotionPoster } from '../workspace-promotion-poster'

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']

interface PendingImage {
  crop: WorkspacePromotionCrop
  output: Blob
  previewUrl: string
  newSource?: File
}

type PendingImages = Partial<Record<WorkspacePromotionTheme, PendingImage>>
interface CropSession { theme: WorkspacePromotionTheme; source: Blob; initial?: WorkspacePromotionCrop; original?: File }
const promotionThemes: WorkspacePromotionTheme[] = ['light', 'dark']

const pastedImage = (data: DataTransfer | null): File | undefined => {
  const item = [...(data?.items ?? [])].find(entry => entry.kind === 'file' && entry.type.startsWith('image/'))
  const file = item?.getAsFile()
  return file ? new File([file], file.name || `promotion.${file.type.split('/')[1] ?? 'png'}`, { type: file.type }) : undefined
}

const cooldownValues: WorkspacePromotionCooldown[] = ['3h', '6h', '1d']
const destinations: WorkspacePromotionDestination[] = ['membership', 'credit_top_up']
const hasAnyConfiguredImage = (images: WorkspacePromotionsConfig['modal']['images']): boolean => Boolean(images.light || images.dark)

export function AdminWorkspacePromotionsPage() {
  const { messages: m, locale } = useI18n()
  const allowed = useAdminAccess().operate
  const queryClient = useQueryClient()
  const view = useQuery({ queryKey: workspacePromotionKeys.admin(), queryFn: getAdminWorkspacePromotions, enabled: allowed })
  const [config, setConfig] = useState<WorkspacePromotionsConfig>()
  const [placement, setPlacement] = useState<'modal' | 'banner'>('modal')
  const [pendingImages, setPendingImages] = useState<PendingImages>({})
  const [cropSession, setCropSession] = useState<CropSession>()
  const [dragging, setDragging] = useState(false)
  const [loadingSource, setLoadingSource] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const activeThemeRef = useRef<WorkspacePromotionTheme>('light')
  const pendingImagesRef = useRef<PendingImages>({})

  useEffect(() => { if (view.data) setConfig(structuredClone(view.data.config)) }, [view.data])
  useEffect(() => () => { for (const image of Object.values(pendingImagesRef.current)) if (image) URL.revokeObjectURL(image.previewUrl) }, [])

  const setPendingImage = (theme: WorkspacePromotionTheme, image: PendingImage | undefined) => {
    const previous = pendingImagesRef.current[theme]
    if (previous) URL.revokeObjectURL(previous.previewUrl)
    const next = { ...pendingImagesRef.current }
    if (image) next[theme] = image
    else delete next[theme]
    pendingImagesRef.current = next
    setPendingImages(next)
  }
  const hasAnyImage = Boolean(config?.modal.images.light || config?.modal.images.dark || Object.keys(pendingImages).length)
  const openFilePicker = (theme: WorkspacePromotionTheme) => { activeThemeRef.current = theme; fileRef.current?.click() }
  const choose = (file: File, theme: WorkspacePromotionTheme) => {
    if (!ACCEPTED_TYPES.includes(file.type)) { toast.error(m.workspace_promo_unsupported_image()); return }
    activeThemeRef.current = theme
    const initial = config?.modal.images[theme]?.crop
    setCropSession({ theme, source: file, original: file, ...(initial ? { initial } : {}) })
  }
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const file = pastedImage(event.clipboardData)
      if (!file || cropSession || !config) return
      event.preventDefault()
      choose(file, activeThemeRef.current)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  const save = useMutation({
    mutationFn: async () => {
      const current = config!
      const images: SaveWorkspacePromotionsConfig['modal']['images'] = { light: null, dark: null }
      for (const theme of promotionThemes) {
        const existing = current.modal.images[theme]
        const pending = pendingImages[theme]
        if (pending) {
          const sourceMediaObjectId = pending.newSource
            ? await uploadWorkspacePromotionImage(pending.newSource, `workspace-promotion-${theme}-source`)
            : existing?.source.mediaObjectId
          if (!sourceMediaObjectId) throw new Error(m.workspace_promo_image_required())
          images[theme] = {
            outputMediaObjectId: await uploadWorkspacePromotionImage(pending.output, `workspace-promotion-${theme}.webp`),
            sourceMediaObjectId,
            crop: pending.crop,
          }
        } else if (existing) {
          images[theme] = {
            outputMediaObjectId: existing.output.mediaObjectId,
            sourceMediaObjectId: existing.source.mediaObjectId,
            crop: existing.crop,
          }
        }
      }
      const modal = {
        enabled: current.modal.enabled,
        destination: current.modal.destination,
        cooldown: current.modal.cooldown,
        copy: current.modal.copy,
      }
      return saveAdminWorkspacePromotions({ modal: { ...modal, images }, banner: current.banner, expectedRevision: view.data!.revision })
    },
    onSuccess: next => {
      queryClient.setQueryData(workspacePromotionKeys.admin(), next)
      queryClient.setQueryData(workspacePromotionKeys.public(), {
        revision: next.revision,
        modal: next.config.modal.enabled && hasAnyConfiguredImage(next.config.modal.images) ? {
          enabled: true as const,
          destination: next.config.modal.destination,
          cooldown: next.config.modal.cooldown,
          copy: next.config.modal.copy,
          imageUrls: {
            light: next.imageUrls.light ?? next.imageUrls.dark!,
            dark: next.imageUrls.dark ?? next.imageUrls.light!,
          },
        } : null,
        banner: next.config.banner.enabled ? {
          enabled: true as const,
          destination: next.config.banner.destination,
          cooldown: next.config.banner.cooldown,
          copy: next.config.banner.copy,
        } : null,
      })
      setConfig(structuredClone(next.config))
      for (const theme of promotionThemes) setPendingImage(theme, undefined)
      toast.success(m.workspace_promo_saved())
    },
    onError: error => {
      toast.error(getErrorMessage(error))
      if (error instanceof ApiClientError && error.code === 'SYSTEM_SETTINGS_CONFLICT') void queryClient.invalidateQueries({ queryKey: workspacePromotionKeys.admin() })
    },
  })

  const dirty = Boolean(config && view.data && (Object.keys(pendingImages).length || JSON.stringify(config) !== JSON.stringify(view.data.config)))
  const updateModal = (patch: Partial<WorkspacePromotionsConfig['modal']>) => setConfig(current => current ? { ...current, modal: { ...current.modal, ...patch } } : current)
  const updateBanner = (patch: Partial<WorkspacePromotionsConfig['banner']>) => setConfig(current => current ? { ...current, banner: { ...current.banner, ...patch } } : current)
  const reset = () => { if (view.data) setConfig(structuredClone(view.data.config)); for (const theme of promotionThemes) setPendingImage(theme, undefined) }

  const recrop = async (theme: WorkspacePromotionTheme) => {
    const pending = pendingImages[theme]
    const existing = config?.modal.images[theme]
    if (pending?.newSource) {
      setCropSession({ theme, source: pending.newSource, initial: pending.crop, original: pending.newSource })
      return
    }
    if (!existing) return
    setLoadingSource(true)
    try {
      setCropSession({ theme, source: await getWorkspacePromotionSource(theme), initial: pending?.crop ?? existing.crop })
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setLoadingSource(false)
    }
  }

  const onCrop = ({ crop, output }: PromotionCropResult) => {
    const previewUrl = URL.createObjectURL(output)
    if (cropSession) {
      setPendingImage(cropSession.theme, { crop, output, previewUrl, ...(cropSession.original ? { newSource: cropSession.original } : {}) })
      if (!hasAnyImage) updateModal({ enabled: true })
    }
    setCropSession(undefined)
  }

  return <AdminPageShell access="operate" title={m.workspace_promo_admin_title()} description={m.workspace_promo_admin_description()}>
    {view.isPending && allowed ? <div className="grid max-w-4xl gap-6"><Skeleton className="h-64" /><Skeleton className="h-56" /></div> : null}
    {view.isError ? <div role="alert" className="flex max-w-4xl flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(view.error)}<Button variant="outline" size="sm" onClick={() => void view.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {view.data && config ? <div className="grid max-w-5xl gap-4 pb-20">
      <Tabs value={placement} onValueChange={value => { if (value === 'modal' || value === 'banner') setPlacement(value) }}>
        <TabsList aria-label={m.workspace_promo_admin_title()} className="grid h-9 w-full max-w-sm grid-cols-2">
          <TabsTrigger value="modal"><Image aria-hidden="true" />{m.workspace_promo_tab_modal()}</TabsTrigger>
          <TabsTrigger value="banner"><PanelTop aria-hidden="true" />{m.workspace_promo_tab_banner()}</TabsTrigger>
        </TabsList>
        <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
          <TabsContent value="modal" className="mt-4 min-w-0">
            <PromotionSection title={m.workspace_promo_modal_title()} description={m.workspace_promo_modal_description()} enabled={config.modal.enabled}
              onEnabledChange={enabled => updateModal({ enabled })} disabled={!hasAnyImage} enabledLabel={m.workspace_promo_enable_modal()}>
              <SettingsRow label={m.workspace_promo_destination()} description={m.workspace_promo_destination_hint()} stacked>
                <DestinationPicker value={config.modal.destination} onChange={destination => updateModal({ destination })} />
              </SettingsRow>
              <CopyFields value={config.modal.copy} onChange={copy => updateModal({ copy })} />
              <SettingsRow label={m.workspace_promo_cooldown()} description={m.workspace_promo_cooldown_hint()} stacked>
                <CooldownPicker value={config.modal.cooldown} onChange={cooldown => updateModal({ cooldown })} />
              </SettingsRow>
              <SettingsRow label={m.workspace_promo_image()} description={m.workspace_promo_image_hint()} stacked>
                <input ref={fileRef} type="file" accept={ACCEPTED_TYPES.join(',')} className="sr-only" tabIndex={-1} aria-hidden="true"
                  onChange={event => { const file = event.target.files?.[0]; if (file) choose(file, activeThemeRef.current); event.currentTarget.value = '' }} />
                <p className="m-0 mb-3 text-xs leading-5 text-muted-foreground">{m.workspace_promo_image_theme_hint()}</p>
                <div className="grid min-w-0 gap-3 lg:grid-cols-2">
                  {promotionThemes.map(theme => {
                    const pending = pendingImages[theme]
                    const configured = config.modal.images[theme]
                    const imageUrl = pending?.previewUrl ?? view.data.imageUrls[theme]
                    const title = theme === 'light' ? m.workspace_promo_image_light() : m.workspace_promo_image_dark()
                    return <section key={theme} aria-label={title} className={cn('grid min-w-0 gap-2 rounded-md border border-border bg-card p-2.5 transition-colors', dragging && activeThemeRef.current === theme && 'bg-accent')}
                      onFocusCapture={() => { activeThemeRef.current = theme }}
                      onPointerDown={() => { activeThemeRef.current = theme }}
                      onDragOver={event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); activeThemeRef.current = theme; setDragging(true) } }}
                      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
                      onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) choose(file, theme) }}>
                      <div className="flex items-center gap-2 px-0.5">
                        <span className="grid size-7 place-items-center rounded-sm bg-muted text-foreground-secondary">{theme === 'light' ? <Sun aria-hidden="true" className="size-4" /> : <Moon aria-hidden="true" className="size-4" />}</span>
                        <div className="grid min-w-0 gap-0.5">
                          <h3 className="m-0 text-xs font-medium text-foreground">{title}</h3>
                          <span className="text-xs text-muted-foreground">{pending || configured ? m.workspace_promo_image_ready() : m.workspace_promo_image_empty()}</span>
                        </div>
                      </div>
                      <div className="relative aspect-[4/3] overflow-hidden rounded-sm bg-muted">
                        {imageUrl ? <MediaImage source={{ type: 'url', url: imageUrl.startsWith('blob:') ? imageUrl : workspacePromotionImageUrl(imageUrl) }} alt={m.workspace_promo_image_preview()} className="size-full object-cover" />
                          : <div className="grid size-full place-items-center text-muted-foreground"><ImagePlus aria-hidden="true" className="size-6" /></div>}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => openFilePicker(theme)}><ImagePlus aria-hidden="true" />{m.workspace_promo_image_choose()}</Button>
                        {pending || configured ? <>
                          <Button size="sm" variant="ghost" disabled={save.isPending || loadingSource} onClick={() => void recrop(theme)}>{loadingSource ? <Loader2 className="animate-spin" /> : <RotateCcw aria-hidden="true" />}{m.workspace_promo_image_recrop()}</Button>
                          <Button size="icon-sm" variant="ghost" aria-label={m.workspace_promo_image_remove()} title={title} disabled={save.isPending}
                            onClick={() => {
                              setPendingImage(theme, undefined)
                              const other: WorkspacePromotionTheme = theme === 'light' ? 'dark' : 'light'
                              const otherRemains = Boolean(config.modal.images[other] || pendingImages[other])
                              updateModal({ images: { ...config.modal.images, [theme]: null }, ...(otherRemains ? {} : { enabled: false }) })
                            }}><Trash2 aria-hidden="true" /></Button>
                        </> : null}
                      </div>
                    </section>
                  })}
                </div>
              </SettingsRow>
            </PromotionSection>
          </TabsContent>

          <TabsContent value="banner" className="mt-4 min-w-0">
            <PromotionSection title={m.workspace_promo_banner_title()} description={m.workspace_promo_banner_description()} enabled={config.banner.enabled}
              onEnabledChange={enabled => updateBanner({ enabled })} enabledLabel={m.workspace_promo_enable_banner()}>
              <SettingsRow label={m.workspace_promo_destination()} description={m.workspace_promo_destination_hint()} stacked>
                <DestinationPicker value={config.banner.destination} onChange={destination => updateBanner({ destination })} />
              </SettingsRow>
              <CopyFields value={config.banner.copy} onChange={copy => updateBanner({ copy })} />
              <SettingsRow label={m.workspace_promo_cooldown()} description={m.workspace_promo_cooldown_hint()} stacked>
                <CooldownPicker value={config.banner.cooldown} onChange={cooldown => updateBanner({ cooldown })} />
              </SettingsRow>
            </PromotionSection>
          </TabsContent>

          <PromotionPreview placement={placement} config={config} pendingImages={pendingImages} imageUrls={view.data.imageUrls} />
        </div>
      </Tabs>
      {view.data.updatedAt ? <p className="m-0 text-xs text-muted-foreground">{m.workspace_promo_updated({ time: formatDateTime(view.data.updatedAt, locale) })}</p> : null}
      <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 border-t border-border bg-surface-container-lowest py-3">
        {dirty ? <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.workspace_promo_unsaved()}</span> : null}
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={reset}>{m.workspace_promo_discard()}</Button>
        <Button disabled={!dirty || save.isPending || (config.modal.enabled && !hasAnyImage)} onClick={() => save.mutate()}>
          {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.workspace_promo_save()}
        </Button>
      </div>
    </div> : null}
    <PromotionCropDialog source={cropSession?.source} initial={cropSession?.initial} onCancel={() => setCropSession(undefined)} onConfirm={onCrop} themeLabel={cropSession?.theme === 'dark' ? m.workspace_promo_image_dark() : m.workspace_promo_image_light()} />
  </AdminPageShell>
}

function PromotionSection({ title, description, enabled, onEnabledChange, enabledLabel, disabled = false, children }: {
  title: string; description: string; enabled: boolean; onEnabledChange(enabled: boolean): void; enabledLabel: string; disabled?: boolean; children: React.ReactNode
}) {
  return <SettingsSection title={title} description={description} action={<label className="flex items-center gap-2 text-xs text-muted-foreground">
    {enabledLabel}<Switch aria-label={enabledLabel} checked={enabled} disabled={disabled} onCheckedChange={onEnabledChange} />
  </label>}>
    {children}
  </SettingsSection>
}

function DestinationPicker({ value, onChange }: { value: WorkspacePromotionDestination; onChange(value: WorkspacePromotionDestination): void }) {
  const { messages: m } = useI18n()
  return <ToggleGroup type="single" size="sm" value={value} aria-label={m.workspace_promo_destination()} className="w-fit gap-0.5 rounded-md bg-muted p-0.5"
    onValueChange={next => { if (next) onChange(next as WorkspacePromotionDestination) }}>
    {destinations.map(destination => <ToggleGroupItem key={destination} value={destination} className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
      {destination === 'membership' ? m.workspace_promo_destination_membership() : m.workspace_promo_destination_credits()}
    </ToggleGroupItem>)}
  </ToggleGroup>
}

function CooldownPicker({ value, onChange }: { value: WorkspacePromotionCooldown; onChange(value: WorkspacePromotionCooldown): void }) {
  const { messages: m } = useI18n()
  return <ToggleGroup type="single" size="sm" value={value} aria-label={m.workspace_promo_cooldown()} className="w-fit gap-0.5 rounded-md bg-muted p-0.5"
    onValueChange={next => { if (next) onChange(next as WorkspacePromotionCooldown) }}>
    {cooldownValues.map(cooldown => <ToggleGroupItem key={cooldown} value={cooldown} className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
      {cooldown === '3h' ? m.workspace_promo_cooldown_3h() : cooldown === '6h' ? m.workspace_promo_cooldown_6h() : m.workspace_promo_cooldown_1d()}
    </ToggleGroupItem>)}
  </ToggleGroup>
}

function CopyFields({ value, onChange }: { value: { labelZhHans: string; labelEn: string }; onChange(value: { labelZhHans: string; labelEn: string }): void }) {
  const { messages: m } = useI18n()
  return <div className="grid gap-x-6 gap-y-4 px-4 py-4 sm:grid-cols-2">
    <SettingsRow stacked label={m.workspace_promo_button_zh()}><Input maxLength={40} value={value.labelZhHans} onChange={event => onChange({ ...value, labelZhHans: event.target.value })} /></SettingsRow>
    <SettingsRow stacked label={m.workspace_promo_button_en()}><Input maxLength={80} value={value.labelEn} onChange={event => onChange({ ...value, labelEn: event.target.value })} /></SettingsRow>
  </div>
}

function PromotionPreview({ placement, config, pendingImages, imageUrls }: {
  placement: 'modal' | 'banner'
  config: WorkspacePromotionsConfig
  pendingImages: PendingImages
  imageUrls: { light: string | null; dark: string | null }
}) {
  const { messages: m, locale } = useI18n()
  const { resolvedTheme } = useTheme()
  const [theme, setTheme] = useState<WorkspacePromotionTheme>(resolvedTheme === 'dark' ? 'dark' : 'light')
  const otherTheme = theme === 'light' ? 'dark' : 'light'
  const imageUrl = pendingImages[theme]?.previewUrl ?? imageUrls[theme] ?? pendingImages[otherTheme]?.previewUrl ?? imageUrls[otherTheme]
  const localized = (copy: { labelZhHans: string; labelEn: string }) => locale === 'zh-Hans' ? copy.labelZhHans : copy.labelEn
  const bannerLabel = localized(config.banner.copy) || (config.banner.destination === 'membership' ? m.workspace_promo_destination_membership() : m.workspace_promo_destination_credits())
  return <aside aria-label={m.workspace_promo_preview()} className="mt-4 grid min-w-0 content-start gap-3 xl:sticky xl:top-5">
    <div className="flex items-center justify-between gap-2">
      <h2 className="m-0 text-xs font-medium text-muted-foreground">{m.workspace_promo_preview()}</h2>
      <ToggleGroup type="single" size="sm" value={theme} aria-label={m.workspace_promo_preview_theme()} className="gap-0.5 rounded-md bg-muted p-0.5"
        onValueChange={value => { if (value === 'light' || value === 'dark') setTheme(value) }}>
        <ToggleGroupItem value="light" aria-label={m.workspace_promo_image_light()} title={m.workspace_promo_image_light()} className="size-7 px-0 text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground"><Sun aria-hidden="true" className="size-4" /></ToggleGroupItem>
        <ToggleGroupItem value="dark" aria-label={m.workspace_promo_image_dark()} title={m.workspace_promo_image_dark()} className="size-7 px-0 text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground"><Moon aria-hidden="true" className="size-4" /></ToggleGroupItem>
      </ToggleGroup>
    </div>
    {/* A small page in the chosen mode (`.light` / `.dark` re-scope every token), showing the poster
        over the dialog scrim or the banner at the header's corner, exactly as the workspace draws them. */}
    <div className={cn(theme, 'relative mx-auto w-full max-w-sm overflow-hidden rounded-md border border-border bg-background text-foreground')}>
      {placement === 'modal'
        ? <div className="relative px-5 py-4">
          <span aria-hidden="true" className="absolute inset-0 bg-overlay" />
          <WorkspacePromotionPoster imageUrl={imageUrl ? (imageUrl.startsWith('blob:') ? imageUrl : workspacePromotionImageUrl(imageUrl)) : null}
            imageAlt={m.workspace_promo_image_preview()} label={localized(config.modal.copy)}
            close={<span aria-hidden="true" className={posterCloseClass}><X className="size-4" /></span>} />
        </div>
        : <div className="grid gap-3 p-3">
          <WorkspacePromotionBanner className="w-full min-w-0 max-w-full justify-self-end" label={bannerLabel} onAction={() => {}} onDismiss={() => {}} closeLabel={m.workspace_promo_close()} />
          <div aria-hidden="true" className="grid gap-2 border-t border-border pt-3">
            <span className="h-2 w-16 rounded-sm bg-muted" />
            <div className="grid grid-cols-3 gap-2">{[0, 1, 2].map(index => <span key={index} className="aspect-[4/3] rounded-md bg-muted" />)}</div>
          </div>
        </div>}
    </div>
  </aside>
}
